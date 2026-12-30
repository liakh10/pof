/* One node must never decide whether the site answers. The first node answers 429, 401, 403, 502 or says nothing, then all of ours
   are dead: the visitor still gets the number. When nobody answers, that is an error, never a zero.
   No network: fetch is replaced.   node api/v1/_test/nodes.mjs */
const ONE = 'https://one.test/?key=SECRET', TWO = 'https://two.test/?key=SECRET', FULL = 'https://api.mainnet-beta.solana.com', RECENT = 'https://solana-rpc.publicnode.com';
const MODES = ['429', '401', '403', '502', 'hang', 'dead', 'nobody'], MODE = process.argv[2];
if (!MODE) { // every case in a process of its own, so nothing learned about a node in one helps the next
  const { spawnSync } = await import('node:child_process');
  const failed = MODES.filter(m => spawnSync(process.execPath, [process.argv[1], m], { stdio: 'inherit' }).status);
  console.log(failed.length ? `nodes: ${failed.length} failed` : 'nodes: all good'); process.exit(failed.length ? 1 : 0);
}
process.env.SOLANA_RPC = `${ONE},${TWO}`;
const real = globalThis.fetch; let how = {};
globalThis.fetch = async (u, init) => {
  u = String(u); if (![ONE, TWO, FULL, RECENT].includes(u)) return real(u, init);
  const mode = how[u] ?? 'good', b = JSON.parse(init.body);
  if (mode === 'hang') return new Promise((_, no) => { const keep = setTimeout(() => {}, 60_000); init.signal.addEventListener('abort', () => { clearTimeout(keep); no(init.signal.reason); }); });
  if (typeof mode === 'number') return new Response('no', { status: mode });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: b.method === 'getMinimumBalanceForRentExemption' ? 2039280 : { context: { slot: 1 }, value: [null] } }), { headers: { 'content-type': 'application/json' } });
};
let bad = 0; const ok = (name, yes, more = '') => { if (!yes) bad++; console.log(`  ${yes ? 'ok  ' : 'FAIL'} ${name} ${more}`); };
const fresh = async r => { const { forward } = await import(`../../rpc.js?r=${r}`); return async () => { const x = await forward(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [['11111111111111111111111111111111']] }), process.env, 'mainnet'); return Array.isArray(JSON.parse(x.text).result?.value) ? true : x.text; }; };
how = MODE === 'dead' ? { [ONE]: 429, [TWO]: 401 } : MODE === 'nobody' ? { [ONE]: 429, [TWO]: 502, [FULL]: 429, [RECENT]: 403 } : { [ONE]: Number(MODE) || MODE };
const ask = await fresh(1), t = Date.now(), v = await ask(), ms = Date.now() - t;
if (MODE === 'nobody') ok('nobody answers: an error, no zero, no key in it', v !== true && /error|answer/i.test(String(v)) && !/SECRET|one\.test/.test(String(v)), String(v).slice(0, 110));
else ok(MODE === 'dead' ? 'all of ours dead: a public node answers' : `first node ${MODE}: the visitor still gets an answer`, v === true && ms < 8000, `${ms} ms`);
process.exit(bad ? 1 : 0);
