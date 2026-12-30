/* Closing Proof of Funds, run with the dev wallet (the admin and upgrade authority of both programs). One run, at any moment, no
   waiting on anyone; a second run says nothing to do:
     1. close_begin: no certify or renew from now on (revocations still work)
     2. every certificate account expired at once (expire is open to anyone during the wind-down): each rent back to its payer
     2a. phase 2: every note lock released and every owner record closed (each rent back to its payer), the ZkConfig and the owner registry closed (rent to the dev)
     2b. every staged revoke path left behind closed (rent back to its revoker)
     3. every Room member evicted (their certificates are gone): each rent back to whoever paid it
     4. every Room released: each rent back to its creator
     5. withdraw_fees: the treasury's fees to the dev wallet
     6. close_config: the treasury's and the config's rent to the dev
     6b. the relayer's float back to the dev
     7. both programs closed through sol-ops, after a fresh read proves that neither owns an account (their rent back to the dev); --keep-programs skips this
   Nobody's money is held by POF: a certificate holds only its own rent, which goes back to the account that paid it.

     node program/wind-down.mjs --keypair ~/keys/pof-dev.json
     node program/wind-down.mjs --dry --as <dev pubkey>       what it would do, nothing sent
     --url http://127.0.0.1:50899 for the local chain (test/closing.mjs) */
import { web3, flag, has, home, sol, t, pickUrl, isLocal, loadKey, makeSender, solOps, connOf, hideKey } from './ops.mjs';
import { makeScan, requireComplete } from '../../_solkit/scan.js';
import { makePof } from './js/pof.mjs';
const { PublicKey } = web3;

// an uncaught error never prints the RPC's api key
const scrub = e => String((e && (e.stack || e.message)) || e).replace(/api-key=[\w-]+/g, 'api-key=…');
process.on('uncaughtException', e => { console.log('\n  stopped: ' + scrub(e) + '\n'); process.exit(1); });
process.on('unhandledRejection', e => { console.log('\n  stopped: ' + scrub(e) + '\n'); process.exit(1); });
const DRY = has('dry');
const url = await pickUrl();
const LOCAL = isLocal(url);
const conn = connOf(url);
const q = makePof(web3);
const keyFile = home(flag('keypair', '~/keys/pof-dev.json'));
let signer = null, dev;
if (DRY) dev = new PublicKey(flag('as'));
else { try { signer = loadKey(keyFile); } catch { console.log('\n  could not read the dev key file (pass --keypair)\n'); process.exit(1); } dev = signer.publicKey; }
const send = makeSender(conn, dev, { local: LOCAL, dry: DRY, signer });
const start = DRY ? 0 : await conn.getBalance(dev, 'confirmed');
console.log(`\n  Proof of Funds wind-down · pof ${q.PID.toBase58()} · pof_gate ${q.GATE.toBase58()}\n  dev ${dev.toBase58()}${DRY ? ' (simulation)' : ''}${LOCAL ? ' · local' : ''}`);

