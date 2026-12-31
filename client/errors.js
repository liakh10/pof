/* Every refusal a holder can meet on the way to a certificate, as one sentence that says what to do. Codes come from the
   Verifier (verifier/src), the Rings proxies (client/server/spr-proxy.js), the client itself and the chain's simulation.
   explain(error) → { code, title, action, retry, silent, waitSlots? }. The site shows title + action; it never shows a raw
   stack. No fixed times: waits are in slots, and in rounded seconds at the slot speed measured now. */
import { slotSeconds } from './chain.js';
const T = {
  // the wallet
  DECLINED: ['You declined in the wallet.', 'Nothing was sent. Start again when you are ready.', true],
  NO_WALLET: ['No Solana wallet in this browser.', 'Install Phantom, Solflare or Backpack, then reload the page.', false],
  DERIVE_REFUSED: ['This wallet cannot make a Rings identity here.', 'Use the POF vault instead: it needs only a plain signature.', false],
  LOW_SOL: ['Not enough SOL in the wallet for this.', 'It needs the amount plus the network fee and, the first time, 0.0006 SOL of rent for the vault record.', false],
  SIMULATION: ['The network refused this transaction before you signed it.', 'Nothing was sent. Try again; if it repeats, the details are in the console.', true],
  UNSEEN: ['It was sent, but it is not seen on the chain yet.', 'It may still land. Look at your wallet and sync the vault before you sign anything again.', false],
  EXPIRED_TX: ['The network was slow and the transaction expired.', 'Sign it once more.', true],
  // the hasher and the Rings services
  HASHER: ['The Rings hasher did not load.', 'Check the connection and try again (it is 420 KB, loaded once).', true],
  RATE_LIMITED: ['Too many requests from this connection.', 'Wait a little and try again.', true],
  RINGS_UNAVAILABLE: ['Helius Privacy Rings did not answer.', 'Try again in a moment. Your funds are not affected.', true],
  INDEXER_UNAVAILABLE: ['The Rings indexer did not answer.', 'Try again in a moment. Your funds are not affected.', true],
  NO_KEY: ['This deployment cannot reach Privacy Rings yet.', 'Try again later.', false],
  RPC_UNAVAILABLE: ['The Solana network did not answer.', 'Try again in a moment.', true],
  // the vault and its notes
  NO_VAULT: ['Make your POF vault first.', 'One signature in your wallet makes it; nothing is sent on chain.', false],
  NO_RING: ['The vault is not registered yet.', 'Register it once (a small transaction, 0.0006 SOL of rent you can see on chain).', false],
  BELOW_TIER: ['The vault does not hold enough for that tier.', 'Shield more into the vault, or pick a lower tier.', false],
  NOTE_TOO_NEW: ['Your newest note is too fresh to certify.', 'Wait until it is older, so the certificate cannot be paired with the shield that just happened.', true],
  NOTE_SPENT: ['A note you picked was already spent.', 'Sync the vault again and certify with what is left.', true],
  NOTE_IN_USE: ['A note you picked already backs a live certificate.', 'Revoke that certificate first, or shield a new note for this one.', false],
  NOT_IN_TREE: ['A note does not match the Rings tree.', 'Sync the vault again; if it repeats, the note may have been made by another app.', true],
  NULLIFIER_KEY_MISMATCH: ['The vault keys do not match the vault record.', 'Make the vault again with the same wallet and try once more.', false],
  NULLIFIER_UNPROVEN: ['Rings could not prove the notes unspent just now.', 'Try again in a moment.', true],
  STALE_ROOT: ['The Rings tree moved while we checked.', 'Try again.', true],
  ROOT_TOO_OLD: ['The Rings tree read is too old.', 'Try again.', true],
  MIXED_TREES: ['The notes come from different Rings trees.', 'Certify with notes from one tree.', false],
  DUPLICATE_NOTES: ['A note was sent twice.', 'Sync again and retry.', true],
  // subjects
  SUBJECT_PROOF_STALE: ['The subject signature is too old.', 'Sign again; it takes a fresh slot.', true],
  BAD_SUBJECT_PROOF: ['The subject signature did not check out.', 'Sign again with the wallet you are certifying.', true],
  BAD_CONTROLLER: ['The certificate key is missing or wrong.', 'Start again from the subject step.', true],
  BAD_CONTROLLER_PROOF: ['The certificate key did not sign.', 'Start again from the subject step on the device that made the vault.', true],
  LINK_EXPIRED: ['The X link expired.', 'Post a fresh code from the handle and link again.', true],
  BAD_HANDLE: ['That is not an X handle.', 'A handle is 1 to 15 letters, digits or underscores.', false],
  X_UNAVAILABLE: ['X did not answer the handle check.', 'Try again in a moment.', true],
  NO_CODE: ['The code was not found in the post.', 'Post the exact code from the handle, then check again.', true],
  // the vault key (audit POF-11) and privacy (POF-12)
  VAULT_CHANGED: ['This wallet opened a different vault than before.', 'Use the wallet and device you made the vault with, or import your backup file.', false],
  VAULT_BACKUP_NEEDED: ['Back up your vault key first.', 'Your wallet does not sign the same way twice, so the vault key lives only on this device: download the backup with a passphrase.', false],
  PASSPHRASE_NEEDED: ['Choose a passphrase for the backup.', 'At least 10 characters; you need it to restore the vault on another device.', false],
  BAD_PASSPHRASE: ['That passphrase does not open the backup.', 'Try again with the passphrase you chose.', true],
  RELAY_NEEDED: ['The relayer is off right now.', 'Paying from your wallet would link it to this subject in public. Wait for the relayer, or confirm that you accept the link.', true],
  PAYER_LINKS_WALLET: ['Paying from your wallet links it to this subject in public.', 'Use the relayer, or confirm that you accept the link.', false],
  VAULT_LOCKED: ['Your vault key is locked on this device.', 'Enter its passphrase to open it.', true],
  CREDITS_NEEDED: ['No relay credit left.', 'Buy credits ahead of time (a private transfer from the vault), so nothing is paid next to the certificate; or pay now and accept that the payment sits next to it in time.', false],
  BAD_BUNDLE: ['Credits come in fixed bundles.', 'Pick one of the bundle sizes offered.', false],
  CREDIT_KEY_MISMATCH: ['The relayer offered a credit key this site does not trust.', 'Nothing was paid. Do not buy credits until the site is updated; tell the POF team.', false],
  NO_CREDIT_PIN: ['Relay credits are not available on this network yet.', 'Use a wallet subject, or try again after the next release.', false],
  BAD_CREDIT_PIN: ['This build carries a wrong credit key.', 'Do not buy credits; tell the POF team.', false],
  VAULT_NEEDS_SOL: ['The vault has too little SOL to pay the relayer now.', 'Use a relay credit, or top up the vault (a public transfer from your wallet).', false],
  BAD_QUOTE: ['The relayer quote could not be used.', 'Ask for a new quote.', true],
  BAD_CREDIT: ['That relay credit does not check out.', 'Buy a new bundle; the old one may be from another relayer key.', false],
  OLD_CREDIT_KEY: ['That credit was signed by an older relayer key.', 'Buy a new bundle.', false],
  NOT_RECEIVED: ['The relayer has not seen your credit payment yet.', 'Wait a few seconds; the client claims again by itself.', true],
  WRONG_AMOUNT: ['The credit payment had the wrong amount.', 'Pay exactly the bundle price shown.', false],
  ALREADY_CLAIMED: ['That payment was already turned into credits.', 'Your credits are in this vault already.', false],
  PROGRAM_NOT_READY: ['Relayed revocation is not live yet.', 'Revoke from the wallet that controls the certificate.', false],
  CREDIT_USED: ['That relay credit was already used.', 'Use another credit, or buy a new bundle.', false],
  // the relayer
  RELAY_OFF: ['The relayer is off right now.', 'Submit the certificate from your own wallet.', false],
  RELAY_CAP: ['The relayer reached its spending cap for now.', 'Submit from your own wallet, or try later.', true],
  RELAY_LOW: ['The relayer is low on SOL.', 'Submit from your own wallet, or try later.', true],
  RELAY_NOT_FOR_WALLETS: ['A wallet certificate is submitted by the wallet itself.', 'Turn off the relayer for a wallet subject.', false],
  NOT_PAID: ['The certificate fee has not arrived yet.', 'Wait for the payment to confirm, then try again.', true],
  QUOTE_EXPIRED: ['The fee quote expired.', 'Ask for a new quote.', true],
  ATTESTATION_EXPIRED: ['The Verifier signature expired before it reached the chain.', 'Certify again; it takes seconds.', true],
  CHAIN_UNCERTAIN: ['The certificate was sent, but the relayer could not confirm it.', 'It may be on chain already. Look at its certificate page before you certify or pay again.', false],
  // a payment to the relayer that is kept until it is used
  PAY_WAIT: ['Your payment was sent, but it is not seen on the chain yet.', 'Continue in a moment. Nothing is paid twice.', true],
  PAY_NEVER: ['The payment did not reach the chain.', 'Nothing was paid. Certify again.', true],
  PAID_LANDED: ['Your earlier certificate is on chain, and its payment is used.', 'Certify again to pay for this one.', true],
  PAID_REFUSED: ['The relayer does not take your earlier payment any more.', 'Keep its signature, shown below, and tell the POF team before you pay again.', false],
  PAID_OTHER_TAB: ['A payment was already made in another tab.', 'Nothing was paid here. Reload this page to continue with it.', false],
  NO_MEMORY: ['This browser cannot keep a record of your payment.', 'Nothing was paid. Allow storage for this site, or accept the note above and stay in this tab.', false],
  NO_LINK: ['The handle link has ended.', 'Link the handle once more.', true],
  CHAIN_REJECTED: ['The POF program refused the certificate.', 'Try again; if it repeats, the details are in the console.', true],
};
const LOW = /insufficient (lamports|funds)|0x1\b|"Custom":1\b|InsufficientFunds/i;
export function explain(e) {
  if (!e) return { code: 'UNKNOWN', title: 'Something went wrong.', action: 'Try again.', retry: true };
  let code = e.code || (e.declined || e.silent ? 'DECLINED' : '');
  const msg = String(e.message || e);
  if (!code || code === 'ERROR') {
    if (/simulation failed/i.test(msg)) code = LOW.test(msg + JSON.stringify(e.logs || [])) ? 'LOW_SOL' : 'SIMULATION';
    else if (/expired/i.test(msg) || e.expired) code = 'EXPIRED_TX';
    else if (/hasher/i.test(msg)) code = 'HASHER';
    else if (/Connect a wallet/i.test(msg)) code = 'NO_WALLET';
    else if (/Make your POF vault/i.test(msg)) code = 'NO_VAULT';
    else if (/not enough in the vault/i.test(msg)) code = 'BELOW_TIER';
  }
  const t = T[code];
  const out = !t && e.human ? { code: code || 'NOT_SENT', title: msg, action: '', retry: false } : t ? { code, title: t[0], action: t[1], retry: t[2] } : { code: code || 'UNKNOWN', title: msg.slice(0, 160) || 'Something went wrong.', action: 'Try again.', retry: true };
  // the relayer already has the holder's payment: whatever stopped it, the way on never asks for another one
  if (e.paid && !['PAY_WAIT', 'CHAIN_UNCERTAIN'].includes(code)) out.action = `You already paid. ${code === 'NO_LINK' ? 'Link the handle once more, then continue' : 'Continue when you are ready'}: nothing is paid again.`;
  else if (e.paid && code === 'CHAIN_UNCERTAIN') out.action = 'It may be on chain already. You already paid: press Continue to look again, nothing is paid twice.';
  if (e.payment && code === 'PAID_REFUSED') out.action += ` ${e.payment}`;
  if (code === 'DECLINED') out.silent = true;
  const wait = e.details?.waitSlots ?? e.pick?.waitSlots;
  if (wait) { out.waitSlots = wait; out.action = `Wait about ${Math.max(1, Math.round(wait * slotSeconds()))} s (${wait} slots), then try again.`; }
  return out;
}
export const CODES = Object.keys(T);
