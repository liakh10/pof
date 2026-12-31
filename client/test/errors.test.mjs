import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { explain, CODES } from '../errors.js';
test('every Verifier refusal a holder can meet has a sentence', () => {
  const src = fs.readdirSync(new URL('../../verifier/src/', import.meta.url)).map(f => fs.readFileSync(new URL('../../verifier/src/' + f, import.meta.url), 'utf8')).join('\n');
  const holderFacing = ['NOT_IN_TREE', 'NOTE_SPENT', 'NOTE_TOO_NEW', 'BELOW_TIER', 'NULLIFIER_KEY_MISMATCH', 'NO_RING', 'SUBJECT_PROOF_STALE', 'BAD_SUBJECT_PROOF', 'LINK_EXPIRED', 'STALE_ROOT', 'RELAY_OFF', 'NOTE_IN_USE', 'BAD_CONTROLLER', 'RATE_LIMITED', 'INDEXER_UNAVAILABLE', 'MIXED_TREES', 'DUPLICATE_NOTES'];
  for (const c of holderFacing) { assert.ok(src.includes(`'${c}'`), c + ' is still a Verifier code'); assert.ok(CODES.includes(c), c + ' is explained'); }
});
test('wallet and chain failures are recognised', () => {
  assert.equal(explain({ silent: true, declined: true, message: 'You declined in the wallet.' }).silent, true);
  assert.equal(explain(Object.assign(Error('simulation failed: {"InstructionError":[0,{"Custom":1}]}'), { logs: ['Transfer: insufficient lamports 5, need 10'] })).code, 'LOW_SOL');
  assert.equal(explain(Error('the transaction expired before it was confirmed')).code, 'EXPIRED_TX');
  assert.match(explain({ code: 'NOTE_TOO_NEW', details: { waitSlots: 100 } }).action, /about 22 s \(100 slots\)/);
  assert.equal(explain({ code: 'SOMETHING_NEW', message: 'odd' }).title, 'odd');
});

test('a paid certify is repeated as the same request, and an answer that stays lost never invites a second payment', async () => {
  const { submitRelayed } = await import('../pof-client.js');
  const run = async (...answers) => { let n = 0; const send = async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a && a.signature) return a; throw Object.assign(Error('x'), { code: a }); }; try { return { ok: (await submitRelayed(send, { wait: async () => {} })).signature, n }; } catch (e) { return { code: e.code, cause: e.cause?.code, n }; } };
  const landed = { signature: 'S' };
  assert.deepEqual(await run('NOT_PAID', 'NOT_PAID', landed), { ok: 'S', n: 3 });
  assert.deepEqual(await run('CHAIN_UNCERTAIN', 'INTERNAL', undefined, landed), { ok: 'S', n: 4 });
  assert.deepEqual(await run('CHAIN_UNCERTAIN'), { code: 'CHAIN_UNCERTAIN', cause: 'CHAIN_UNCERTAIN', n: 5 });
  for (const c of ['NOT_PAID', 'CREDIT_USED']) assert.deepEqual(await run('BAD_ANSWER', c), { code: 'CHAIN_UNCERTAIN', cause: c, n: 2 }); // done already, its answer lost
  assert.deepEqual(await run('BAD_ANSWER', 'CHAIN_REJECTED'), { code: 'CHAIN_REJECTED', cause: undefined, n: 2 });
  for (const c of ['CREDIT_USED', 'RELAY_CAP', 'BAD_QUOTE']) assert.deepEqual(await run(c), { code: c, cause: undefined, n: 1 });
  assert.equal((await run('NOT_PAID')).n, 20);
  const x = explain({ code: 'CHAIN_UNCERTAIN' }); assert.equal(x.retry, false); assert.match(x.action, /before you certify or pay again/);
});