// plain SOL sent to an address of the program is not its account
const ours = a => (a && a.owner.equals(q.PID) ? a : null);
const cfgInfo = ours(await conn.getAccountInfo(q.K.config));
const cfg = cfgInfo ? q.P.decodeAccount('Config', cfgInfo.data) : null;
if (cfg && cfg.admin !== dev.toBase58()) { console.log(`  the admin is ${cfg.admin}, not this wallet: stopped\n`); process.exit(1); }
/* A list that could not be read stops the run: it never counts as empty. V2 (paged) first, the old name only where V2 is not served. */
const scan = makeScan({ rpc: async (method, params) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => null);
  if (j && j.error) throw Object.assign(Error(`${method}: ${j.error.message}`), { code: j.error.code });
  if (!r.ok || !j) throw Object.assign(Error(`${method}: HTTP ${r.status}`), { code: r.status });
  return j.result;
} });
const readAll = async prog => {
  for (let tries = 0; ; tries++) {
    try { return requireComplete(await scan.programAccounts(prog.toBase58())).accounts.map(a => ({ pubkey: new PublicKey(a.pubkey), data: Buffer.from(a.account.data[0], 'base64') })); }
    catch (e) {
      if (tries < 3) { await new Promise(r => setTimeout(r, LOCAL ? 50 : 3000)); continue; }
      throw Error(`the accounts of ${prog.toBase58().slice(0, 8)}… could not be read (${hideKey(e.cause?.message || e.message)}). Nothing is counted as empty and neither program is closed. Run the same command again`);
    }
  }
};
const list = async (prog, codec, name) => (await readAll(prog)).map(x => { try { return { address: x.pubkey, ...codec.decodeAccount(name, x.data) }; } catch { return null; } }).filter(Boolean);
const run = async (ixs, label) => { try { return await send(ixs, label, { units: 200_000 }); } catch (e) { console.log('  ' + String(e.message).split('\n')[0]); throw e; } };

