/* The pof program as the relayer and the keeper use it, encoded straight from the committed IDL (program/idl/pof.json is
   bundled, so the bundle hash covers it). Transactions are legacy, paid and signed by the relayer key:
     certify     = [ed25519(verifier, §3 bytes), certify(att, log_index)]
     anchor_log  = [ed25519(verifier, §7 signed head), anchor_log(size, head)]
     revoke_spent(index, salt, nullifier, membership?)  (PDA path; the nullifier-tree path when the PDA is gone) */
import IDL from '../idl/pof.json'; // vendored: npm run sync-idl copies it from program/idl, so the bundle reads only files in this folder
import { PofError, fromB58, toB58 } from './codec.js';
import { decodeAttestation, revokeBytes, revokeBytesV2, sthBytes } from './contract.js';
import type { CertificateView, PofChain } from './chain.js';
import type { Signer } from './keys.js';
import { rotatingFetch, type RingsSource } from './rings.js';
import { NOTE_LOCK_DISC, NOTE_LOCK_SIZE, decodeNoteLock } from './zk.js';

type Idl = any;
const idl: Idl = IDL;
const types: Record<string, any> = Object.fromEntries(idl.types.map((t: any) => [t.name, t]));
const INTS: Record<string, number> = { u8: 1, u16: 2, u32: 4, u64: 8, i64: 8, u128: 16 };

function enc(t: any, v: any, out: Buffer[]) {
  if (typeof t === 'string') {
    if (INTS[t]) { const b = Buffer.alloc(INTS[t]); let x = BigInt(v); for (let i = 0; i < INTS[t]; i++) { b[i] = Number(x & 255n); x >>= 8n; } out.push(b); return; }
    if (t === 'bool') { out.push(Buffer.from([v ? 1 : 0])); return; }
    if (t === 'pubkey') { out.push(Buffer.from(typeof v === 'string' ? fromB58(v) : v)); return; }
    throw new Error('idl type ' + t);
  }
  if (t.array) { const [it, n] = t.array; if (it === 'u8') { const b = Buffer.from(v); if (b.length !== n) throw new Error(`expected ${n} bytes`); out.push(b); return; } for (let i = 0; i < n; i++) enc(it, v[i], out); return; }
  if (t.vec) { const l = Buffer.alloc(4); l.writeUInt32LE(v.length); out.push(l); for (const x of v) enc(t.vec, x, out); return; }
  if (t.option) { if (v == null) out.push(Buffer.from([0])); else { out.push(Buffer.from([1])); enc(t.option, v, out); } return; }
  if (t.defined) { for (const f of types[t.defined.name].type.fields) enc(f.type, v[f.name], out); return; }
  throw new Error('idl type ' + JSON.stringify(t));
}
function dec(t: any, b: Buffer, o: { at: number }): any {
  if (typeof t === 'string') {
    if (INTS[t]) { let x = 0n; for (let i = INTS[t] - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[o.at + i]); o.at += INTS[t]; return INTS[t] <= 4 ? Number(x) : x; }
    if (t === 'bool') return b[o.at++] === 1;
    if (t === 'pubkey') { const k = toB58(b.subarray(o.at, o.at + 32)); o.at += 32; return k; }
  }
  if (t.array) { const [it, n] = t.array; if (it === 'u8') { const x = b.subarray(o.at, o.at + n); o.at += n; return new Uint8Array(x); } return Array.from({ length: n }, () => dec(it, b, o)); }
  if (t.vec) { const n = b.readUInt32LE(o.at); o.at += 4; return Array.from({ length: n }, () => dec(t.vec, b, o)); }
  if (t.option) return b[o.at++] ? dec(t.option, b, o) : null;
  if (t.defined) return Object.fromEntries(types[t.defined.name].type.fields.map((f: any) => [f.name, dec(f.type, b, o)]));
  throw new Error('idl type ' + JSON.stringify(t));
}
export function decodeAccount(name: string, data: Uint8Array) {
  const a = idl.accounts.find((x: any) => x.name === name);
  const b = Buffer.from(data);
  if (!a || !b.subarray(0, 8).equals(Buffer.from(a.discriminator))) throw new PofError('BAD_ACCOUNT', `not a ${name} account`, 502);
  return dec({ defined: { name } }, b, { at: 8 });
}
export function ixData(name: string, args: Record<string, any>): Buffer {
  const ix = idl.instructions.find((x: any) => x.name === name);
  const out: Buffer[] = [Buffer.from(ix.discriminator)];
  for (const a of ix.args) enc(a.type, args[a.name], out);
  return Buffer.concat(out);
}
export const PROGRAM_ID: string = idl.address;

