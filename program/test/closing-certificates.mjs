/* Closing with certificates, rooms and members still there: wind-down.mjs whole against an in-process chain (no validator, no
   network, test keys). Everything is the two programs' own work; the Verifier is a test key.
     node program/test/closing-certificates.mjs        SO_DIR= other builds, WIND= another wind-down.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { windWorld, web3, check, done, tail } from '../../../_solkit/test/wind-kit.mjs';
import { makePof, subjectHash, sortHashes, sha256 } from '../js/pof.mjs';
const here = import.meta.dirname, q = makePof(web3), dir = process.env.SO_DIR || path.join(here, '../target/deploy'), SOL = 1e9;
const w = await windWorld({ programId: q.PID, so: path.join(dir, 'pof.so'), script: process.env.WIND || path.join(here, '../wind-down.mjs') }), { k } = w;
const gate = fs.readFileSync(path.join(dir, 'pof_gate.so')), asProgram = (id, so) => k.svm.addProgramWithLoader(id.toBase58(), so, 'BPFLoaderUpgradeab1e11111111111111111111111');
asProgram(q.GATE, gate);
const verifier = web3.Keypair.generate(), a = w.admin.publicKey, [ann, bob, cat, dan] = [k.wallet(5), k.wallet(5), k.wallet(5), k.wallet(5)], people = { ann, bob, cat, dan }, before = Object.fromEntries(Object.entries(people).map(([n, x]) => [n, k.lam(x.publicKey)]));
k.must(q.P.ix('init_config', { verifier: verifier.publicKey, relayer: a, dev: a }, { admin: a }), w.admin);
let nonce = 0;
/* a certificate for x's own wallet, its fee and rent paid by x */
const certify = x => { const slot = k.svm.getClock().slot, hash = subjectHash(0, x.publicKey.toBase58());
  const att = { subject_kind: 0, subject_hash: hash, asset: 0, tier: 1, tree_root: sha256('root'), root_slot: slot - 1n, null_hashes: sortHashes([sha256('n' + ++nonce)]), issued_slot: slot, expiry_slot: slot + 1000n, controller: x.publicKey, nonce: Buffer.alloc(16, nonce) };
  const cert = q.certPda(hash, 0), r = k.send([q.signIx(verifier, q.attestationBytes(att, x.publicKey)), q.P.ix('certify', { att, log_index: BigInt(nonce) }, { payer: x.publicKey, certificate: cert, holder_token: x.publicKey })], x); w.meet(cert); return { ...r, cert, hash }; };
const room = (x, id) => { const r = q.roomPda(x.publicKey, id); k.must(q.G.ix('create_room', { id: BigInt(id), asset: 0, min_tier: 1, name: Buffer.alloc(32, 65) }, { creator: x.publicKey, room: r, pof_config: q.K.config }), x); w.meet(r); return r; };
const join = (x, c, r) => { const m = q.memberPda(r, c.hash); const s = k.send(q.G.ix('join', { subject_hash: c.hash }, { controller: x.publicKey, payer: x.publicKey, room: r, member: m, certificate: c.cert, pof_config: q.K.config }), x); w.meet(m); return s; };
w.meet(q.K.config, q.K.treasury);
const cs = [ann, bob, cat].map(certify); if (!cs.every(c => c.ok)) throw Error(cs.map(c => c.err).join(' | '));
const r1 = room(ann, 1), r2 = room(dan, 7), js = [join(ann, cs[0], r1), join(bob, cs[1], r1), join(cat, cs[2], r2)]; if (!js.every(j => j.ok)) throw Error(js.map(j => j.err).join(' | '));
k.must(q.P.ix('revoke_by_holder', {}, { controller: bob.publicKey, certificate: cs[1].cert }), bob); // one revoked, its member still in the room
// cat's and dan's addresses hold a program now: a wallet's key can deploy one there. Both are owed rent
for (const x of [cat, dan]) { const l = k.lam(x.publicKey); asProgram(x.publicKey, gate); const acc = k.svm.getAccount(x.publicKey.toBase58()); before[x === cat ? 'cat' : 'dan'] += BigInt(acc.lamports) - l; }
w.plant();

const r = await w.close('--keep-programs'); check(r.code === 0 && !k.lam(q.K.config) && !k.lam(q.K.treasury), 'three certificates, two rooms, three members, two of the wallets programs by now: one run closes everything', tail(r));
const owned = [...cs.map(c => c.cert), r1, r2, q.memberPda(r1, cs[0].hash), q.memberPda(r1, cs[1].hash), q.memberPda(r2, cs[2].hash)].filter(x => k.lam(x) > 0n); check(!owned.length, '  no certificate, room or member left', String(owned.length || ''));
// what each spent for good is the fee of the certificate and nothing of the rents (5,000 lamports a signature aside)
const spent = Object.fromEntries(Object.entries(people).map(([n, x]) => [n, Number(before[n] - k.lam(x.publicKey)) / SOL]));
const fee = Math.max(spent.ann, spent.bob, spent.cat); check(spent.dan < 0.0001 && Math.max(...[spent.ann, spent.bob, spent.cat].map(x => Math.abs(x - fee))) < 0.0001, '  every rent came back to the wallet that paid it', JSON.stringify(spent));
const c = certify(ann); check(!c.ok, '  no certificate can be made afterwards');
const s = await w.close('--keep-programs'); check(s.code === 0 && /no POF state on chain/.test(s.out), 'run again: nothing left to do', tail(s));
w.end(); done();