/* 1 */
if (cfg && !cfg.closing) await run([q.P.ix('close_begin', {}, { admin: dev })], 'close_begin: no certify or renew from now on');
else if (cfg) console.log('  close_begin: already winding down');
/* 2 */
if (cfg) {
  const certs = await list(q.PID, q.P, 'Certificate');
  if (certs.length) console.log(`  ${certs.length} certificate account(s) to close`);
  for (const c of certs) await run([q.P.ix('expire', {}, { caller: dev, certificate: c.address, payer: new PublicKey(c.payer) })], `expire ${c.address.toBase58().slice(0, 8)}… (${['live', 'revoked spent', 'revoked by holder'][c.status] || c.status}, tier ${c.tier}): rent back to ${c.payer.slice(0, 8)}…`);
}
/* 2a: phase 2 (audit LW-01): every note lock released (their certificates are gone), then the ZkConfig and the owner registry closed */
if (cfg) {
  for (const l of await list(q.PID, q.P, 'NoteLock')) await run([q.P.ix('release_note_lock', {}, { lock: l.address, certificate: new PublicKey(l.certificate), payer: new PublicKey(l.payer) })], `release note lock ${l.address.toBase58().slice(0, 8)}…: rent back to ${l.payer.slice(0, 8)}…`);
  for (const o of await list(q.PID, q.P, 'ZkOwner')) await run([q.P.ix('close_owner_record', {}, { owner_record: o.address, payer: new PublicKey(o.payer) })], `close owner record ${o.address.toBase58().slice(0, 8)}…: rent back to ${o.payer.slice(0, 8)}…`);
  const zkAddr = q.pda([Buffer.from('zk')]), regAddr = q.pda([Buffer.from('zkreg')]);
  if (ours(await conn.getAccountInfo(zkAddr))) await run([q.P.ix('close_zk', {}, { admin: dev, zk: zkAddr, registry: regAddr })], 'close_zk: the ZkConfig and the owner registry closed, their rent to the dev');
  // registering stays open until the registry is gone: an owner record made since the first list could never be closed after the config
  for (const o of await list(q.PID, q.P, 'ZkOwner')) await run([q.P.ix('close_owner_record', {}, { owner_record: o.address, payer: new PublicKey(o.payer) })], `close owner record ${o.address.toBase58().slice(0, 8)}…: rent back to ${o.payer.slice(0, 8)}…`);
}
/* 2b: staged revoke paths left behind (each rent back to its revoker) */
if (cfg) for (const b of await list(q.PID, q.P, 'PathBuffer')) await run([q.P.ix('close_path', {}, { caller: dev, buffer: b.address, revoker: new PublicKey(b.revoker) })], `close a staged revoke path ${b.address.toBase58().slice(0, 8)}…: rent back to ${b.revoker.slice(0, 8)}…`);
/* 3, 4 */
const members = await list(q.GATE, q.G, 'Member');
for (const m of members) await run([q.G.ix('evict', {}, { caller: dev, room: new PublicKey(m.room), member: m.address, payer: new PublicKey(m.payer), certificate: new PublicKey(m.certificate), pof_config: q.K.config })], `evict member ${m.address.toBase58().slice(0, 8)}…: rent back to ${m.payer.slice(0, 8)}…`);
const rooms = await list(q.GATE, q.G, 'Room');
for (const r of rooms) await run([q.G.ix('release_room', {}, { caller: dev, room: r.address, creator: new PublicKey(r.creator), pof_config: q.K.config })], `release room ${r.address.toBase58().slice(0, 8)}…: rent back to its creator ${r.creator.slice(0, 8)}…`);
/* 5, 6 */
if (cfg) {
  const ti = await conn.getAccountInfo(q.K.treasury);
  const free = ti ? BigInt(ti.lamports) - BigInt(await conn.getMinimumBalanceForRentExemption(ti.data.length)) : 0n;
  if (free > 0n) await run([q.P.ix('withdraw_fees', { lamports: 0n }, { admin: dev, dev: new PublicKey(cfg.dev) })], `withdraw_fees: ${sol(free)} SOL to the dev wallet ${cfg.dev.slice(0, 8)}…`);
  await run([q.P.ix('close_config', {}, { admin: dev })], 'close_config: the treasury and the config closed, their rent to the dev');
}
if (!cfg && !members.length && !rooms.length) console.log('  no POF state on chain');
/* 6b: the relayer's float back to the dev (rents of relayed certificates have just come back to it) */
{
  let relayer = null; try { relayer = LOCAL ? null : loadKey('~/.config/pof/relayer.json'); } catch {}
  if (relayer) {
    const bal = await conn.getBalance(relayer.publicKey, 'confirmed');
    if (bal > 5000 && DRY) console.log(`  relayer ${relayer.publicKey.toBase58().slice(0, 8)}…: ${sol(bal)} SOL would go back to the dev`);
    else if (bal > 5000) await send([web3.SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: dev, lamports: bal })], `relayer float: ${sol(bal)} SOL back to the dev`, { extra: [relayer], units: 1000 });
  } else if (!LOCAL) console.log('  no relayer key on this machine: its balance, if any, stays where it is');
}
/* 7: only when both programs are proven empty. A program closed over a live account locks that account's rent for good */
if (!has('keep-programs')) {
  if (!DRY) for (const [name, id] of [['pof_gate', q.GATE], ['pof', q.PID]]) {
    const left = (await readAll(id)).filter(x => x.data.some(b => b)); // all zeros: an empty account a stranger assigned, with nothing of ours in it
    if (left.length) { console.log(`\n  STOPPED: ${name} still owns ${left.length} account(s) with rent inside, so no program is closed. Run the same command again\n`); process.exit(1); }
  }
  for (const name of ['pof_gate', 'pof']) {
    const id = name === 'pof' ? q.PID : q.GATE;
    const p = await conn.getAccountInfo(id);
    const pd = p ? await conn.getAccountInfo(new PublicKey(p.data.subarray(4, 36))) : null;
    if (!pd) { console.log(`  ${name}: not deployed (or already closed)`); continue; }
    if (DRY) { console.log(`  ${name}: would be closed by sol-ops, ${sol(pd.lamports)} SOL back`); continue; }
    console.log(`  ${t()}  sol-ops close ${name}…`);
    const r = solOps('close', name, keyFile, url);
    console.log(r.tail);
    if (r.status !== 0) { console.log(`  ${name} did not close: run the same command again\n`); process.exit(1); }
  }
}
if (!DRY) console.log(`\n  done · the dev ${dev.toBase58()} got back ${sol((await conn.getBalance(dev, 'confirmed')) - start)} SOL in this run\n`);
process.exit(0);
