/* Test doubles built from the Helius SDK itself (not from the Verifier's code): a Rings tree of height 32 with the SDK's
   Poseidon, notes made with the SDK's Utxo class, nullifiers from the SDK's NullifierKey. The Verifier must agree with them. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as spr from '@heliuslabs/spr';
import * as internal from '@heliuslabs/spr/internal';
import * as V from '../dist/pof-verifier.mjs';

await spr.initializePoseidon();
export { spr, V };
export const TREE = '777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor';
export const hex = (b) => Buffer.from(b).toString('hex');
export const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pofv-test-'));

/** every key the tests make, by address, so a package can be signed by whichever key it names (the client holds them all) */
export const signers = new Map();
export function ring() {
  const seed = new Uint8Array(crypto.randomBytes(32));
  const kp = spr.ShieldedKeypair.fromKeypair(spr.SigningKey.fromEd25519Bytes(seed));
  const addr = kp.shieldedAddress();
  const r = { seed, kp, owner: addr.solanaAddress(), npk: addr.nullifierPublicKey, nk: kp.nullifierKey().secretBytes(), signing: addr.signingPublicKey, wallet: V.signerFromSeed(seed) };
  signers.set(r.owner, r.wallet);
  return r;
}

export class MemoryRings {
  constructor() { this.leaves = []; this.slotNow = 1_000_000n; this.created = new Map(); this.spentSet = new Set(); this.records = new Map(); this.history = []; this.headSlot = 0n; this.nfRoot = new Uint8Array(32).fill(7); this.fail = {}; }
  register(r) { this.records.set(r.owner, r.npk); }
  zero(level) { let z = new Uint8Array(32); for (let i = 0; i < level; i++) z = internal.poseidon([z, z]); return z; }
  rootAndPath(index) {
    let level = this.leaves.slice(); const path = []; let idx = index;
    for (let d = 0; d < 32; d++) {
      const sib = idx ^ 1; path.push(sib < level.length ? level[sib] : this.zero(d));
      const next = []; for (let i = 0; i < level.length; i += 2) next.push(internal.poseidon([level[i], i + 1 < level.length ? level[i + 1] : this.zero(d)]));
      level = next.length ? next : [this.zero(d + 1)]; idx >>= 1;
    }
    return { root: level[0], path };
  }
  /** a note made by the SDK's Utxo class; returns the opening the client would disclose */
  note(r, amount, { asset = spr.SOL_MINT, ageSlots = 10_000n } = {}) {
    const blinding = new Uint8Array(32); blinding.set(crypto.randomBytes(31), 1);
    const u = new spr.Utxo({ owner: r.signing, asset, amount: BigInt(amount), blinding });
    const commitment = u.hash(r.npk, 0);
    const leafIndex = this.leaves.length;
    this.leaves.push(commitment);
    const sig = V.toB58(new Uint8Array(crypto.randomBytes(64)));
    this.created.set(sig, { slot: this.slotNow - BigInt(ageSlots), tree: TREE, leafIndex: BigInt(leafIndex), commitment });
    this.history.push(this.rootAndPath(0).root); if (this.history.length > 500) this.history.shift();
    this.headSlot = this.slotNow - 5n;
    const nullifier = r.kp.nullifierKey().nullifier(commitment, blinding);
    return { opening: { tree: TREE, leafIndex: String(leafIndex), asset, amount: String(amount), blinding: hex(blinding), sig }, commitment, nullifier };
  }
  async slot() { return this.slotNow; }
  async treeHead(tree) { if (tree !== TREE) throw new V.PofError('RINGS_TREE', 'not a tree'); return { tree, treeId: 0, head: this.history.at(-1), headSlot: this.headSlot, history: this.history.slice(), nullifierHistory: [this.nfRoot], slot: this.slotNow }; }
  async merklePaths(tree, leaves) {
    return leaves.map(l => { const i = this.leaves.findIndex(x => hex(x) === hex(l)); if (i < 0) throw new V.PofError('NOT_IN_TREE', 'the Rings indexer has no Merkle path for one of the notes'); const { root, path } = this.rootAndPath(i); return { leaf: l, leafIndex: BigInt(i), path, root }; });
  }
  async registryNullifierKey(w) { return this.records.get(w) || null; }
  async spent(tree, nfs) { if (this.fail.spent) throw new V.PofError('INDEXER_UNAVAILABLE', 'down', 503); return nfs.map(n => this.spentSet.has(hex(n))); }
  async creation(sig, commitment) { const c = this.created.get(sig); return c && hex(c.commitment) === hex(commitment) ? { slot: c.slot, tree: c.tree, leafIndex: c.leafIndex } : null; }
  spend(nf) { this.spentSet.add(hex(nf)); }
}