/** a program's accounts, whole or an error (as client/zk-flow.js): the paged getProgramAccountsV2 first, the old name, which
 *  Agave 5.0 drops, only when the node does not serve the paged one; a list cut short is never returned as whole */
export async function listAccounts(programId: string, filters: any[], call: (method: string, params: any[]) => Promise<any>): Promise<any[]> {
  const base = { encoding: 'base64', commitment: 'confirmed', filters };
  const ask = async (method: string, params: any[]) => {
    const r = await call(method, params);
    if (r?.error) throw Object.assign(new Error(`${method}: ${r.error.message}`), { code: r.error.code });
    return r?.result;
  };
  const rows = new Map<string, any>();
  try {
    for (let key: string | null = null, n = 0; ; n++) {
      if (n >= 200) throw new Error('the list of accounts does not end');
      const r: any = await ask('getProgramAccountsV2', [programId, { ...base, limit: 1000, ...(key ? { paginationKey: key } : {}) }]);
      const page: any = r && r.value && !Array.isArray(r.value) ? r.value : r;
      if (!page || !Array.isArray(page.accounts)) throw new Error('the node answered with something that is not a list');
      for (const a of page.accounts) rows.set(a.pubkey, a);
      if (!page.paginationKey) return [...rows.values()];
      if (page.paginationKey === key) throw new Error('the node repeats the same page');
      key = page.paginationKey;
    }
  } catch (e: any) { if (e.code !== -32601 && e.code !== -32010 && !/method not found|personal token|excluded from account secondary indexes/i.test(String(e.message))) throw e; }
  const r = await ask('getProgramAccounts', [programId, base]);
  if (!Array.isArray(r)) throw new Error('the node answered with something that is not a list');
  return r;
}

