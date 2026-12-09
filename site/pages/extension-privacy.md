---
title: Extension privacy policy
summary: What the Proof of Funds browser extension reads, what it sends, to whom, and what it keeps.
---
# Proof of Funds extension: privacy policy

Effective 2026-12-09. This policy covers the Proof of Funds browser extension for Chrome, Edge, Brave and Firefox. It
does not cover this website or the sites you visit.

## What the extension does

On X, Telegram Web, Discord, DexScreener, Birdeye, Solscan and pump.fun, the extension finds X handles and Solana
wallet addresses on the page you are reading and, when a Proof of Funds certificate exists for one, shows a small badge
next to it: the tier, the asset, and whether the certificate is live, revoked, expired or voided. The popup lets you
check any wallet or @handle, pin subjects you follow, and change the settings.

## Data it handles

- **Subjects found on pages:** X handles and Solana wallet addresses in the text and links of the supported sites,
  only those on screen or close to it.
- **What you type into the popup's Check box,** and the subjects you pin.
- **Your settings:** which sites are on, the badge style, the source, your RPC address if you set one, and the privacy
  mode.

It never reads compose boxes, chat inputs, search fields or anything else you type into a page. It does not read page
text beyond looking for handles and addresses, and it never sends page text anywhere.

## What is sent, and to whom

The extension contacts at most two places, and nothing else.

1. **The Proof of Funds API** at `https://proofoffunds.vercel.app/v1`, unless you choose the *Chain only* source.
   Lookups from all your tabs are gathered and sent as one request,
   `GET /v1/certificates?subjects=<up to 50 comma-separated values>`; if that request cannot be answered, the extension
   falls back to one request per subject, `GET /v1/certificates/<value>`. Each value is
   - by default, a 64-character subject hash: `sha256("pof:x:" + lowercase handle)` or
     `sha256("pof:wallet:" + address)`. The API never receives the handle or the address in clear. A hash is a
     pseudonym, not anonymity: anyone who already suspects a handle can hash it and compare;
   - only if you turn on *Send handles and keys in clear*: the `@handle` or the bare address.

   Requests carry no cookies, no Referer, no page URL, no page text and no tab or browsing information, and are not
   stored in the browser's HTTP cache. Like any request they show your IP address and the extension's origin to the
   API's host (Vercel). Answers are cached, so a subject seen on many pages is asked about once per cache lifetime. The
   popup's *What was sent* lists every request of the session.
2. **Your own Solana RPC,** only in the on-chain sources (*POF API, verified on chain* and *Chain only*):
   `getMultipleAccounts` with the certificate account addresses of the subjects in a batch (derived from the subject
   hashes) and the program's Config address. The RPC provider can match an address to a subject it already suspects, in
   the same way.

Clicking a badge or *Certificate page* opens `/c/<subject>` on this website with the subject in the address: that is a
page you chose to open.

## What is stored, and where

- Settings and pinned subjects: in the browser's extension storage on this device (`storage.local`). They are not
  synced to any server.
- The lookup cache: in memory (`storage.session`), up to 2,000 answers, each for 30 seconds to 5 minutes. It is gone
  when the browser closes, and *Clear cache* in Settings empties it at once.
- The list of requests shown in *What was sent*: in memory for the session.

Removing the extension removes all of it.

## What is never collected

No analytics, no telemetry, no crash or error reporting, no advertising identifiers. No browsing history, no list of
the pages or tabs you open, no page content, no cookies, no passwords, no form data, no keystrokes, no location, no
contacts. There are no accounts and no sign-in. The extension loads no remote code: everything it runs is in the
package.

## Sharing and use

The data described above is used only to show certificate badges and answer your checks. It is not sold, not rented,
not shared with or transferred to third parties, not used for advertising, and not used to determine creditworthiness
or for lending. The API's logs at the host are not joined with any other data and are not used to profile anyone.

## Permissions

| permission | why |
|---|---|
| `x.com`, `twitter.com`, `mobile.twitter.com`, `web.telegram.org`, `discord.com` (and `ptb.`, `canary.`), `dexscreener.com`, `birdeye.so`, `solscan.io`, `pump.fun` (and `www.`) | the script that finds handles and addresses and draws badges runs on these sites and nowhere else |
| `proofoffunds.vercel.app` | the public API that answers lookups |
| `storage` | settings and pinned subjects on this device, and the in-memory lookup cache |

It asks for nothing else: no access to all sites, no tabs, no history, no cookies, no web request interception.

## Changes

If this policy changes, the new version is published at this address with a new effective date, and the extension's
store listing links here. A change that sends more data than described above would ship only in a new version of the
extension, with this page updated first.

## Contact

Questions about this policy or the extension: see the [Proof of Funds website](/) and the [developer
documentation](/developers).
