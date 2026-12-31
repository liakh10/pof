/* The relayer: submits certify for handle and badge subjects, so the holder's wallet never signs anything public.
   1. quote: the fee, the certificate rent and the network fee, plus a few unique lamports that tag the payment;
   2. the holder pays that exact amount to the relayer from anywhere (a Ring withdrawal keeps the source private);
   3. certify: the relayer finds that payment, marks it used (create-if-absent), checks its rolling 24-hour spend cap and its
      balance floor, and sends ed25519 + certify in one transaction (the log head is anchored by anchor_log, keeper cron).
   Quotes are sealed into the quote id itself (HMAC), so nothing is stored until a payment is used. */
import crypto from 'node:crypto';
import { PofError, fromB58, hex, unhex } from './codec.js';
import { ATTESTATION_LEN, decodeAttestation, nullsetHash, revokeBytes, revokeBytesV2, sortHashes } from './contract.js';
import { verifySig } from './keys.js';
import { getJson, type Store } from './store.js';
import type { PofChain } from './chain.js';
import type { TransparencyLog } from './log.js';
import type { Credits } from './credits.js';
export const UNKNOWN_LOG_INDEX = 18446744073709551615n; // u64::MAX: the SDK reads it as "unknown"

export interface RelayConfig {
  address: string; verifierKey: Uint8Array; programId: Uint8Array;
  dailyCapLamports: bigint; balanceFloorLamports: bigint; quoteTtlSec: number; free: boolean; hmacKey: Uint8Array;
}

export class Relayer {
  constructor(private cfg: RelayConfig, private store: Store, private chain: PofChain, private log: TransparencyLog, public credits: Credits | null = null) {}

  private mac(body: string) { return crypto.createHmac('sha256', this.cfg.hmacKey).update(body).digest('hex').slice(0, 32); }

  async quote() {
    const q = await this.chain.quoteLamports();
    const tag = BigInt(1 + crypto.randomInt(99_999));
    const lamports = this.cfg.free ? 0n : q.fee + q.rent + q.network + tag;
    const slot = await this.chain.slot();
    const exp = Math.floor(Date.now() / 1000) + this.cfg.quoteTtlSec;
    // a reference per quote (A2-03): the payment carries it in a memo, so only the payment made for this quote pays it,
    // whatever other transfers the relayer receives, and nobody can claim a payment by asking quotes until one matches
    const reference = crypto.randomBytes(16).toString('hex');
    const body = `${lamports}.${slot}.${exp}.${reference}`;
    return { quote: `${body}.${this.mac(body)}`, lamports: String(lamports), payTo: this.cfg.address, reference, memo: `pof:${reference}`, expiresInSec: this.cfg.quoteTtlSec,
      parts: { fee: String(q.fee), rent: String(q.rent), network: String(q.network), tag: String(this.cfg.free ? 0n : tag) },
      note: this.cfg.free ? 'the relayer is free on this network' : 'one transaction: a SystemProgram transfer of exactly lamports to payTo and a Memo instruction with the text memo; then call certify with the quote. Relay credits (/api/relay/credits) are the private way to pay' };
  }

  private parseQuote(q: unknown) {
    if (typeof q !== 'string') throw new PofError('BAD_QUOTE', 'certify needs the quote from /api/relay/quote');
    const [l, s, e, ref, m] = q.split('.');
    if (!m || !/^[0-9a-f]{32}$/.test(ref || '') || this.mac(`${l}.${s}.${e}.${ref}`) !== m) throw new PofError('BAD_QUOTE', 'that quote was not issued by this relayer');
    return { lamports: BigInt(l), slot: BigInt(s), reference: ref, expired: Number(e) < Date.now() / 1000 };
  }

