/* What an earlier run has already paid of pof's launch and sol-ops does not see, in SOL, for the "fund" step of the command in LAUNCH.md:
     node sol-ops.mjs fund $(echo "1.7 - $(node paid.mjs <dev pubkey>)" | bc) --keypair <file>
   sol-ops counts one program of a project, the first .so by name: pof. Here the rest is counted: pof_gate (on chain, or the half-written
   buffer of a stopped upload) and the relayer's float. Without it a second run would ask for that SOL again.
   Only what this wallet really paid counts: a program whose upgrade authority it is, a buffer it can write, never SOL a stranger
   sent to an address. No answer from a node: nothing is printed and it ends with 1, so the fund step stops instead of asking twice.
   Reads only; no key of the dev is needed. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { web3, here, pickUrl, connOf, flag, home, hideKey } from './ops.mjs';
const { PublicKey, Keypair } = web3;
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const GATE = new PublicKey(JSON.parse(fs.readFileSync(path.join(here, 'idl/pof_gate.json'), 'utf8')).address);
const FEES = 10_000_000; // the uploads' network fees, about 0.004 for both programs; the sum has 0.09 spare
const FLOAT = 100_000_000; // what launch.mjs tops the relayer up to
const pubOf = file => { try { return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf8')))).publicKey; } catch { return null; } };

export async function paid(conn, me, { gate = GATE, size, buffer, relayer }) {
  let got = 0;
  const prog = await conn.getAccountInfo(gate), live = prog && prog.executable && prog.owner.equals(LOADER);
  if (live) {
    const pd = await conn.getAccountInfo(new PublicKey(prog.data.subarray(4, 36)));
    if (pd && pd.data[12] === 1 && me.equals(new PublicKey(pd.data.subarray(13, 45)))) got += (await conn.getMinimumBalanceForRentExemption(size + 45)) + (await conn.getMinimumBalanceForRentExemption(36)) + FEES;
  } else if (buffer) {
    const b = await conn.getAccountInfo(buffer);
    if (b && b.owner.equals(LOADER) && b.data.length === 37 + size && b.data.readUInt32LE(0) === 1 && b.data[4] === 1 && me.equals(new PublicKey(b.data.subarray(5, 37)))) got += b.lamports + FEES;
  }
  // the float is filled only after both programs: before that the relayer's SOL is not this launch's
  if (live && relayer) got += Math.min(await conn.getBalance(relayer), FLOAT);
  return got;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const me = new PublicKey(process.argv[2]), dir = path.join(os.homedir(), '.sol-ops');
    const what = { size: fs.statSync(path.join(here, 'target/deploy/pof_gate.so')).size, buffer: pubOf(path.join(dir, `buffer-${GATE.toBase58()}.json`)), relayer: pubOf(home('~/.config/pof/relayer.json')) };
    let got;
    for (let i = 0; ; i++) { try { got = await paid(connOf(flag('url', '') || await pickUrl()), me, what); break; } catch (e) { if (i >= 4) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); } }
    process.stdout.write((got / 1e9).toFixed(4) + '\n');
  } catch (e) { process.stderr.write(`\n  what is already paid for pof could not be read (${hideKey(e.message).slice(0, 120)}): run the same command again. Nothing was sent.\n`); process.exit(1); }
}
