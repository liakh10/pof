/* The Blob store when it is gone or suspended: an error everywhere it guards a payment, a credit, a note or the log, never
   "taken already". Nothing is sent, nothing is used up, and the same request passes when the store is back. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { V, ring, makeCtx, pkg, hex, blobStore, GONE, SUSPENDED } from './helpers.mjs';

const SOL = 1_000_000_000n;
const said = async (p) => { try { await p; } catch (e) { return e.code || e.message; } return 'no error'; };
const body = (out, more) => ({ attestation: out.attestation, signature: out.signature, logIndex: out.logIndex, hashes: out.hashes, ...more });
const handle = async (c, value, r = ring(), notes) => {
  c.rings.register(r); const ctl = ring();
  return pkg(c, r, notes || [c.rings.note(r, 3n * SOL)], { kind: 1, value, proof: c.verifier.linkToken(value, Math.floor(Date.now() / 1000) + 600, ctl.owner), relay: true, controller: ctl.owner });
};
const sent = (c) => c.chain.sent.filter(x => x.kind === 'certify').length;
const STATES = [GONE, SUSPENDED];

test('create: true for a new key, false for a taken one, an error for a store that is gone or suspended', async () => {
  const s = blobStore(), one = Uint8Array.of(1);
  assert.equal(await s.create('a', one), true);
  assert.equal(await s.create('a', one), false);
  for (const say of [...STATES, 'Vercel Blob: Access denied, please provide a valid token for this resource.', 'Vercel Blob: The requested blob does not exist', 'request 4091 failed']) {
    s.off = { on: /./, say };
    await assert.rejects(s.create('a', one), { message: say }); await assert.rejects(s.create('b', one), { message: say });
  }
  s.off = null;
  assert.equal((await Promise.all(Array.from({ length: 20 }, () => s.create('c', one)))).filter(Boolean).length, 1);
});

test('a payment: not called unpaid and not used up while the store is gone; it pays once when the store is back', async () => {
  for (const say of STATES) for (const on of [/relay\/spend\//, /relay\/paid\//]) {
    const c = makeCtx({ store: blobStore() });
    const out = await c.verifier.attest(await handle(c, 'payer')), q = await c.relayer.quote(), req = body(out, { quote: q.quote });
    c.chain.inbox.push({ signature: 'pay1', slot: c.rings.slotNow, lamports: BigInt(q.lamports) });
    c.store.off = { on, say };
    assert.equal(await said(c.relayer.certify(req)), say); assert.equal(sent(c), 0);
    c.store.off = null;
    assert.equal(await c.store.get('relay/paid/pay1'), null); assert.deepEqual(await c.store.list('relay/spend/'), [], 'the cap got its part back');
    assert.equal((await c.relayer.certify(req)).payment, 'pay1'); assert.equal(sent(c), 1);
    assert.equal(await said(c.relayer.certify(req)), 'NOT_PAID'); assert.equal(sent(c), 1);
  }
});

test('a certificate that landed is answered as landed when the store goes away after the send, and its payment pays nothing else', async () => {
  const c = makeCtx({ store: blobStore() });
  const out = await c.verifier.attest(await handle(c, 'lander')), q = await c.relayer.quote();
  c.chain.inbox.push({ signature: 'pay2', slot: c.rings.slotNow, lamports: BigInt(q.lamports) });
  const real = c.chain.certify.bind(c.chain);
  c.chain.certify = async (x) => { const r = await real(x); c.store.off = { on: /./, say: GONE }; return r; };
  const r = await c.relayer.certify(body(out, { quote: q.quote }));
  assert.ok(r.signature); assert.equal(r.payment, 'pay2'); assert.ok(r.certificate);
  c.store.off = null; c.chain.certify = real;
  assert.equal((await c.store.list('relay/spend/')).length, 1, 'its cost stays counted');
  const other = await c.verifier.attest(await handle(c, 'other'));
  assert.equal(await said(c.relayer.certify(body(other, { quote: q.quote }))), 'NOT_PAID'); assert.equal(sent(c), 1);
});

test('credits: a claim and a spend fail while the store is gone, and neither the transfer nor the credit is used up', async () => {
  const B = await import('../lib/blind.mjs');
  const j = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }), h = (x) => Buffer.from(x, 'base64url').toString('hex');
  const key = V.creditKeyFromJson(JSON.stringify({ n: h(j.n), e: h(j.e), d: h(j.d) }));
  for (const say of STATES) {
    const c = makeCtx({ store: blobStore() }), holder = ring(), signature = '5'.repeat(88);
    const credits = c.relayer.credits = new V.Credits(c.store, key, { received: async () => ({ lamports: 50_000_000n, signers: [holder.owner] }) }, c.relayerSigner.address, 10_000_000n, [5]);
    const pub = credits.offer().key, tokens = Array.from({ length: 5 }, () => crypto.randomBytes(32).toString('hex')), bl = await Promise.all(tokens.map(t => B.blind(pub, t))), blinded = bl.map(x => x.blinded);
    const claim = { signature, owner: holder.owner, blinded, proof: hex(holder.wallet.sign(V.claimMessage({ signature, owner: holder.owner, kid: key.kid, blinded }))) };
    c.store.off = { on: /relay\/credits\/claim\//, say };
    assert.equal(await said(credits.claim(claim)), say);
    c.store.off = null;
    const got = await credits.claim(claim), credit = { kid: key.kid, token: tokens[0], signature: B.unblind(pub, got.signatures[0], bl[0].r) };
    const req = body(await c.verifier.attest(await handle(c, 'creditor')), { credit });
    c.store.off = { on: /relay\/credits\/spent\//, say };
    assert.equal(await said(c.relayer.certify(req)), say); assert.equal(sent(c), 0);
    c.store.off = null;
    assert.equal((await c.relayer.certify(req)).credit, 'spent'); assert.equal(await said(c.relayer.certify(req)), 'CREDIT_USED'); assert.equal(sent(c), 1);
  }
});

test('a note: no attestation while its lock cannot be written, and one note still backs one certificate afterwards', async () => {
  for (const say of STATES) {
    const c = makeCtx({ store: blobStore() }), r = ring(); c.rings.register(r);
    const notes = [c.rings.note(r, 3n * SOL)], first = await handle(c, 'one', r, notes), second = await handle(c, 'two', r, notes);
    c.store.off = { on: /pof\/notes\//, say };
    assert.equal(await said(c.verifier.attest(first)), say); assert.equal(await said(c.verifier.attest(second)), say);
    c.store.off = null;
    assert.ok((await c.verifier.attest(first)).signature); assert.equal(await said(c.verifier.attest(second)), 'NOTE_IN_USE');
  }
});

test('the log: an append to a store that is gone is an error, not a busy log', async () => {
  const c = makeCtx({ store: blobStore() });
  c.store.off = { on: /pof\/log\//, say: GONE };
  assert.equal(await said(c.log.append(new Uint8Array(377))), GONE);
});

test('the chain goes silent after the certificate landed: the holder gets the landed answer', async () => {
  const c = makeCtx(), out = await c.verifier.attest(await handle(c, 'silent')), q = await c.relayer.quote();
  c.chain.inbox.push({ signature: 'pay3', slot: c.rings.slotNow, lamports: BigInt(q.lamports) });
  const real = c.chain.certify.bind(c.chain), read = c.chain.certificate.bind(c.chain), silent = async () => { throw new Error('fetch failed'); };
  c.chain.certify = async (x) => { const r = await real(x); c.chain.certificate = silent; return { ...r, lamports: null }; };
  const r = await c.relayer.certify(body(out, { quote: q.quote }));
  assert.equal(r.signature, 'sigCertify1'); assert.equal(r.payment, 'pay3'); assert.equal(r.certificate, null);
  assert.match((await c.store.list('relay/spend/'))[0], new RegExp(`-${BigInt(q.lamports) - BigInt(q.parts.tag)}-`), 'an unknown cost stays counted as reserved');
  c.chain.certificate = read; c.chain.certify = real;
  assert.equal(await said(c.relayer.certify(body(out, { quote: q.quote }))), 'NOT_PAID');
});

test('not known whether it landed: the answer says so, the payment is neither freed nor asked for again, the same request finishes it', async () => {
  // the program refuses the repeat of an attestation that landed (AlreadyLive)
  for (const first of ['CHAIN_UNCERTAIN', 'CHAIN_REJECTED', undefined]) {
    const c = makeCtx(), out = await c.verifier.attest(await handle(c, 'unsure')), q = await c.relayer.quote(), req = body(out, { quote: q.quote });
    c.chain.inbox.push({ signature: 'pay4', slot: c.rings.slotNow, lamports: BigInt(q.lamports) });
    const real = c.chain.certify.bind(c.chain), read = c.chain.certificate.bind(c.chain), silent = async () => { throw new Error('fetch failed'); };
    c.chain.certify = async (x) => { await real(x); throw first ? new V.PofError(first, 'x', 502, first === 'CHAIN_UNCERTAIN' ? { signature: 'sigU' } : undefined) : new Error('socket hang up'); };
    c.chain.certificate = silent;
    const e = await c.relayer.certify(req).catch(x => x);
    assert.equal(e.code, 'CHAIN_UNCERTAIN'); assert.match(e.message, /Do not pay again/); assert.equal(e.details.retrySame, true); assert.equal(e.details.signature, first === 'CHAIN_UNCERTAIN' ? 'sigU' : undefined);
    const other = await c.verifier.attest(await handle(c, 'other2')); // the payment buys nothing else meanwhile
    assert.equal(await said(c.relayer.certify(body(other, { quote: q.quote }))), 'NOT_PAID');
    c.chain.certificate = read; c.chain.certify = async () => { throw new V.PofError('CHAIN_REJECTED', 'AlreadyLive', 502); };
    const r = await c.relayer.certify(req);
    assert.equal(r.payment, 'pay4'); assert.ok(r.certificate); assert.equal(sent(c), 1);
  }
});

test('a quote paid in time is honoured after it ran out; one paid too late, or not named, is not; a used payment says so', async () => {
  const c = makeCtx(); c.relayer.cfg.quoteTtlSec = -1; // every quote has run out at once
  const P = V.toB58(new Uint8Array(crypto.randomBytes(64))), out = await c.verifier.attest(await handle(c, 'later')), q = await c.relayer.quote(), req = body(out, { quote: q.quote });
  c.relayer.cfg.quoteTtlSec = 1800;
  const pay = { signature: P, slot: c.rings.slotNow, lamports: BigInt(q.lamports) }; c.chain.inbox.push(pay);
  assert.equal(await said(c.relayer.certify(req)), 'QUOTE_EXPIRED');
  pay.slot += 1800n * 6n + 1n; assert.equal(await said(c.relayer.certify({ ...req, payment: P })), 'QUOTE_EXPIRED');
  pay.slot = c.rings.slotNow; assert.equal((await c.relayer.certify({ ...req, payment: P })).payment, P);
  const e = await c.relayer.certify({ ...req, payment: P }).catch(x => x);
  assert.equal(e.code, 'NOT_PAID'); assert.deepEqual(e.details, { used: true, done: true, certify: 'sigCertify1' }); assert.equal(sent(c), 1);
});