  /** Takes `lamports` out of the rolling 24-hour cap before anything is sent, and answers with the entry's key. One file per
   *  entry, `relay/spend/<unixSec>-<lamports>-<random>`: the entry is written first and counted with the others, so two
   *  certifies in the same moment cannot both fit into the last of the cap. */
  private async reserve(lamports: bigint, refusal: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000), key = `relay/spend/${String(now).padStart(12, '0')}-${lamports}-${crypto.randomBytes(6).toString('hex')}`;
    await this.store.create(key, new Uint8Array([49]));
    let used = (await this.spend()).reduce((s, [, l]) => s + BigInt(l), 0n);
    for (const k of await this.store.list('relay/spend/')) { const [t, l] = k.slice('relay/spend/'.length).split('-'); if (Number(t) > now - 86_400) used += BigInt(l); else await this.store.del(k).catch(() => {}); }
    if (used > this.cfg.dailyCapLamports) { await this.store.del(key).catch(() => {}); throw new PofError('RELAY_CAP', refusal, 429); }
    return key;
  }
  /** the transaction landed: the entry takes its real cost */
  private async settle(key: string, lamports: bigint) {
    await this.store.create(key.replace(/-\d+-/, `-${lamports}-`), new Uint8Array([49]));
    if (key !== key.replace(/-\d+-/, `-${lamports}-`)) await this.store.del(key);
  }
  /** the entries written before there was a file for each: relay/spend.json, [[unixSec, lamports], ...], read until they run out */
  private async spend(): Promise<[number, string][]> { const now = Date.now() / 1000; return ((await getJson<[number, string][]>(this.store, 'relay/spend.json')) || []).filter(([t]) => t > now - 86_400); }

  async certify(input: { attestation: unknown; signature: unknown; logIndex: unknown; quote?: unknown; hashes: unknown; credit?: unknown; payment?: unknown }) {
    const att = unhex(input.attestation, ATTESTATION_LEN, 'attestation');
    const sig = unhex(input.signature, 64, 'signature');
    const a = decodeAttestation(att);
    if (Buffer.compare(Buffer.from(a.programId), Buffer.from(this.cfg.programId))) throw new PofError('WRONG_PROGRAM', 'that attestation is for another deployment');
    if (a.subjectKind === 0) throw new PofError('RELAY_NOT_FOR_WALLETS', 'a wallet certificate is submitted by the wallet itself; the relayer serves handles and badges');
    if (hex(a.payer) !== hex(fromB58(this.cfg.address, 32, 'relayer'))) throw new PofError('BAD_PAYER', 'the attestation does not name the relayer as payer');
    if (!verifySig(sig, att, this.cfg.verifierKey)) throw new PofError('BAD_SIGNATURE', 'the Verifier did not sign that attestation');
    const slot = await this.chain.slot();
    if (slot >= a.expirySlot) throw new PofError('ATTESTATION_EXPIRED', 'the attestation expired before it was submitted');
    if (!Array.isArray(input.hashes) || input.hashes.length !== a.noteCount) throw new PofError('BAD_HASHES', `send the ${a.noteCount} salted nullifier hashes that came with the attestation`);
    const hashes = input.hashes.map((h, i) => unhex(h, 32, `hashes[${i}]`));
    if (hex(nullsetHash(sortHashes(hashes))) !== hex(a.nullsetHash)) throw new PofError('BAD_HASHES', 'those hashes do not match the attestation');
    // the log index is not known before the certificate lands (A2-06): certify carries u64::MAX ("look it up by the bytes")
    const logIndex = UNKNOWN_LOG_INDEX;

    /* every refusal that does not depend on the payment comes first, so a refused request never uses up a payment (POF-08) */
    const q = await this.chain.quoteLamports();
    const cost = q.fee + q.rent + q.network;
    if ((await this.chain.relayerBalance()) < cost + this.cfg.balanceFloorLamports) throw new PofError('RELAY_LOW', 'the relayer is low on SOL; your payment stays valid, try later', 503);

    const held = await this.reserve(cost, 'the relayer reached its spend cap for the last 24 hours; your payment stays valid, try later or certify from your own wallet');
    let sent = false; // until something is sent, any refusal gives the reserved part of the cap back
    try {
    const attId = crypto.createHash('sha256').update(att).digest('hex'); // the whole 240 bytes: nonce and nullset included
    let paid: string | null = null, creditMark: string | null = null;
    if (!this.cfg.free && input.credit !== undefined) {
      if (!this.credits) throw new PofError('CREDITS_OFF', 'relay credits are not configured here; use a quote', 503);
      creditMark = await this.credits.spend(input.credit, attId);
    } else if (!this.cfg.free) {
      const quote = this.parseQuote(input.quote);
      /* a quote is answered for as long as it was PAID in time: a holder who paid and came back later names the payment
         (its signature), and nothing is paid again. An expired quote with no such payment is refused. */
      const named = typeof input.payment === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(input.payment) ? input.payment : undefined;
      if (quote.expired && !named) throw new PofError('QUOTE_EXPIRED', 'the quote expired: ask for a new one');
      const inc = await this.chain.incoming(quote.slot - 150n, quote.reference, named);
      const inTime = quote.slot + BigInt(this.cfg.quoteTtlSec * 6); // slots are at least 0.17 s
      let used: { used: true; done: boolean; certify?: string } | null = null;
      const mark = new Uint8Array(Buffer.from('for:' + attId)); // bound to this exact attestation (POF-30)
      for (const t of inc) {
        if (t.lamports !== quote.lamports || t.reference !== quote.reference || (quote.expired && t.slot > inTime)) continue;
        if (await this.store.create(`relay/paid/${t.signature}`, mark)) { paid = t.signature; break; }
        // a payment already bound to this same attestation (an earlier try whose outcome was uncertain) may be used again
        const was = await this.store.get(`relay/paid/${t.signature}`);
        if (was && Buffer.from(was).equals(Buffer.from(mark))) { paid = t.signature; break; }
        const done = was ? /^done:(.*)$/.exec(Buffer.from(was).toString()) : null;
        used = { used: true, done: !!done, ...(done && done[1] !== 'landed' ? { certify: done[1] } : {}) };
      }
      if (!paid && used) throw new PofError('NOT_PAID', used.done ? 'that payment already bought a certificate' : 'that payment is held by another attestation whose outcome is not known yet: send that request again', 402, used);
      if (!paid && quote.expired) throw new PofError('QUOTE_EXPIRED', 'the quote expired before it was paid: ask for a new one');
      if (!paid) throw new PofError('NOT_PAID', `no unused payment of exactly ${quote.lamports} lamports to ${this.cfg.address} with the memo pof:${quote.reference} yet; it can take a few seconds to land`, 402);
    }
    /* the payment comes back only when the certify surely did not land (refused before a block, or landed and failed) and
       the certificate does not hold this attestation; an uncertain send keeps the payment bound to this attestation, so the
       same request can be retried with it (POF-28) */
    // the certificate if it holds this attestation, null if it does not, undefined if the chain could not be read
    const landed = async () => { try { const c = await this.chain.certificate(a.subjectHash, a.asset); return c && c.hashes.length === hashes.length && hashes.every(h => c.hashes.includes(hex(h))) ? c : null; } catch { return undefined; } };
    let r: { signature: string; lamports: bigint | null; certificate?: string };
    sent = true;
    try { r = await this.chain.certify({ attestation: att, signature: sig, verifierKey: this.cfg.verifierKey, logIndex, hashes: sortHashes(hashes) }); }
    catch (e: any) {
      const c = await landed();
      if (c) r = { signature: e?.details?.signature || 'landed', lamports: null, certificate: c.address };
      else if (e?.code === 'CHAIN_REJECTED' && c === null) {
        sent = false;
        if (paid) await this.store.del(`relay/paid/${paid}`).catch(() => {});
        if (creditMark) await this.store.del(creditMark).catch(() => {}); // the credit comes back
        throw e;
      } else {
        /* sent, or refused as a repeat of one that landed, and the chain cannot say which: the payment stays bound to this
           attestation, and the answer says so, or the holder would certify anew and pay a second time */
        const signature = e?.details?.signature;
        throw new PofError('CHAIN_UNCERTAIN', `certify ${signature ? `was sent as ${signature}` : 'may have been sent'}, but it is not known yet whether it landed. Do not pay again: ${this.cfg.free ? '' : 'your payment or credit stays with this attestation, so '}send the same request again, or look at the certificate`, 504,
          { ...(signature ? { signature } : {}), subjectHash: hex(a.subjectHash), asset: a.asset, retrySame: true });
      }
    }
    /* used: never again. The certificate has landed, so a store that fails here does not turn the answer into an error (the
       holder would pay for another); the mark then still binds the payment or the credit to this one attestation */
    if (paid) await this.store.put(`relay/paid/${paid}`, new Uint8Array(Buffer.from('done:' + r.signature))).catch(() => {});
    if (creditMark) await this.store.put(creditMark, new Uint8Array(Buffer.from('done:' + r.signature))).catch(() => {});
    if (r.lamports !== null) await this.settle(held, BigInt(r.lamports)).catch(() => {}); // the reserved cost stays counted when the real one is not known
    const published = await this.log.publish(attId).catch(() => null);
    // it landed: a read that fails from here on is not the holder's error, the address is then null and the signature stands
    const certificate = r.certificate ?? (await this.chain.certificate(a.subjectHash, a.asset).catch(() => null))?.address ?? null;
    return { signature: r.signature, payment: paid, credit: creditMark ? 'spent' : null, logIndex: published, certificate };
    } catch (e) { if (!sent) await this.store.del(held).catch(() => {}); throw e; }
  }


  /** a relayed revoke_by_holder for X and badge certificates: the controller signs the CONTRACT revoke bytes, the relayer
   *  pays the network fee, so no wallet of the holder appears. The signature is checked here before anything is sent, and a
   *  v2 signature carries the last slot it may be used at (RV-01). */
  async revoke(input: { subjectHash: unknown; asset: unknown; signature: unknown; validUntil?: unknown }) {
    const sh = unhex(input.subjectHash, 32, 'subjectHash');
    const asset = Number(input.asset);
    const sig = typeof input.signature === 'string' && /^[0-9a-f]{128}$/.test(input.signature) ? unhex(input.signature, 64) : fromB58(input.signature, 64, 'signature');
    if (!this.chain.revokeSigned) throw new PofError('PROGRAM_NOT_READY', 'the program does not take a signed revoke yet; revoke from the controller key directly', 503);
    const cert = await this.chain.certificate(sh, asset);
    if (!cert) throw new PofError('NOT_FOUND', 'no certificate for that subject and asset', 404);
    if (cert.status !== 0) throw new PofError('NOT_LIVE', 'that certificate is not live');
    if (!cert.controller || !cert.nullsetHash || cert.issuedSlot === undefined) throw new PofError('CHAIN_OFF', 'the certificate could not be read in full', 503);
    const v2 = (this.chain.revokeVersion ?? 1) >= 2;
    let validUntil: bigint | undefined;
    if (v2) {
      if (input.validUntil == null || !/^\d{1,20}$/.test(String(input.validUntil))) throw new PofError('BAD_VALID_UNTIL', 'validUntil (the last slot this signature may be used at) is part of the signed revoke');
      validUntil = BigInt(String(input.validUntil));
      if ((await this.chain.slot()) > validUntil) throw new PofError('REVOKE_EXPIRED', 'that signed revoke expired: sign a new one');
    }
    const msg = v2 ? revokeBytesV2(this.cfg.programId, fromB58(cert.address), sh, asset, unhex(cert.nullsetHash, 32), cert.issuedSlot, validUntil!)
                   : revokeBytes(this.cfg.programId, fromB58(cert.address), sh, asset, unhex(cert.nullsetHash, 32), cert.issuedSlot);
    if (!verifySig(sig, msg, fromB58(cert.controller))) throw new PofError('BAD_REVOKE_SIGNATURE', 'that is not the controller\'s signature over this certificate\'s revoke bytes');
    const held = await this.reserve(10_000n, 'the relayer reached its spend cap for the last 24 hours; try later');
    const r = await this.chain.revokeSigned({ subjectHash: sh, asset, signature: sig, ...(v2 ? { validUntil } : {}) }).catch(async (e: any) => { if (e?.code === 'CHAIN_REJECTED') await this.store.del(held).catch(() => {}); throw e; });
    if (r.lamports !== null) await this.settle(held, BigInt(r.lamports)).catch(() => {});
    return { signature: r.signature, note: 'report "revoked" only after reading the certificate on chain' };
  }
}
