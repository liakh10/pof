/* Review of 2026-12-30: what a stranger can leave in the closing's way.
   wind-down.mjs whole, against an in-process chain (no validator, no network, test keys).
     node program/test/review-1230b.mjs        SO= another build, WIND= another wind-down.mjs */
import path from 'node:path';
import { windWorld, web3, check, done, tail } from '../../../_solkit/test/wind-kit.mjs';
import { makePof } from '../js/pof.mjs';
const here = import.meta.dirname, q = makePof(web3), dir = process.env.SO_DIR || path.join(here, '../target/deploy');
const w = await windWorld({ programId: q.PID, so: path.join(dir, 'pof.so'), script: process.env.WIND || path.join(here, '../wind-down.mjs') }), { k } = w;
k.svm.addProgramWithLoader(q.GATE.toBase58(), (await import('node:fs')).readFileSync(path.join(dir, 'pof_gate.so')), 'BPFLoaderUpgradeab1e11111111111111111111111');
w.meet(q.K.config, q.K.treasury); const a = w.admin.publicKey;
k.must(q.P.ix('init_config', { verifier: a, relayer: a, dev: a }, { admin: a }), w.admin);
// the PDA of the ZkConfig, which the launch build does not have; two empty accounts, one on each program
w.dust(q.pda([Buffer.from('zk')])); w.plant();
const g = web3.Keypair.generate(); k.must(web3.SystemProgram.createAccount({ fromPubkey: w.stranger.publicKey, newAccountPubkey: g.publicKey, lamports: w.rent(8), space: 8, programId: q.GATE }), w.stranger, g); w.meet(g.publicKey);
const r = await w.close('--keep-programs'); check(r.code === 0 && !k.lam(q.K.config), 'SOL on the address of a ZkConfig that never was: the config still closes', tail(r));
w.dust(q.K.config);
// in this world the last step cannot run (no build to stage, no CLI); that it is reached is what counts
const b = await w.close(); check(!/STOPPED|stopped: /.test(b.out.split('sol-ops close')[0]) && /sol-ops close pof_gate|not deployed/.test(b.out), 'with SOL on the closed config\'s address and empty accounts on both programs, the run reaches sol-ops close', tail(b));
w.end(); done();
