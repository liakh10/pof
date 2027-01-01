/* From instructions to a landed transaction, the part every page trusts. The exact bytes are tried on the chain before
   the wallet opens; what the wallet hands back is compared with them; the signature is written down in this browser
   before the bytes leave; and the end is one of five different things, never mixed up:
     declined  the wallet said no, nothing was sent
     unsent    stopped before sending, nothing left this page
     unseen    sent, and the chain does not show it yet: it may still land
     failed    landed and refused by the program, only the network fee was spent
     expired   its time ran out on the chain without it: it can never land
   An error carries that word in .state, and .signature when there is one. Everything outside is handed in by wallet.js
   (web3, rpc, me, signAll, storage key, notice), so the tests run it on a made-up chain. */
const BUDGET = 'ComputeBudget111111111111111111111111111111';
const GUARDS = new Set([BUDGET, 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95']); // Lighthouse: a wallet's own assertions, they can only make a transaction fail
const PRIORITY_CAP = 5_000_000; // lamports: more than this for speed is not what the page tried
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) { let x = 0n; for (const b of bytes) x = (x << 8n) + BigInt(b); let s = ''; while (x > 0n) { s = B58[Number(x % 58n)] + s; x /= 58n; } for (const b of bytes) { if (b) break; s = '1' + s; } return s; }
export const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (text, state, more = {}) => Object.assign(Error(text), { state, ...more });
const solText = l => { const n = Math.abs(l) / 1e9; return (n !== 0 && n < 0.01 ? n.toFixed(6) : n.toFixed(4)).replace(/0+$/, '').replace(/\.$/, ''); };
const programOf = ix => String(ix.programId);
const one = ix => JSON.stringify([programOf(ix), ix.keys.map(k => String(k.pubkey)), Array.from(ix.data)]);
const view = d => new DataView(d.buffer, d.byteOffset, d.byteLength);

/* every instruction that was tried is still there, in order and unchanged; only a fee setting or a guard may be added */
export function sameCall(given, back) {
  const want = given.filter(ix => programOf(ix) !== BUDGET).map(one);
  let at = 0;
  for (const ix of back) {
    if (at < want.length && one(ix) === want[at]) { at++; continue; }
    if (!GUARDS.has(programOf(ix))) return false;
  }
  return at === want.length;
}
export function priorityLamports(ixs) {
  let units = 200_000 * ixs.filter(ix => programOf(ix) !== BUDGET).length, price = 0;
  for (const ix of ixs) if (programOf(ix) === BUDGET) { if (ix.data[0] === 2) units = view(ix.data).getUint32(1, true); if (ix.data[0] === 3) price = Number(view(ix.data).getBigUint64(1, true)); }
  return Math.ceil(Math.min(units, 1_400_000) * price / 1e6);
}
/* the chain's three ways to say that the payer cannot pay; a wallet that never held SOL is "AccountNotFound" there */
const tooLittle = v => v.err === 'AccountNotFound' || v.err === 'InsufficientFundsForFee' || !!(v.err && v.err.InsufficientFundsForRent && v.err.InsufficientFundsForRent.account_index === 0) || (!!v.err && /insufficient lamports/i.test((v.logs || []).join(' ')));
const refusedByUser = e => !!e && (e.code === 4001 || /user rejected|rejected the request|request rejected|user denied|declined|cancel|closed the modal/i.test(String(e.message || e)));

export function makeSender({ web3, rpc, me, signAll, key, notice = () => {}, pause = 1500 }) {
  const { VersionedTransaction, TransactionMessage } = web3;
  /* ---- the transactions sent from this browser whose end is not known yet */
  let memory = [], blind = false; // blind: the storage did not take the last list (full, or closed), so this window's own copy counts too
  const over = new Set(); // settled in this window, whatever a full storage still says
  const sane = v => (Array.isArray(v) ? v : []).filter(r => r && typeof r.signature === 'string' && !over.has(r.signature));
  const read = () => { let v = null; try { v = sane(JSON.parse(localStorage.getItem(key) || '[]')); } catch {} return v && !blind ? v : [...(v || []), ...sane(memory).filter(m => !(v || []).some(r => r.signature === m.signature))]; };
  const write = list => { memory = list; try { localStorage.setItem(key, JSON.stringify(list)); blind = false; } catch { blind = true; } };
  const forget = signature => { over.add(signature); write(read()); };
  const remember = rec => write([...read().filter(r => r.signature !== rec.signature), rec].slice(-20));

  const compile = (payer, blockhash, ixs, tables, legacy) => { const m = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }); return new VersionedTransaction(legacy ? m.compileToLegacyMessage() : m.compileToV0Message(tables)); };
  const parts = (tx, tables) => TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: tables }).instructions;

  /* the exact bytes on the chain as it is now, and what they do to the payer's SOL (null when that could not be read) */
  async function trial(bytes, payer, what = 'the trial run', sigVerify = false) {
    const before = await rpc('getBalance', [String(payer), { commitment: 'confirmed' }]).then(r => (r && Number.isFinite(r.value) ? r.value : null)).catch(() => null);
    let v = null;
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(pause / 2);
      const r = await rpc('simulateTransaction', [toB64(bytes), { encoding: 'base64', commitment: 'confirmed', sigVerify, replaceRecentBlockhash: false, accounts: { encoding: 'base64', addresses: [String(payer)] } }]).catch(e => { if (e && e.data && e.data.err) return { value: e.data }; return null; });
      v = r && r.value;
      if (v && v.err !== 'BlockhashNotFound') break; // a node a moment behind does not know the blockhash yet
    }
    if (!v || v.err === undefined || v.err === 'BlockhashNotFound') throw fail('The chain did not answer the trial run. Nothing was signed or sent', 'unsent', { human: true });
    if (tooLittle(v)) throw fail(`${before === 0 ? 'This wallet has no SOL' : before === null ? 'This wallet has too little SOL' : `This wallet holds ${solText(before)} SOL, too little`} for this and its network fee. Nothing was signed or sent: add SOL to it and press again`, 'unsent', { human: true, logs: v.logs, err: v.err });
    if (v.err) throw fail(`simulation failed: ${what}: ${JSON.stringify(v.err)}`, 'unsent', { logs: v.logs, err: v.err });
    const after = v.accounts && v.accounts[0] ? v.accounts[0].lamports : null;
    return { units: v.unitsConsumed, logs: v.logs, change: before === null || after === null ? null : after - before };
  }
  const line = change => change === null || change === undefined ? '' : change < 0 ? `Tried on the chain just now: ${solText(change)} SOL leaves this wallet, fees included` : `Tried on the chain just now: ${solText(change)} SOL comes to this wallet, fees taken off`;
  const enough = (t, least) => {
    if (least === undefined || least === null) return;
    if (t.change === null) throw fail('The trial run did not show what this does to your SOL. Nothing was signed or sent', 'unsent', { human: true });
    if (t.change < Number(least) && Number(least) < 0 && t.change < 0) throw fail(`The trial run takes ${solText(t.change)} SOL, more than the ${solText(Number(least))} SOL this page allows. Nothing was signed or sent: look at the new figures and press again`, 'unsent', { human: true });
    if (t.change < Number(least)) throw fail(`The trial run gives less than this page showed (${t.change < 0 ? '-' : ''}${solText(t.change)} SOL, after fees it should be at least ${Number(least) < 0 ? '-' : ''}${solText(Number(least))}). Nothing was signed or sent: look at the new figures and press again`, 'unsent', { human: true });
  };

  /* ---- where a sent transaction ended. "Expired" needs the finalized height, read first, past the last valid block and a "not there"
     from a node that is at least that far itself: a status that could not be read, or a node that is behind, is not a missing transaction */
  const tip = () => rpc('getLatestBlockhash', [{ commitment: 'finalized' }]).then(r => (r.value.lastValidBlockHeight > 0 && r.context.slot >= 0 ? { height: r.value.lastValidBlockHeight - 150, slot: r.context.slot } : null)).catch(() => null); // a blockhash lives 150 blocks
  async function look(rec, ended = true) {
    const t = ended ? await tip() : null;
    // a guard's own blockhash has no known height: no blockhash of today lives longer than this
    if (t && !rec.last) { rec.last = t.height + 300; write(read().map(r => r.signature === rec.signature ? { ...r, last: rec.last } : r)); }
    const r = await rpc('getSignatureStatuses', [[rec.signature], { searchTransactionHistory: true }]).catch(() => null);
    if (!r || !Array.isArray(r.value)) return { state: 'unread' };
    const s = r.value[0];
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return s.err ? { state: 'failed', err: s.err } : { state: 'landed', status: s };
    if (s) return { state: 'unseen', known: true }; // one node's first sight of it, good or bad, may still turn
    return { state: t && t.height > rec.last && r.context && r.context.slot >= t.slot ? 'expired' : 'unseen' };
  }
  const failedText = err => 'the transaction failed on chain: ' + JSON.stringify(err) + ' · only the network fee was spent';
  async function settle(rec, raw, turns = 100) {
    for (let i = 0; i < turns; i++) {
      const r = await look(rec, i % 4 === 3);
      if (r.state === 'landed') { forget(rec.signature); return r.status; }
      if (r.state === 'failed') { forget(rec.signature); throw fail(failedText(r.err), 'failed', { err: r.err, signature: rec.signature }); }
      if (r.state === 'expired') { forget(rec.signature); throw fail('the transaction expired before it was confirmed', 'expired', { expired: true, signature: rec.signature }); }
      if (raw && i % 2 === 1) rpc('sendTransaction', [raw, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }]).catch(() => {}); // the same signature cannot land twice
      await sleep(pause);
    }
    throw fail('Sent, but the transaction was not confirmed in time · it may still land, so look at it before you sign again', 'unseen', { human: true, signature: rec.signature });
  }
  /* before anything new is signed: what became of the last one? Nothing is offered twice without looking */
  async function earlier(payer) {
    for (const rec of read().filter(r => r.payer === String(payer))) {
      const r = await look(rec);
      if (r.state === 'landed') { forget(rec.signature); throw fail(`Your earlier transaction ${rec.signature.slice(0, 8)}… has landed after all. Nothing new was signed: reload the page to see it, or press again if you want another`, 'unsent', { human: true, signature: rec.signature, landed: true }); }
      if (r.state === 'failed' || r.state === 'expired') { forget(rec.signature); continue; }
      throw fail(r.state === 'unread' ? 'Your earlier transaction could not be looked up just now. Nothing new was signed: try again in a moment' : `Your earlier transaction ${rec.signature.slice(0, 8)}… is still on its way. Nothing new was signed: wait a minute, then press again`, 'unsent', { human: true, signature: rec.signature });
    }
  }
  /* after a reload: says how each one ended */
  async function resume() {
    for (const rec of read()) {
      const name = `Your earlier transaction ${rec.signature.slice(0, 8)}…`;
      try { await settle(rec, null, 60); notice(`${name} has landed`); }
      catch (e) { notice(e.state === 'failed' ? `${name} failed on the chain: only the network fee was spent` : e.state === 'expired' ? `${name} never landed and never can: nothing was spent` : `${name} is not seen on the chain yet: look at it before you sign again`); }
    }
  }

  /* the wallet was open for a while: another window may have sent from it meanwhile */
  const alone = payer => { if (read().some(r => r.payer === String(payer))) throw fail('Another window sent a transaction from this wallet meanwhile. Nothing was sent from this one: wait a minute, then press again', 'unsent', { human: true }); };
  /* the wallet signs; what comes back must be what was tried */
  async function signed(txs, tables) {
    const given = txs.map(t => t.serialize());
    let back;
    try { back = await signAll(given.map(b => VersionedTransaction.deserialize(b))); }
    catch (e) { if (e && e.state) throw e; if (refusedByUser(e)) throw Object.assign(fail('Declined in the wallet · nothing was sent', 'declined'), { code: 4001 }); throw fail('The wallet did not sign: ' + String((e && e.message) || e).slice(0, 160) + ' · nothing was sent', 'unsent', { human: true }); }
    if (!back || back.length !== given.length) throw fail('The wallet did not sign everything. Nothing was sent', 'unsent', { human: true });
    alone(txs[0].message.staticAccountKeys[0]);
    return back.map((b, i) => {
      const tx = VersionedTransaction.deserialize(b), was = VersionedTransaction.deserialize(given[i]);
      let ok = false;
      try { const now = parts(tx, tables); ok = String(tx.message.staticAccountKeys[0]) === String(was.message.staticAccountKeys[0]) && sameCall(parts(was, tables), now) && priorityLamports(now) <= Math.max(PRIORITY_CAP, priorityLamports(parts(was, tables))); } catch {}
      if (!ok) throw fail('The wallet returned a different transaction from the one tried here. Nothing was sent', 'unsent', { human: true });
      const a = tx.message.serialize(), c = was.message.serialize();
      return { tx, changed: a.length !== c.length || a.some((x, j) => x !== c[j]), sameHash: tx.message.recentBlockhash === was.message.recentBlockhash };
    });
  }
  /* written down first, then sent. Only the node's own refusal (-32002) of a transaction the chain does not know is "not sent" */
  async function release(tx, payer, last, label) {
    const raw = toB64(tx.serialize()), signature = base58(tx.signatures[0]);
    const rec = { signature, payer: String(payer), last: last || 0, label: label || '', at: Date.now() };
    remember(rec);
    try { await rpc('sendTransaction', [raw, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]); }
    catch (e) {
      if (e && e.code === -32002 && !/already been processed|blockhash ?not ?found/i.test(e.message)) { // an unknown blockhash is settled by waiting for its height, never by signing again at once
        let missing = 0;
        for (let i = 0; i < 3; i++) { if (i) await sleep(pause); const r = await look(rec, false); if (r.state === 'landed' || r.state === 'failed') { missing = 0; break; } if (r.state === 'unseen' && !r.known) missing++; }
        if (missing === 3) { forget(signature); throw Object.assign(fail('the signed transaction was refused: ' + JSON.stringify((e.data && e.data.err) || e.message) + ' · nothing was sent', 'unsent'), { logs: e.data && e.data.logs, err: e.data && e.data.err }); }
      }
    }
    return { signature, wait: () => settle(rec, raw) };
  }

  /* opts: legacy, tables, extra (keypairs the page holds; they sign after the wallet), units (fallback limit), price,
     budget(ixs, units, price), least (lamports the payer's balance must change by at the least, negative when paying),
     review(trial) -> true to go on, label */
  async function run(ixs, { legacy = false, tables = [], extra = [], units = 0, price, budget, least, review, label } = {}) {
    const payer = me();
    await earlier(payer);
    const fresh = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]).then(r => r.value);
    // measured at the full limit with no priority price, so a small balance is not refused for a fee it will never pay
    const first = await trial(compile(payer, fresh.blockhash, budget(ixs, 1_400_000, 0), tables, legacy).serialize(), payer);
    const limit = first.units > 0 ? Math.min(1_400_000, Math.ceil(first.units * 1.2)) : (units || 400_000);
    const tx = compile(payer, fresh.blockhash, budget(ixs, limit, price), tables, legacy);
    const t = await trial(tx.serialize(), payer);
    enough(t, least);
    if (line(t.change)) notice(line(t.change) + ' · sign in your wallet');
    if (review && !(await review(t))) throw Object.assign(fail('Cancelled · nothing was signed', 'declined'), { silent: true });
    if (String(me()) !== String(payer)) throw fail('The wallet changed to another account. Nothing was signed or sent', 'unsent', { human: true });
    const [s] = await signed([tx], tables);
    if (extra.length) s.tx.sign(extra);
    if (s.changed) enough(await trial(s.tx.serialize(), payer, 'after the wallet changed it', true), least);
    alone(payer);
    return release(s.tx, payer, s.sameHash ? fresh.lastValidBlockHeight : 0, label);
  }
  /* two transactions that must land in order, one approval. The first is tried before the wallet opens; the second can
     only be tried once the first has landed, and is, before it is sent. Its contents never change: if its time ran out
     (proven, see look) it is built again and signed once more */
  async function pair(first, second, { units, price, budget, onStep = () => {}, resign = '' } = {}) {
    const payer = me();
    await earlier(payer);
    const fresh = () => rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]).then(r => r.value);
    let bh = await fresh();
    const a = compile(payer, bh.blockhash, budget(first, units[0], price), [], true), b = compile(payer, bh.blockhash, budget(second, units[1], price), [], true);
    const t = await trial(a.serialize(), payer, 'the first transaction');
    if (line(t.change)) notice(line(t.change) + ' in the first of two transactions · sign in your wallet');
    if (String(me()) !== String(payer)) throw fail('The wallet changed to another account. Nothing was signed or sent', 'unsent', { human: true });
    onStep('sign');
    let [sa, sb] = await signed([a, b], []);
    if (sa.changed) await trial(sa.tx.serialize(), payer, 'the first transaction after the wallet changed it', true);
    onStep('first');
    const one = await release(sa.tx, payer, sa.sameHash ? bh.lastValidBlockHeight : 0, 'first');
    await one.wait();
    onStep('second');
    for (let round = 0; round < 3; round++) {
      let stale = false;
      try { await trial(sb.tx.serialize(), payer, 'the second transaction', true); }
      catch (e) { if (e.err || !(await rpc('getBlockHeight', [{ commitment: 'finalized' }]).then(h => h > bh.lastValidBlockHeight).catch(() => false))) throw e; stale = true; } // never sent, and too old to send
      if (!stale) {
        const two = await release(sb.tx, payer, sb.sameHash ? bh.lastValidBlockHeight : 0, 'second');
        try { await two.wait(); return { first: one.signature, signature: two.signature }; } catch (e) { if (e.state !== 'expired') throw e; }
      }
      if (resign) notice(resign);
      bh = await fresh();
      [sb] = await signed([compile(payer, bh.blockhash, budget(second, units[1], price), [], true)], []);
    }
    throw fail('The network kept dropping the second transaction. Your request is kept: finish it from its page', 'unsent', { human: true });
  }
  return { run, pair, trial, signed, release, settle, earlier, resume, compile, line, pending: read };
}
