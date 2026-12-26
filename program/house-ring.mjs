/* The relayer's own Ring: its User Registry record, so holders can buy prepaid relay credits with a private transfer to it
   (without the record only "pay now" works). launch.mjs runs it after the relayer is funded; it can be run again at any time and
   changes nothing when the record exists. The relayer key signs and pays (its own rent); the key is never printed.
     node program/house-ring.mjs [--url <rpc>] [--dry <funded pubkey>]
   --dry: a throwaway key, a simulation paid for by that address on paper, nothing signed or sent, no key file read. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import web3 from '@solana/web3.js';
import * as S from '../client/dist/spr.js';
import { RINGS } from '../client/core.js';

const { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction, TransactionInstruction } = web3;
const REGISTRY = RINGS.registry;
globalThis.isSecureContext ??= true;   // the SDK's crypto asks for it; Node has no such flag

export async function houseRing({ conn, keypair, payer = keypair.publicKey, dry = false }) {
  S.setHasherSource(fs.readFileSync(new URL('../client/dist/hasher-simd.wasm', import.meta.url)));
  await S.initializePoseidon();
  const owner = keypair.publicKey.toBase58();
  const record = new PublicKey(await S.internalUserRecordAddress(owner));
  const read = () => conn.getAccountInfo(record, 'confirmed');         // throws when unread: never taken for "absent"
  const old = await read();
  if (old) { if (old.owner.toBase58() !== REGISTRY) throw Error('the record address belongs to another program'); return { already: true, record: record.toBase58() }; }
  const addr = S.ShieldedKeypair.fromKeypair(S.SigningKey.fromEd25519Bytes(keypair.secretKey.slice(0, 32))).shieldedAddress();
  const ix = await S.registerInstruction({ owner, payer: payer.toBase58(), nullifierPublicKey: addr.nullifierPublicKey, viewingPublicKey: addr.viewingPublicKey.toBytes() });
  const key = a => new PublicKey(a.address ?? a.pubkey);
  const w3 = new TransactionInstruction({ programId: new PublicKey(ix.programAddress ?? ix.programId), data: Buffer.from(ix.data),
    keys: ix.accounts.map(a => ({ pubkey: key(a), isSigner: a.isSigner ?? a.role >= 2, isWritable: a.isWritable ?? (a.role === 1 || a.role === 3) })) });
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), w3] }).compileToV0Message());
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: 'base64', addresses: [record.toBase58()] } });
  if (sim.value.err) throw Error('the registration is refused: ' + JSON.stringify(sim.value.err) + ' ' + (sim.value.logs || []).slice(-3).join(' | '));
  if (dry) return { dry: true, record: record.toBase58(), units: sim.value.unitsConsumed, lamports: sim.value.accounts?.[0]?.lamports };
  tx.sign([keypair]);
  const raw = tx.serialize();
  const signature = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 5 });
  for (;;) {
    await new Promise(r => setTimeout(r, 1500));
    const st = (await conn.getSignatureStatuses([signature])).value[0];
    if (st?.err) throw Error('the registration failed: ' + JSON.stringify(st.err));
    if (st && st.confirmationStatus && st.confirmationStatus !== 'processed') break;
    if ((await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) throw Error('the registration expired: run it again');
  }
  if (!(await read())) throw Error('sent, but the record is not there yet: run it again to check');
  return { record: record.toBase58(), signature };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const flag = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
  const conn = new Connection(flag('url', 'https://api.mainnet-beta.solana.com'), 'confirmed');
  const payer = flag('dry', '');
  try {
    const keypair = payer ? Keypair.generate() : Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/pof/relayer.json'), 'utf8'))));
    console.log(JSON.stringify(await houseRing({ conn, keypair, ...(payer ? { payer: new PublicKey(payer), dry: true } : {}) })));
    process.exit(0);
  } catch (e) { console.error('  ' + String(e.message || e).slice(0, 400)); process.exit(1); }
}