export async function makeProgramChain(o: { web3: any; rpcUrl: string; rpcUrls?: string[]; programId: string; relayer: Signer; verifier: Signer; rings: RingsSource | null; commitment?: string }): Promise<PofChain> {
  const { Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram, Ed25519Program, SYSVAR_INSTRUCTIONS_PUBKEY } = o.web3;
  const conn = new Connection(o.rpcUrl, o.rpcUrls && o.rpcUrls.length > 1 ? { commitment: o.commitment || 'confirmed', disableRetryOnRateLimit: true, fetch: rotatingFetch(o.rpcUrls) } : o.commitment || 'confirmed');
  const PID = new PublicKey(o.programId);
  const payer = Keypair.fromSecretKey(o.relayer.secretForWeb3());
  const pda = (seeds: (Uint8Array | Buffer)[], prog = PID) => PublicKey.findProgramAddressSync(seeds.map(s => Buffer.from(s)), prog)[0];
  const CONFIG = pda([Buffer.from('config')]), TREASURY = pda([Buffer.from('treasury')]);
  const SPP = new PublicKey('ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW');
  const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  const certPda = (sh: Uint8Array, asset: number) => pda([Buffer.from('cert'), Buffer.from(sh), Buffer.from([asset])]);
  const meta = (pubkey: any, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
  /** the accounts of an instruction in the IDL's order, with the IDL's signer and writable flags, from a name → key map;
   *  an optional account left out is passed as the program id (Anchor's None) */
  const accountsOf = (name: string, named: Record<string, any>) => {
    const ix = idl.instructions.find((i: any) => i.name === name);
    if (!ix) throw new PofError('PROGRAM_NOT_READY', `the program has no ${name}`, 503);
    return ix.accounts.map((a: any) => {
      const k = named[a.name] ?? (a.address ? new PublicKey(a.address) : null);
      if (!k) { if (a.optional) return meta(PID); throw new PofError('PROGRAM_NOT_READY', `${name} wants an account ${a.name} the relayer does not know`, 503); }
      return meta(k, !!a.signer, !!a.writable);
    });
  };
  const ixOf = (name: string, args: Record<string, any>, named: Record<string, any>) => new TransactionInstruction({ programId: PID, data: ixData(name, args), keys: accountsOf(name, named) });
  const common = () => ({ config: CONFIG, treasury: TREASURY, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, system_program: SystemProgram.programId });

  async function config() {
    const a = await conn.getAccountInfo(CONFIG);
    if (!a) throw new PofError('CHAIN_OFF', 'the pof program has no Config on this network yet', 503);
    return decodeAccount('Config', a.data);
  }
  async function send(ixs: any[], what: string): Promise<{ signature: string; lamports: bigint | null }> {
    const before = BigInt(await conn.getBalance(payer.publicKey));
    const tx = new Transaction().add(...ixs);
    tx.feePayer = payer.publicKey;
    const bh = await conn.getLatestBlockhash('confirmed');
    tx.recentBlockhash = bh.blockhash;
    tx.sign(payer);
    let sig = '';
    const refused = (e: any) => {
      const logs: string[] = e?.logs || e?.transactionLogs || [];
      const m = logs.map(l => l.match(/Error Code: (\w+)\. Error Number: \d+\. Error Message: (.*)/)).find(Boolean);
      return new PofError('CHAIN_REJECTED', m ? `${what}: the program refused (${m[1]}: ${m[2]})` : `${what}: the transaction was refused (${String(e?.message || e).slice(0, 160)})`, 502);
    };
    const uncertain = () => new PofError('CHAIN_UNCERTAIN', `${what}: sent as ${sig}, but its confirmation did not arrive; check it before retrying`, 504, { signature: sig });
    try { sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 }); }
    catch (e: any) {
      sig = toB58(new Uint8Array(tx.signature));
      const said = String(e?.message || e);
      // a node that knows this very transaction has it: go on and wait for it
      if (!/already been processed|AlreadyProcessed/i.test(said)) {
        if (e?.name === 'SendTransactionError' || e?.logs || e?.transactionLogs || /simulation failed/i.test(said)) throw refused(e); // the node refused it: it never reached a block
        throw uncertain(); // no answer: the node may have passed it on
      }
    }
    try {
      const r = await conn.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
      if (r.value.err) throw Object.assign(refused({ message: JSON.stringify(r.value.err) }), { landedFailed: true });
    } catch (e: any) {
      if (e?.landedFailed) throw e; // it landed and failed: nothing changed but the fee
      // no answer before the blockhash expired, or the node dropped the connection: it may or may not have landed
      throw uncertain();
    }
    // it landed: a balance that cannot be read now is an unknown cost, not a failed transaction
    const after = await conn.getBalance(payer.publicKey).then((x: number) => BigInt(x), () => null);
    return { signature: sig, lamports: after === null ? null : before > after ? before - after : 0n };
  }
  const edIx = (message: Uint8Array, signature: Uint8Array) => Ed25519Program.createInstructionWithPublicKey({ publicKey: Buffer.from(o.verifier.publicKey), message: Buffer.from(message), signature: Buffer.from(signature) });

  const view = (address: string, c: any): CertificateView => ({ address, status: c.status, tier: c.tier, expirySlot: c.expiry_slot, hashes: c.null_hashes.slice(0, c.note_count).map((h: Uint8Array) => Buffer.from(h).toString('hex')), payer: c.payer, controller: c.controller, nullsetHash: Buffer.from(c.nullset_hash).toString('hex'), issuedSlot: c.issued_slot, verifier: c.verifier, subjectHash: Buffer.from(c.subject_hash).toString('hex'), asset: c.asset });
  /* FZ-18: a zk certificate's revoke carries its note lock as the first remaining account (writable) */
  const withLock = (ix: any, lock?: string) => { if (lock) ix.keys.push(meta(new PublicKey(lock), false, true)); return ix; };
  let cfgCache: { at: number; age: bigint } | null = null;
  const chain: PofChain = {
    async slot() { return BigInt(await conn.getSlot('confirmed')); },
    async certificate(sh, asset) {
      const addr = certPda(sh, asset);
      const a = await conn.getAccountInfo(addr);
      if (!a || !a.owner.equals(PID)) return null;
      return view(addr.toBase58(), decodeAccount('Certificate', a.data));
    },
    async certify(x) {
      const a = decodeAttestation(x.attestation);
      const cfg = await config();
      const cert = certPda(a.subjectHash, a.asset);
      const existing = await chain.certificate(a.subjectHash, a.asset);
      const prior = existing && existing.payer !== payer.publicKey.toBase58() ? new PublicKey(existing.payer) : null;
      const rootSet = cfg.root_mint !== SystemProgram.programId.toBase58();
      const holder = rootSet ? PublicKey.findProgramAddressSync([payer.publicKey.toBuffer(), new PublicKey(cfg.root_token_program).toBuffer(), new PublicKey(cfg.root_mint).toBuffer()], ATA)[0] : SystemProgram.programId;
      const att = { subject_kind: a.subjectKind, subject_hash: a.subjectHash, asset: a.asset, tier: a.tier, tree_root: a.treeRoot, root_slot: a.rootSlot, null_hashes: x.hashes, issued_slot: a.issuedSlot, expiry_slot: a.expirySlot, controller: a.controller, nonce: a.nonce };
      const ix = ixOf('certify', { att, log_index: BigInt(x.logIndex) }, { ...common(), payer: payer.publicKey, certificate: cert, ...(prior ? { prior_payer: prior } : {}), holder_token: holder });
      return { ...(await send([edIx(x.attestation, x.signature), ix], 'certify')), certificate: cert.toBase58() };
    },
    async revokeSpent(x) {
      const tree = new PublicKey(x.tree);
      const cert = certPda(x.subjectHash, x.asset);
      const nfPda = pda([Buffer.from('nullifier'), tree.toBuffer(), Buffer.from(x.nullifier)], SPP);
      const pdaLive = await conn.getAccountInfo(nfPda);
      // the fast path: the nullifier PDA is there, one transaction (CONTRACT §5 path (a))
      if (pdaLive) {
        const ix = ixOf('revoke_spent', { index: x.index, salt: x.salt, nullifier: x.nullifier, membership: null }, { ...common(), caller: payer.publicKey, certificate: cert, tree, nullifier_account: nfPda });
        return send([withLock(ix, x.zkLock)], 'revoke_spent');
      }
      if (!o.rings || !(o.rings as any).nullifierMembership) throw new PofError('NO_SPEND_PROOF', 'the nullifier PDA is gone and no membership source is configured', 503);
      const has = (n: string) => idl.instructions.some((i: any) => i.name === n);
      if (has('open_path') && has('stage_path') && has('revoke_spent_staged')) {
        // the PDA is gone: the full 40-level membership path staged into a buffer over two ordinary transactions (path (b))
        const m = await (o.rings as any).nullifierMembership(x.tree, x.nullifier, { full: true });
        const buffer = pda([Buffer.from('path'), payer.publicKey.toBuffer(), cert.toBuffer()]);
        const cut = Math.min(20, m.path.length);
        const named = { ...common(), revoker: payer.publicKey, caller: payer.publicKey, certificate: cert, tree, buffer };
        const open = ixOf('open_path', { nullifier: x.nullifier, next_value: m.next_value, leaf_index: m.leaf_index, siblings: m.path.slice(0, cut) }, named);
        await send([open], 'open_path');
        const ixs: any[] = [];
        if (m.path.length > cut) ixs.push(ixOf('stage_path', { offset: cut, siblings: m.path.slice(cut) }, named));
        ixs.push(withLock(ixOf('revoke_spent_staged', { index: x.index, salt: x.salt }, named), x.zkLock));
        try { return await send(ixs, 'revoke_spent_staged'); }
        finally {
          // give the buffer's rent back if the staged revoke left it open
          if (has('close_path') && await conn.getAccountInfo(buffer)) {
            await send([ixOf('close_path', {}, named)], 'close_path').catch(() => {});
          }
        }
      }
      // the older single-transaction membership (a trimmed path; fits while the nullifier tree is small)
      const membership = await (o.rings as any).nullifierMembership(x.tree, x.nullifier);
      const ix = ixOf('revoke_spent', { index: x.index, salt: x.salt, nullifier: x.nullifier, membership }, { ...common(), caller: payer.publicKey, certificate: cert, tree });
      return send([withLock(ix, x.zkLock)], 'revoke_spent');
    },
    async anchorLog(size, root) {
      const msg = sthBytes(fromB58(o.programId), size, root);
      const ix = ixOf('anchor_log', { size: BigInt(size), head: root }, { ...common(), caller: payer.publicKey });
      return send([edIx(msg, o.verifier.sign(msg)), ix], 'anchor_log');
    },
    async relayerBalance() { return BigInt(await conn.getBalance(payer.publicKey)); },
    async incoming(sinceSlot, reference, only) {
      const me = payer.publicKey.toBase58();
      const out: { signature: string; slot: bigint; lamports: bigint; reference: string }[] = [];
      const look = async (signature: string, slot?: number) => {
        // raw JSON-RPC: mainnet sends v1 transactions and web3.js 1.98's own getParsedTransaction rejects anything above v0
        const res: any = await (conn as any)._rpcRequest('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
        if (res?.error) throw new Error(`getTransaction ${signature}: ${res.error.message}`);
        const t: any = res?.result;
        if (!t?.meta || t.meta.err) return;
        const all = [...t.transaction.message.instructions, ...(t.meta.innerInstructions || []).flatMap((x: any) => x.instructions)];
        const memo = all.some((ix: any) => (ix.program === 'spl-memo' || String(ix.programId) === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') && String(ix.parsed ?? '').trim() === `pof:${reference}`);
        if (!memo) return;
        const lamports = all.filter((ix: any) => ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed.info?.destination === me && ix.parsed.info?.source !== me)
          .reduce((x: bigint, ix: any) => x + BigInt(ix.parsed.info.lamports), 0n);
        const at = BigInt(slot ?? t.slot);
        if (lamports > 0n && at >= sinceSlot) out.push({ signature, slot: at, lamports, reference });
      };
      if (only) { await look(only); return out; }
      let before: string | undefined;
      for (let page = 0; page < 10; page++) { // back to the quote's slot, at most 1,000 signatures (A2-03, POF-16)
        const sigs = await conn.getSignaturesForAddress(payer.publicKey, { limit: 100, ...(before ? { before } : {}) }, 'confirmed');
        if (!sigs.length) break;
        for (const s0 of sigs) {
          if (s0.err || BigInt(s0.slot) < sinceSlot) continue;
          if (s0.memo && !String(s0.memo).includes(`pof:${reference}`)) continue; // the node's memo summary: skip other quotes cheaply
          await look(s0.signature, s0.slot);
        }
        if (BigInt(sigs[sigs.length - 1].slot) < sinceSlot) break;
        before = sigs[sigs.length - 1].signature;
      }
      return out;
    },
    async zkLocked(tags) {
      const locks = tags.map(t => pda([Buffer.from('znote'), Buffer.from(t)]));
      const accs = await conn.getMultipleAccountsInfo(locks, 'confirmed');
      const certKeys = accs.map((a: any) => (a && a.owner.equals(PID) && a.data.length >= 40 ? new PublicKey(a.data.subarray(8, 40)) : null));
      const want = certKeys.filter(Boolean);
      const certs = want.length ? await conn.getMultipleAccountsInfo(want, 'confirmed') : [];
      const slot = BigInt(await conn.getSlot('confirmed'));
      let k = 0;
      return certKeys.map((ck: any, i: number) => {
        if (!ck) return false;
        const a = certs[k++];
        if (!a || !a.owner.equals(PID)) return false;
        let c: any; try { c = decodeAccount('Certificate', a.data); } catch { return false; }
        const tag = Buffer.from(tags[i]).toString('hex');
        return c.status === 0 && slot <= BigInt(c.expiry_slot) && c.null_hashes.slice(0, c.note_count).some((h: Uint8Array) => Buffer.from(h).toString('hex') === tag);
      });
    },
    zkConfig: pda([Buffer.from('zk')]).toBase58(),
    async zkLocks() {
      const rows = await listAccounts(o.programId, [{ dataSize: NOTE_LOCK_SIZE }, { memcmp: { offset: 0, bytes: toB58(NOTE_LOCK_DISC) } }], (m, p) => (conn as any)._rpcRequest(m, p));
      return rows.map(r => decodeNoteLock(r.pubkey, new Uint8Array(Buffer.from(r.account.data[0], 'base64'))));
    },
    async certificatesAt(addresses) {
      const out: (CertificateView | null)[] = [];
      for (let i = 0; i < addresses.length; i += 100) {
        const accs = await conn.getMultipleAccountsInfo(addresses.slice(i, i + 100).map(a => new PublicKey(a)), 'confirmed');
        accs.forEach((a: any, k: number) => { let v: CertificateView | null = null; if (a && a.owner.equals(PID)) { try { v = view(addresses[i + k], decodeAccount('Certificate', a.data)); } catch {} } out.push(v); });
      }
      return out;
    },
    async maxAttestAge() {
      if (cfgCache && Date.now() - cfgCache.at < 60_000) return cfgCache.age;
      const cfg = await config();
      cfgCache = { at: Date.now(), age: BigInt(cfg.params.max_attest_age) };
      return cfgCache.age;
    },
    async quoteLamports() {
      const cfg = await config();
      const space = 8 + CERTIFICATE_SPACE;
      return { fee: BigInt(cfg.params.fee_lamports), rent: BigInt(await conn.getMinimumBalanceForRentExemption(space)), network: 10_000n };
    },
  };
  const rs = idl.instructions.find((x: any) => x.name === 'revoke_signed');
  const v2 = !!rs && rs.args.some((a: any) => a.name === 'valid_until');
  if (rs) chain.revokeVersion = v2 ? 2 : 1;
  if (rs) chain.revokeSigned = async ({ subjectHash, asset, signature, validUntil }) => {
    const cert = certPda(subjectHash, asset);
    const a = await conn.getAccountInfo(cert);
    if (!a || !a.owner.equals(PID)) throw new PofError('NOT_FOUND', 'no certificate for that subject and asset', 404);
    const c = decodeAccount('Certificate', a.data);
    const msg = v2 ? revokeBytesV2(fromB58(o.programId), cert.toBytes(), subjectHash, asset, c.nullset_hash, c.issued_slot, validUntil ?? 0n)
                   : revokeBytes(fromB58(o.programId), cert.toBytes(), subjectHash, asset, c.nullset_hash, c.issued_slot);
    const ix = ixOf('revoke_signed', v2 ? { valid_until: validUntil ?? 0n } : {}, { ...common(), caller: payer.publicKey, payer: payer.publicKey, certificate: cert });
    const ed = Ed25519Program.createInstructionWithPublicKey({ publicKey: new PublicKey(c.controller).toBuffer(), message: Buffer.from(msg), signature: Buffer.from(signature) });
    return send([ed, ix], 'revoke_signed');
  };
  (chain as any).treasury = async () => { const a = await conn.getAccountInfo(TREASURY); return a ? decodeAccount('Treasury', a.data) : null; };
  return chain;
}

/** Certificate::INIT_SPACE from the IDL (fixed-size struct) */
function sizeOf(t: any): number {
  if (typeof t === 'string') return t === 'pubkey' ? 32 : t === 'bool' ? 1 : INTS[t];
  if (t.array) return sizeOf(t.array[0]) * t.array[1];
  if (t.defined) return types[t.defined.name].type.fields.reduce((s: number, f: any) => s + sizeOf(f.type), 0);
  throw new Error('variable size');
}
export const CERTIFICATE_SPACE = sizeOf({ defined: { name: 'Certificate' } });
