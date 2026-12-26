// /api/spr/<method>: the Helius Privacy Rings indexer proxy (the seven read methods), and /api/spr/prover?path=<route>
// (the rewrite of /api/spr-prover/<route>): the prover proxy for withdrawals. The Helius key comes from HELIUS_KEYS and stays
// here. Logic and limits: client/server/spr-proxy.js (RINGS.md §10).
// On Vercel a rewritten request keeps its original url, so the prover is recognised by both forms.
import { sprProxy, proverProxy } from '../../client/server/spr-proxy.js';
const PROVER = '/api/spr-prover/';
export const handle = (req, opts = {}) => {
  const p = new URL(req.url).pathname;
  if (p.startsWith(PROVER)) return proverProxy(req, { ...opts, route: p.slice(PROVER.length).replace(/\/+$/, '') });
  return p.replace(/\/+$/, '').endsWith('/prover') ? proverProxy(req, opts) : sprProxy(req, opts);
};
const serve = req => handle(req);
export const GET = serve;
export const POST = serve;
export const OPTIONS = serve;
