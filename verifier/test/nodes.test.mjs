/* One exhausted node must not hold the Verifier up: the list, the first live node, and web3.js reading through the next one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

test('certify on a real connection: a lost send is uncertain, a refusal is a refusal, and a failed read after landing keeps the signature', async () => {
  const relayer = V.signerFromSeed(new Uint8Array(32).fill(3)), signer = V.signerFromSeed(new Uint8Array(32).fill(4)), P = new web3.PublicKey(V.PROGRAM_ID);
  const type = (t) => t === 'pubkey' ? 32 : t === 'bool' || t === 'u8' ? 1 : t === 'u16' ? 2 : t === 'u32' ? 4 : t === 'u64' || t === 'i64' ? 8 : t.array ? type(t.array[0]) * t.array[1] : t.vec ? 4 : t.option ? 1 : idl.types.find(x => x.name === t.defined.name).type.fields.reduce((n, f) => n + type(f.type), 0);
  const idl = JSON.parse(fs.readFileSync(new URL('../idl/pof.json', import.meta.url), 'utf8'));
  const config = Buffer.concat([Buffer.from(idl.accounts.find(a => a.name === 'Config').discriminator), Buffer.alloc(type({ defined: { name: 'Config' } }))]);
  let mode, sends, balances;
  const srv = http.createServer(async (q, a) => {
    let b = ''; for await (const c of q) b += c; const j = JSON.parse(b), ctx = (value) => ({ context: { slot: 9 }, value });
    const say = (o) => a.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: j.id, ...o }));
    if (j.method === 'getBalance') return ++balances > 1 && mode === 'landed' ? a.destroy() : say({ result: ctx(1e9) });
    if (j.method === 'getLatestBlockhash') return say({ result: ctx({ blockhash: P.toBase58(), lastValidBlockHeight: 100 }) });
    if (j.method === 'getAccountInfo') return say({ result: ctx(j.params[0] === CONFIG ? { data: [config.toString('base64'), 'base64'], owner: V.PROGRAM_ID, lamports: 1, executable: false, rentEpoch: 0 } : null) });
    if (j.method === 'sendTransaction') { sends++; if (mode === 'lost') return a.destroy(); if (mode === 'refused') return say({ error: { code: -32002, message: 'Transaction simulation failed: custom program error', data: { logs: [] } } });
      if (mode === 'known') return say({ error: { code: -32002, message: 'Transaction simulation failed: This transaction has already been processed', data: { logs: [] } } });
      return say({ result: V.toB58(Buffer.from(j.params[0], 'base64').subarray(1, 65)) }); }
    say({ error: { code: -32601, message: 'Method not found' } });
  });
  const CONFIG = web3.PublicKey.findProgramAddressSync([Buffer.from('config')], P)[0].toBase58();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  class Connection extends web3.Connection { async confirmTransaction() { return { value: { err: null } }; } } // no websocket here
  try {
    const chain = await V.makeProgramChain({ web3: { ...web3, Connection }, rpcUrl: `http://127.0.0.1:${srv.address().port}`, programId: V.PROGRAM_ID, relayer, verifier: signer, rings: null });
    const attestation = new Uint8Array(V.ATTESTATION_LEN); attestation.set(Buffer.from('POF1'));
    const go = async (m) => { mode = m; sends = balances = 0; return chain.certify({ attestation, signature: signer.sign(attestation), verifierKey: signer.publicKey, logIndex: 0, hashes: [new Uint8Array(32)] }).catch(e => e); };
    const lost = await go('lost'); assert.equal(lost.code, 'CHAIN_UNCERTAIN', lost.message); assert.match(lost.details.signature, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
    assert.equal((await go('refused')).code, 'CHAIN_REJECTED');
    for (const m of ['landed', 'known']) { const r = await go(m); assert.match(String(r.signature), /^[1-9A-HJ-NP-Za-km-z]{80,90}$/, m + ' ' + r.message); assert.equal(r.lamports, m === 'landed' ? null : 0n); assert.ok(r.certificate); }
  } finally { srv.closeAllConnections(); srv.close(); }
});
