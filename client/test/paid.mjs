/* A paid quote is used, never paid again (client/pof-client.js "a quote that was paid"), on the local Rings clone with real
   payments, the real Verifier and the real Relayer. Only the certificate itself is a stand-in: `chain` keeps it in memory and can
   be told to refuse, to go silent after it landed, or to call an attestation stale. A proxy in front of the node can hide or lose
   a payment.  Run: zsh lab/rings-local/chain.sh start && node --test test/paid.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import * as web3 from '@solana/web3.js';
import { nodeWallet } from './node-wallet.mjs';
const RPC = process.env.POF_LOCAL_RPC || 'http://127.0.0.1:35899';
globalThis.isSecureContext ??= true;
const S = await import('../dist/spr.js');
S.setHasherSource(fs.readFileSync(new URL('../dist/hasher-simd.wasm', import.meta.url)));
const { createPofClient, explain } = await import('../pof-client.js');
const { LocalRings, jsonRpc } = await import('../localtree.js');
const V = await import('../../verifier/dist/pof-verifier.mjs');
const tree = new URL('../../lab/rings-local/.run/cloned-tree.b64', import.meta.url);
const PROGRAM = 'pofP4QRRDXnmDN9CNYiAGHfwMEgM7sLWhVcUMpsbynT';
const up = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' }).then(r => r.ok).catch(() => false);
const listen = f => new Promise(r => { const s = http.createServer((q, a) => { let b = ''; q.on('data', c => (b += c)); q.on('end', () => f(q, a, b)); }); s.listen(0, '127.0.0.1', () => r(s)); });
const url = s => `http://127.0.0.1:${s.address().port}`;

test('a paid quote is remembered, resumed and never paid twice', { skip: !up && 'no local validator on ' + RPC, timeout: 900_000 }, async t => {
  const cloned = new Uint8Array(Buffer.from(fs.readFileSync(tree, 'utf8'), 'base64'));
  let node = 'well'; // 'blind': no transaction is ever seen; 'lossy': a send is answered and thrown away;
    // 'behind': long past every last block, and the node that is asked has not got there; 'first': one node's first sight says it failed
  let sending = null; const asked = new Set();
  const proxy = await listen(async (q, a, b) => {
    const j = JSON.parse(b); asked.add(j.method); if (j.method === 'sendTransaction' && sending) await sending();
    const say = result => a.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result }));
    if (node === 'blind' && j.method === 'getSignatureStatuses') return say({ context: { slot: 1 }, value: [null] });
    if (node === 'lossy' && j.method === 'sendTransaction') return say(V.toB58(Buffer.from(j.params[0], 'base64').subarray(1, 65)));
    if (node === 'first' && j.method === 'getSignatureStatuses') return say({ context: { slot: 1 }, value: [{ slot: 1, err: { InstructionError: [0, { Custom: 1 }] }, confirmationStatus: 'processed' }] });
    if (node === 'behind') {
      if (j.method === 'getSignatureStatuses') return say({ context: { slot: 1 }, value: [null] });
      if (j.method === 'getTransaction') return say(null);
      if (j.method === 'getSignaturesForAddress') return j.params[1].minContextSlot > 1 ? a.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: j.id, error: { code: -32016, message: 'Minimum context slot has not been reached' } })) : say([]);
      if (j.method === 'getBlockHeight' || (j.method === 'getLatestBlockhash' && j.params[0].commitment === 'finalized')) { const x = await jsonRpc(RPC)(j.method, j.params); return say(j.method === 'getBlockHeight' ? x + 5000 : { ...x, value: { ...x.value, lastValidBlockHeight: x.value.lastValidBlockHeight + 5000 } }); }
    }
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: b }); a.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
  });

  // the relayer: real quotes, real payments read from the chain, real spend marks; the certificate in memory
  const key = () => V.signerFromSeed(new Uint8Array(crypto.randomBytes(32))), signer = key(), relayerKey = key(), programId = V.fromB58(PROGRAM, 32, 'program');
  const store = new V.FsStore(fs.mkdtempSync(path.join(os.tmpdir(), 'pof-paid-'))), log = new V.TransparencyLog(store, signer, programId);
  const verifier = new V.Verifier({ programId, minAgeSlots: 0n, validitySlots: 6_480_000n, subjectProofSlots: 1500n, maxRootAgeSlots: 1_000_000n, maxRootLagSlots: 1_000_000n, relayer: relayerKey.address, mints: { 0: V.ASSETS[0].mint, 1: V.ASSETS[1].mint }, bundleHash: V.bundleHash() }, signer, new LocalRings(jsonRpc(RPC), { cloned }), log, null, null);
  const real = await V.makeProgramChain({ web3, rpcUrl: RPC, programId: PROGRAM, relayer: relayerKey, verifier: signer, rings: null });
  const certs = new Map(), at = (sh, asset) => Buffer.from(sh).toString('hex') + asset;
  let mode = 'well', landed = 0;
  const chain = { ...real,
    quoteLamports: async () => ({ fee: 10_000_000n, rent: 3_000_000n, network: 10_000n }), relayerBalance: async () => (mode === 'low' ? 0n : 10_000_000_000n), slot: real.slot,
    certificate: async (sh, asset) => { if (mode === 'silent') throw Error('fetch failed'); return certs.get(at(sh, asset)) || null; },
    certify: async x => {
      const a = V.decodeAttestation(x.attestation), k = at(a.subjectHash, a.asset);
      if (mode === 'stale') throw new V.PofError('CHAIN_REJECTED', 'certify: the program refused (AttestationStale: old)', 502);
      if (certs.has(k)) throw new V.PofError('CHAIN_REJECTED', 'certify: the program refused (AlreadyLive: live)', 502);
      certs.set(k, { address: V.toB58(V.sha256(a.subjectHash)), hashes: x.hashes.map(h => Buffer.from(h).toString('hex')), status: 0 }); landed++;
      if (mode === 'dies') { mode = 'silent'; throw new V.PofError('CHAIN_UNCERTAIN', 'sent', 504, { signature: 'sigDies' }); }
      return { signature: 'sig' + landed, lamports: 13_010_000n };
    } };
  const relayer = new V.Relayer({ address: relayerKey.address, verifierKey: signer.publicKey, programId, dailyCapLamports: 10_000_000_000n, balanceFloorLamports: 0n, quoteTtlSec: 1800, free: false, hmacKey: crypto.randomBytes(32) }, store, chain, log);
  let quotes = 0, cutOnce = false, free = 0;
  const site = await listen(async (q, a, b) => {
    const send = (code, j) => a.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(j, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    try {
      if (q.url.startsWith('/api/attest')) return send(200, q.method === 'GET' ? { relayer: relayerKey.address, minAgeSlots: 0 } : await verifier.attest(JSON.parse(b)));
      if (q.url.startsWith('/api/relay/quote')) { quotes++; return send(200, await relayer.quote()); }
      if (q.url.startsWith('/api/relay/certify')) { if (mode === 'off') return send(503, { error: { code: 'RELAY_OFF', message: 'off' } }); const r = await relayer.certify(JSON.parse(b)); if (cutOnce) { cutOnce = false; return a.destroy(); } return send(200, r); }
      send(404, { error: { code: 'NOT_FOUND' } });
    } catch (e) { send(e.status || 500, { error: { code: e.code, message: e.message, details: e.details } }); }
  });

  try {
    const W = nodeWallet(RPC); await W.airdrop(40);
    const disk = new Map(), visit = (more = {}) => createPofClient({ network: 'local', rpc: [url(proxy)], wallet: W, storage: disk, programId: PROGRAM, minAgeSlots: 0, clonedTree: cloned, attestUrl: url(site) + '/api/attest', ...more }).then(async p => { await p.ready(); await p.deriveVault(); return p; });
    let pof = await visit();
    await pof.register('vault'); await pof.shield({ asset: 0, amount: '2', into: 'vault' }); await pof.shield({ asset: 0, amount: '12', into: 'vault' }); await pof.fundVault(900_000_000);
    const owner = pof.identity('vault').owner;
    const payments = async () => (await W.rpc('getSignaturesForAddress', [relayerKey.address, { limit: 100, commitment: 'confirmed' }])).filter(x => !x.err && /pof:/.test(x.memo || '')).length;
    const badge = { asset: 0, tier: 1, subjectKind: 2, payNow: true }, no = p => p.then(() => assert.fail('it went through'), e => e);
    let paid = 0;

    await t.test('the relayer refuses after the payment; the next visit continues with it', async () => {
      mode = 'low'; const e = await no(pof.certify(badge)); assert.equal(e.code, 'RELAY_LOW'); assert.equal(e.paid, true); assert.match(explain(e).action, /You already paid\..*nothing is paid again/);
      assert.equal(await payments(), ++paid); assert.equal(quotes, 1);
      const kept = await pof.paid.get(); assert.deepEqual(kept.request, { kind: 2, value: null, asset: 0, tier: 1 }); assert.ok(kept.payment);
      const rest = [...disk].filter(([k]) => k.startsWith('pof:paid:')); assert.equal(rest.length, 1); assert.ok(!rest[0][1].includes(kept.payment) && !rest[0][1].includes('request'), 'sealed on the device');
      mode = 'well'; pof = await visit(); // the browser was closed: same storage, a new page
      const w = await pof.privacy({ subjectKind: 2 }); assert.ok(!w.warnings.some(x => x.code === 'NO_CREDIT'), 'nothing to consent to: nothing is paid');
      const r = await pof.certify({ ...badge, payNow: false }); assert.equal(r.payment, kept.payment); assert.equal(r.resumed, true); assert.ok(r.relayed.certificate); assert.equal(landed, 1);
      assert.equal(await payments(), paid); assert.equal(quotes, 1); assert.equal(await pof.paid.get(), null);
    });
    await t.test('the node dies after the certificate was sent', async () => {
      mode = 'dies'; const e = await no(pof.certify(badge)); assert.equal(e.code, 'CHAIN_UNCERTAIN'); assert.equal(e.paid, true); assert.match(explain(e).action, /nothing is paid twice/); assert.equal(await payments(), ++paid); assert.equal(landed, 2);
      assert.equal((await no(pof.certify(badge))).code, 'CHAIN_UNCERTAIN'); assert.equal(await payments(), paid); assert.ok(await pof.paid.get());
      mode = 'well'; const r = await pof.certify(badge); assert.ok(r.relayed.certificate); assert.equal(landed, 2); assert.equal(await payments(), paid); assert.equal(await pof.paid.get(), null);
    });
    await t.test('the answer is cut on its way: the repeat learns that it is done', async () => {
      cutOnce = true; const r = await pof.certify(badge); assert.equal(r.relayed.signature, 'sig3'); assert.equal(landed, 3); assert.equal(await payments(), ++paid); assert.equal(await pof.paid.get(), null);
    });
    await t.test('an attestation gone stale: a new one, the same payment, also after the quote ran out', async () => {
      relayer.cfg.quoteTtlSec = 20; const from = Date.now();
      mode = 'off'; assert.equal((await no(pof.certify(badge))).code, 'RELAY_OFF'); assert.equal(await payments(), ++paid);
      await new Promise(r => setTimeout(r, Math.max(0, 23_000 - (Date.now() - from))));
      mode = 'stale'; assert.equal((await no(pof.certify(badge))).code, 'CHAIN_REJECTED'); assert.ok(await pof.paid.get());
      mode = 'well'; pof = await visit(); const r = await pof.certify(badge); assert.ok(r.relayed.certificate); assert.equal(await payments(), paid); assert.equal(await pof.paid.get(), null);
      relayer.cfg.quoteTtlSec = 1800;
    });
    await t.test('another certificate is chosen: a free payment moves to it, a used one is said to be used', async () => {
      mode = 'stale'; await no(pof.certify(badge)); assert.equal(await payments(), ++paid); mode = 'well';
      const r = await pof.certify({ ...badge, tier: 2 }); assert.equal(V.decodeAttestation(Buffer.from(r.attestation, 'hex')).tier, 2); assert.equal(await payments(), paid); assert.equal(await pof.paid.get(), null);
      mode = 'off'; await no(pof.certify(badge)); assert.equal(await payments(), ++paid); mode = 'well';
      const e = await no(pof.certify({ ...badge, tier: 2 })); assert.equal(e.code, 'PAID_LANDED'); assert.equal(await payments(), paid); assert.equal(await pof.paid.get(), null);
    });
    await t.test('a browser that keeps nothing: told before paying, and it still works', async () => {
      const p = await visit({ storage: new Map(disk), remembers: false });
      assert.ok((await p.privacy({ subjectKind: 2 })).warnings.some(x => x.code === 'NO_MEMORY' && x.level === 'warn'));
      assert.equal((await no(p.certify(badge))).code, 'NO_MEMORY'); assert.equal(await payments(), paid);
      assert.ok((await p.certify({ ...badge, payUnremembered: true })).relayed.certificate); assert.equal(await payments(), ++paid);
      const full = new Map(disk); full.setItem = (k, v) => { if (k.startsWith('pof:paid:')) throw Error('QuotaExceededError'); full.set(k, v); }; full.getItem = k => full.get(k) ?? null; full.removeItem = k => full.delete(k);
      assert.equal((await no((await visit({ storage: full })).certify(badge))).code, 'NO_MEMORY'); assert.equal(await payments(), paid, 'no record, no payment');
    });
    await t.test('a payment that is not seen is waited for, one that never landed is not counted as paid', async () => {
      node = 'blind'; const e = await no(pof.certify(badge)); assert.ok(['PAY_WAIT', 'RELAY_LOW'].includes(e.code), e.code); assert.equal(e.paid, true); assert.equal(await payments(), ++paid);
      const kept = (await pof.paid.get()).payment;
      for (node of ['behind', 'first']) { const x = await no(pof.certify(badge)); assert.equal(x.code, 'PAY_WAIT', node); assert.equal(x.paid, true); assert.equal((await pof.paid.get()).payment, kept, node); }
      node = 'well'; const r = await pof.certify(badge); assert.ok(r.relayed.certificate); assert.equal(r.payment, kept); assert.equal(await payments(), paid);
      node = 'lossy'; let x = await no(pof.certify(badge)); for (let i = 0; i < 4 && x.code === 'PAY_WAIT'; i++) x = await no(pof.certify({ ...badge, payNow: false }));
      assert.ok(['PAY_NEVER', 'CREDITS_NEEDED'].includes(x.code), x.code); assert.equal(await payments(), paid); assert.equal(await pof.paid.get(), null);
      node = 'well'; assert.ok((await pof.certify(badge)).relayed.certificate); assert.equal(await payments(), ++paid);
    });
    await t.test('paid from the wallet: the signature is kept before the payment leaves, and a payment without one is not given up early', async () => {
      const own = { ...badge, allowWalletPayer: true }; let before = null;
      const P = nodeWallet(url(proxy), W.keypair); const p = await visit({ wallet: P }); // this wallet sends through the same node
      sending = async () => { sending = null; before = await pof.paid.get(); };
      const r = await p.certify(own); assert.ok(r.relayed.certificate); assert.equal(before.payment, r.payment, 'written down before it left'); assert.equal(await payments(), ++paid);
      // a wallet that does not tell its signature, and a page that closes under it
      const Q = { ...nodeWallet(RPC, W.keypair), tellsSigned: false }, send = Q.send; Q.send = async (ix, o) => { await send(ix, { ...o, signed: null }); node = 'behind'; throw Error('the page was closed'); };
      const q = await visit({ wallet: Q }), e = await no(q.certify(own)); assert.equal(e.code, 'PAY_WAIT', e.message); assert.equal(e.paid, true); assert.equal((await pof.paid.get()).payment, null);
      node = 'well'; const again = await pof.certify(badge); assert.ok(again.payment); assert.ok(again.relayed.certificate); assert.equal(await payments(), ++paid, 'the one that was on its way, and no other');
      // declined: nothing was sent and nothing is remembered
      P.prompt = async () => { throw Object.assign(Error('declined'), { state: 'declined' }); }; assert.equal((await no(p.certify(own))).state, 'declined'); assert.equal(await pof.paid.get(), null); free++;
    });
    await t.test('a second window pays while the wallet is open: the first sends nothing and leaves that record alone', async () => {
      const P = nodeWallet(url(proxy), W.keypair), p = await visit({ wallet: P }), other = await visit(); let theirs = null;
      P.prompt = async () => { assert.ok(await other.paid.get()); await other.paid.forget(); assert.equal(await other.paid.get(), null, 'set aside is gone'); mode = 'low'; const x = await no(other.certify(badge)); assert.equal(x.code, 'RELAY_LOW', String(x.cause?.message || x.message)); theirs = (await other.paid.get()).payment; };
      const e = await no(p.certify({ ...badge, allowWalletPayer: true })); assert.equal(e.code, 'PAID_OTHER_TAB', e.message); assert.equal(await payments(), ++paid, 'one payment, the other window\'s'); assert.equal((await pof.paid.get()).payment, theirs); free++;
      mode = 'well'; const r = await pof.certify(badge); assert.equal(r.payment, theirs); assert.ok(r.relayed.certificate); assert.equal(await payments(), paid);
      // set aside in the other window while the wallet is open: nothing is sent either
      P.prompt = () => other.paid.forget(); assert.equal((await no(p.certify({ ...badge, allowWalletPayer: true }))).code, 'PAID_OTHER_TAB'); assert.equal(await payments(), paid); free++;
    });
    await t.test('the site serves every method the client asked the node for', async () => {
      const { refuse } = await import('../../api/rpc.js'); assert.ok(asked.size > 8);
      for (const method of asked) if (method !== 'requestAirdrop' && !/ProgramAccounts/.test(method)) assert.equal(refuse({ jsonrpc: '2.0', method, params: [] }), null, method);
    });
    assert.equal(quotes, paid + 2 + free, 'one quote for each payment, one for the full disk, one for the lost send and one for each that was stopped'); void owner;
  } finally { for (const s of [proxy, site]) { s.closeAllConnections(); s.close(); } }
});
