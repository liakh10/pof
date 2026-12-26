/* wind-down.mjs and launch.mjs against a fake node, no validator: a list that was refused, cut short or could not be read must stop the
   wind-down before any program is closed, and the launch must not start without the owner's CA.   node program/test/wind-refusal.mjs */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Keypair } = require('@solana/web3.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pof-refusal-'));
const kp = Keypair.generate();                       // a throwaway key of this test
const keyFile = path.join(dir, 'dev.json');
fs.writeFileSync(keyFile, JSON.stringify([...kp.secretKey]), { mode: 0o600 });
const idl = JSON.parse(fs.readFileSync(path.join(root, 'idl/pof_gate.json'), 'utf8'));
const disc = Buffer.from(idl.accounts.find(a => a.name === 'Room').discriminator);
const junk = { pubkey: Keypair.generate().publicKey.toBase58(), account: { owner: 'gatSToJMD8ZPLa85fKj6seYHUtYx4ah3ptZvLkisLPU', lamports: 1_000_000, executable: false, rentEpoch: 0, space: 9, data: [Buffer.concat([disc, Buffer.from([1])]).toString('base64'), 'base64'] } };

const ctx = { context: { slot: 100 } };
let mode = 'empty', calls = [];
const err = (code, message) => ({ error: { code, message } });
function scan(method, params) {
  const v2 = method.endsWith('V2'), key = params[1]?.paginationKey;
  if (mode === 'empty') return v2 ? { result: { ...ctx, value: { accounts: [], paginationKey: null } } } : err(-32601, 'Method not found');
  if (mode === 'old-name') return v2 ? err(-32601, 'Method not found') : { result: { ...ctx, value: [] } };
  if (mode === 'gone') return err(-32601, 'Method not found');
  if (mode === 'busy') return err(-32005, 'Too many requests');
  if (mode === 'cut') return key ? err(-32000, 'timed out') : { result: { ...ctx, value: { accounts: [], paginationKey: 'next' } } };
  if (mode === 'left') return { result: { ...ctx, value: { accounts: [junk], paginationKey: null } } };   // an account no decoder reads
}
const srv = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const j = JSON.parse(b); calls.push(j.method);
  if (mode === '403' && j.method.startsWith('getProgramAccounts')) { res.statusCode = 403; return res.end('no'); }
  let r;
  if (j.method.startsWith('getProgramAccounts')) r = scan(j.method, j.params);
  else if (j.method === 'getAccountInfo') r = { result: { ...ctx, value: null } };
  else if (j.method === 'getBalance') r = { result: { ...ctx, value: 1_000_000_000 } };
  else r = err(-32601, 'Method not found');
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, ...r }));
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}`;
const go = (file, args) => new Promise(res => { let out = ''; const p = spawn('node', [file, ...args], { cwd: root }); p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (out += d)); p.on('exit', status => res({ status, out })); });

let ok = 0, bad = 0;
const check = (name, pass, out) => { pass ? ok++ : bad++; console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : '\n' + out}`); };
for (const [m, want] of [['empty', 0], ['old-name', 0], ['gone', 1], ['403', 1], ['busy', 1], ['cut', 1], ['left', 1]]) {
  mode = m; calls = [];
  const r = await go('wind-down.mjs', ['--url', url, '--keypair', keyFile]);
  const said = want ? !/no POF state|not deployed|done ·/.test(r.out) || (m === 'left' && /STOPPED: pof_gate still owns 1/.test(r.out)) : /no POF state/.test(r.out);
  check(`wind-down, lists ${m}: ${want ? 'stops, closes nothing' : 'reads whole, finds nothing'}`, r.status === want && said && !calls.includes('sendTransaction'), r.out);
}

// launch.mjs: not a local url, so the owner's rule applies. It stops before its first read of the chain
const cfg = path.join(dir, 'config.js');
for (const [ca, name] of [['SOON', 'SOON'], ['', 'empty'], ['not-an-address', 'not an address']]) {
  fs.writeFileSync(cfg, `window.POF = { NAME: "Proof of Funds", TICKER: "POF", CA: "${ca}", DOMAIN: "", ALT: "", START: "", LIVE: false };\n`);
  const r = await go('launch.mjs', ['--dry', '--as', kp.publicKey.toBase58(), '--url', 'http://pof.invalid', '--config', cfg]);
  check(`launch, CA ${name}: refuses`, r.status === 1 && /STOPPED: no CA in config\.js/.test(r.out), r.out);
}
srv.close();
fs.unlinkSync(keyFile); fs.unlinkSync(cfg); fs.rmdirSync(dir);
console.log(`\n  ${ok}/${ok + bad}`);
process.exit(bad ? 1 : 0);