export class FakeChain {
  constructor(rings) { this.rings = rings; this.certs = new Map(); this.sent = []; this.balance = 10_000_000_000n; this.inbox = []; }
  async slot() { return this.rings ? this.rings.slotNow : 1_000_000n; }
  async certificate(sh, asset) { return this.certs.get(hex(sh) + ':' + asset) || null; }
  async certify(x) {
    const a = V.decodeAttestation(x.attestation);
    this.certs.set(hex(a.subjectHash) + ':' + a.asset, { address: V.toB58(V.sha256(a.subjectHash, Uint8Array.of(a.asset))), status: 0, tier: a.tier, expirySlot: a.expirySlot, hashes: x.hashes.map(hex), payer: V.toB58(a.payer), controller: V.toB58(a.controller), nullsetHash: hex(a.nullsetHash), issuedSlot: a.issuedSlot });
    this.sent.push({ kind: 'certify', logIndex: x.logIndex }); this.balance -= 2_500_000n; return { signature: 'sigCertify' + this.sent.length, lamports: 2_500_000n };
  }
  async revokeSpent(x) {
    const c = this.certs.get(hex(x.subjectHash) + ':' + x.asset);
    const h = hex(V.saltedNullifier(x.salt, x.nullifier));
    if (!c || c.hashes[x.index] !== h) throw new Error('revoke: hash mismatch');
    if (!this.rings.spentSet.has(hex(x.nullifier))) throw new Error('revoke: not spent');
    c.status = 1; this.sent.push({ kind: 'revoke', index: x.index }); return { signature: 'sigRevoke' + this.sent.length, lamports: 5000n };
  }
  async anchorLog(size, root) { this.sent.push({ kind: 'anchor', size, root: hex(root) }); return { signature: 'sigAnchor', lamports: 5000n }; }
  async relayerBalance() { return this.balance; }
  /** an inbox entry without a reference models a payment that carried the memo being asked for */
  async incoming(since, reference) { return this.inbox.filter(t => !t.reference || t.reference === reference).map(t => ({ ...t, reference: t.reference || reference })); }
  async quoteLamports() { return { fee: 10_000_000n, rent: 3_000_000n, network: 10_000n }; }
  async maxAttestAge() { return 300n; }
  /** zk locks the tests put in place: hex tag → live */
  zk = new Set();
  async zkLocked(tags) { return tags.map(t => this.zk.has(hex(t))); }
}

/** the Verifier's own BlobStore over a stand-in for the Blob SDK, with the SDK's own words. `off` is what is wrong with the
 *  store now: { on: which paths, say: what the SDK answers }; a store that is gone reads as "not there" (the SDK's get gives
 *  null on a 404) */
export const GONE = 'Vercel Blob: This store does not exist.', SUSPENDED = 'Vercel Blob: This store has been suspended.';
export function blobStore() {
  const m = new Map(), store = new V.BlobStore('pof/'); store.off = null;
  const bad = (k) => store.off && store.off.on.test(k);
  store.blob = {
    async get(k) { if (bad(k)) { if (store.off.say === GONE) return null; throw new Error(store.off.say); } return m.has(k) ? { stream: new Response(m.get(k)).body } : null; },
    async put(k, body, { allowOverwrite }) {
      if (bad(k)) throw new Error(store.off.say);
      if (m.has(k) && !allowOverwrite) throw new Error('Vercel Blob: This blob already exists, use `allowOverwrite: true` if you want to overwrite it.');
      m.set(k, Buffer.from(body));
    },
    async del(k) { if (bad(k)) throw new Error(store.off.say); m.delete(k); },
    async list({ prefix }) { if (store.off && store.off.on.test(prefix)) throw new Error(store.off.say); return { blobs: [...m.keys()].filter(k => k.startsWith(prefix)).map(pathname => ({ pathname })), hasMore: false }; },
  };
  return store;
}

