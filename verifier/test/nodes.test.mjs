/* One exhausted node must not hold the Verifier up: the list, the first live node, and web3.js reading through the next one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as web3 from '@solana/web3.js';
import * as V from '../dist/pof-verifier.mjs';

test('the nodes: own list, then the Helius pool on mainnet only', () => {
  assert.deepEqual(V.nodeList({ SOLANA_RPC: 'https://a.test,https://b.test', HELIUS_KEYS: 'k' }), ['https://a.test', 'https://b.test', 'https://mainnet.helius-rpc.com/?api-key=k']);
  assert.deepEqual(V.nodeList({ SOLANA_RPC: 'https://a.test', HELIUS_KEYS: 'k', POF_NETWORK: 'devnet' }), ['https://a.test']);
  assert.deepEqual(V.nodeList({}), ['http://127.0.0.1:8899']);
});
test('a node that answers 429 passes the call on at once', async () => {
  const serve = f => new Promise(r => { const s = http.createServer(async (q, a) => { let b = ''; for await (const c of q) b += c; f(JSON.parse(b), a); }); s.listen(0, '127.0.0.1', () => r(s)); });
  let refused = 0;
  const spent = await serve((_, a) => { refused++; a.writeHead(429).end('{}'); }), live = await serve((j, a) => a.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: 777 })));
  const urls = [spent, live].map(s => `http://127.0.0.1:${s.address().port}`);
  try {
    assert.deepEqual(await V.liveFirst(urls), [urls[1], urls[0]]);
    const chain = await V.makeProgramChain({ web3, rpcUrl: urls[0], rpcUrls: urls, programId: V.PROGRAM_ID, relayer: V.signerFromSeed(new Uint8Array(32).fill(3)), verifier: V.signerFromSeed(new Uint8Array(32).fill(4)), rings: null });
    const t = Date.now();
    assert.equal(Number(await chain.slot()), 777);
    assert.ok(Date.now() - t < 1500, 'no waiting on the exhausted node');
    assert.equal(refused, 2);
    assert.equal(Number(await chain.slot()), 777);
    assert.equal(refused, 2, 'the node that answered is asked first the next time');
  } finally { spent.closeAllConnections(); live.closeAllConnections(); spent.close(); live.close(); }
});