export function makeCtx({ relayFree = false, env = {}, store: given } = {}) {
  const dir = tmpdir();
  const store = given || new V.FsStore(dir);
  const rings = new MemoryRings();
  const chain = new FakeChain(rings);
  const programSigner = V.signerFromSeed(new Uint8Array(crypto.randomBytes(32)));
  const signer = V.signerFromSeed(new Uint8Array(crypto.randomBytes(32)));
  const relayerSigner = V.signerFromSeed(new Uint8Array(crypto.randomBytes(32)));
  const sealKey = new Uint8Array(crypto.randomBytes(32));
  const programId = programSigner.publicKey;
  const log = new V.TransparencyLog(store, signer, programId);
  const keeper = new V.Keeper(store, sealKey, rings, chain);
  const locks = new V.NoteLocks(store, V.sha256(sealKey), 9000n, chain);
  const witnessSecret = new Uint8Array(crypto.randomBytes(32));
  const escrow = new V.Escrow(store, [{ kid: 'witness-test', operator: 'test witness', x25519: hex(V.x25519Public(witnessSecret)) }]);
  const verifier = new V.Verifier({ programId, minAgeSlots: 150n, validitySlots: 6_480_000n, subjectProofSlots: 1500n, maxRootAgeSlots: 150n, relayer: relayerSigner.address, mints: { 0: V.ASSETS[0].mint, 1: V.ASSETS[1].mint }, bundleHash: V.bundleHash() }, signer, rings, log, keeper, locks, escrow);
  const relayer = new V.Relayer({ address: relayerSigner.address, verifierKey: signer.publicKey, programId, dailyCapLamports: 1_000_000_000n, balanceFloorLamports: 50_000_000n, quoteTtlSec: 1800, free: relayFree, hmacKey: V.sha256(sealKey, Uint8Array.of(1)) }, store, chain, log);
  keeper.publishers = { log, escrow };
  const linker = new V.Linker(store, (h, exp, ctl) => verifier.linkToken(h, exp, ctl));
  const ctx = { env: { POF_PROGRAM: V.toB58(programId), CRON_SECRET: 'cron-test', ...env }, programId, signer, relayerSigner, store, rings, chain, log, keeper, locks, escrow, witnessSecret, verifier, relayer, linker, sealKey, dir };
  return ctx;
}

/** a §4 package for these notes, as the client builds it: the ring owner signs the disclosure message; for a wallet or
 *  badge subject the subject key signs it too (`subjectSigner`, default: the ring's own wallet for kind 0); an X subject
 *  carries a link id bound to its controller (an unbound one passed in is re-issued bound, as a client that linked with its
 *  controller would hold) */
export function pkg(ctx, r, notes, { kind = 0, value, asset = 0, tier = 1, relay = false, proof, slot, controller, subjectSigner, ringSigner, controllerSigner } = {}) {
  const payer = relay ? ctx.relayerSigner.address : r.owner;
  const v = value ?? (kind === 0 ? r.owner : undefined);
  const s = slot ?? ctx.rings.slotNow - 10n;
  const ctl = kind === 1 ? (controller === null ? undefined : (controller || r.owner)) : v;
  let link = proof;
  if (kind === 1 && typeof link === 'string' && ctl) {
    const parts = link.split('.');
    if (parts.length === 4 && parts[1] === '11111111111111111111111111111111') link = ctx.verifier.linkToken(parts[0], Number(parts[2]), ctl);
  }
  const msg = V.disclosureMessage({ programId: V.toB58(ctx.programId), kind, value: v, ring: r.owner, controller: ctl || '11111111111111111111111111111111', asset, tier, payer, slot: s });
  const ringProof = hex((ringSigner || r.wallet).sign(msg));
  let subjectProof = link;
  if (kind === 0) subjectProof = proof ?? (subjectSigner ? hex(subjectSigner.sign(msg)) : undefined);
  if (kind === 2) subjectProof = proof ?? hex(subjectSigner.sign(msg));
  // the controller's signature: `controllerSigner` (null = the client does not hold that key), else the key the tests made
  const ctlSigner = kind === 1 && ctl ? (controllerSigner !== undefined ? controllerSigner : signers.get(ctl)) : null;
  const out = { v: 1, subject: { kind, value: v, slot: String(s), ...(subjectProof !== undefined ? { proof: subjectProof } : {}), ...(ctlSigner ? { controllerProof: hex(ctlSigner.sign(msg)) } : {}) }, asset, tier, ring: { owner: r.owner, nk: hex(r.nk), proof: ringProof }, notes: notes.map(n => n.opening), payer, relay };
  if (kind === 1 && ctl) out.controller = ctl;
  return out;
}
