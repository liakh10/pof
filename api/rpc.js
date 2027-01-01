// POST /api/rpc[?net=devnet]: the site's Solana JSON-RPC proxy. The pages (the wall, /c, /get through pof/client) read the
// chain through it so the RPC key stays on the server. It passes only the methods the site uses; getProgramAccounts only
// for the pof and pof_gate programs; signed transactions from a visitor's own wallet are relayed as they are (the proxy
// cannot sign anything). Limits per caller address and warm instance. The upstream URL (with its key) is never echoed.
//   upstream: SOLANA_RPC (mainnet) / SOLANA_RPC_DEVNET, else HELIUS_KEYS / HELIUS_API_KEY, else the public endpoint; a public node last.

import { PUBLIC_NODE, history } from "./_nodes.js";

const POF = process.env.POF_PROGRAM_ID || "pofP4QRRDXnmDN9CNYiAGHfwMEgM7sLWhVcUMpsbynT";
const GATE = process.env.POF_GATE_PROGRAM_ID || "gatSToJMD8ZPLa85fKj6seYHUtYx4ah3ptZvLkisLPU";

export const READ = new Set([
  "getSlot", "getBlockHeight", "getLatestBlockhash", "getAccountInfo", "getMultipleAccounts", "getBalance", "getSignatureStatuses",
  "getSignaturesForAddress", "getTransaction", "getMinimumBalanceForRentExemption", "getEpochInfo", "getVersion", "getHealth",
  "getFeeForMessage", "getRecentPerformanceSamples", "getRecentPrioritizationFees", "getTokenAccountBalance", "getTokenAccountsByOwner", "isBlockhashValid",
]);
export const WRITE = new Set(["simulateTransaction", "sendTransaction"]);
const GPA = new Set(["getProgramAccounts", "getProgramAccountsV2"]);
const PER_MIN = { read: 240, write: 20, gpa: 24 };
const MAX_BODY = 64 * 1024;
const MAX_BATCH = 8;

function keys(env) {
  return String(env.HELIUS_KEYS || env.HELIUS_API_KEY || "").split(",").map(s => s.trim()).filter(Boolean);
}
export function upstreams(env, net) {
  if (net === "devnet") {
    if (env.SOLANA_RPC_DEVNET) return [env.SOLANA_RPC_DEVNET];
    const k = keys(env);
    return k.length ? k.map(x => `https://devnet.helius-rpc.com/?api-key=${x}`) : ["https://api.devnet.solana.com"];
  }
  const list = [];
  if (env.SOLANA_RPC) list.push(...String(env.SOLANA_RPC).split(",").map(s => s.trim()).filter(Boolean));
  list.push(...keys(env).map(x => `https://mainnet.helius-rpc.com/?api-key=${x}`));
  if (!list.length) list.push("https://api.mainnet-beta.solana.com");
  else if (!list.every(u => /127\.0\.0\.1|localhost|devnet/.test(u))) list.push(PUBLIC_NODE);
  return list;
}
export const scrub = s => String(s).replace(/api-key=[^&\s"']+/gi, "api-key=…").replace(/https?:\/\/[^\s"']*helius[^\s"']*/gi, "the RPC");

/** checks one call; returns an error string or null */
export function refuse(call) {
  if (!call || call.jsonrpc !== "2.0" || typeof call.method !== "string") return "not a JSON-RPC 2.0 call";
  if (READ.has(call.method) || WRITE.has(call.method)) return null;
  if (GPA.has(call.method)) {
    const p = Array.isArray(call.params) ? call.params : [];
    if (p[0] !== POF && p[0] !== GATE) return "account lists are open only for the pof and pof_gate programs";
    const cfg = p[1] || {};
    if (!Array.isArray(cfg.filters) || !cfg.filters.length) return "an account list needs filters";
    return null;
  }
  return `method ${call.method} is not served here`;
}

const windows = new Map();
function allow(who, kind) {
  const k = `${who}:${kind}`, now = Date.now();
  let w = windows.get(k);
  if (!w || now - w.t > 60_000) { w = { t: now, n: 0 }; windows.set(k, w); }
  if (windows.size > 5000) windows.clear();
  return ++w.n <= PER_MIN[kind];
}
const kindOf = m => (WRITE.has(m) ? "write" : GPA.has(m) ? "gpa" : "read");

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) return typeof req.body === "string" ? req.body : Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(Error("body too large"), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}

function out(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** every answer in the body is "this node does not serve the method" */
export function notServed(text) {
  let j; try { j = JSON.parse(text); } catch { return false; }
  const list = Array.isArray(j) ? j : [j];
  return list.length > 0 && list.every(x => x?.error && (x.error.code === -32601 || /personal token|excluded from account secondary indexes/i.test(String(x.error.message))));
}

/** The public node forgets old blocks: its "null" for a signature is no proof that the transaction never landed, and a page
 *  would let its holder pay again. What it does find is passed on. */
export function unsureStatus(text, answer) {
  if (!/"searchTransactionHistory"\s*:\s*true/.test(text)) return false;
  let j; try { j = JSON.parse(answer); } catch { return true; }
  return (Array.isArray(j) ? j : [j]).some(x => Array.isArray(x?.result?.value) && x.result.value.includes(null));
}

export async function forward(text, env, net, fetchImpl = fetch) {
  const ups = upstreams(env, net).filter(u => u !== PUBLIC_NODE || !history(text));
  let last = null, refused = null;
  for (let i = 0; i < ups.length; i++) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6_000);
      const r = await fetchImpl(ups[i], { method: "POST", headers: { "content-type": "application/json" }, body: text, signal: ctl.signal });
      clearTimeout(t);
      if (r.status === 429 || r.status >= 500) { last = `upstream ${r.status}`; continue; }
      const answer = scrub(await r.text());
      if (ups[i] === PUBLIC_NODE && r.status === 200 && unsureStatus(text, answer)) { last = "no node that keeps history"; continue; }
      // a node that will not serve the method, or shuts us out: the next one may; the refusal itself goes back only when all do
      if (r.status === 401 || r.status === 403 || notServed(answer)) { refused = { status: notServed(answer) ? 200 : 502, text: answer }; continue; }
      return { status: r.status, text: answer };
    } catch (e) { last = scrub(e.message || e); }
  }
  if (refused && refused.status === 200) return refused;
  return { status: 502, text: JSON.stringify(rpcError(null, -32000, `the Solana RPC did not answer (${last})`)) };
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (req.method !== "POST") return out(res, 405, rpcError(null, -32600, "POST a JSON-RPC call"));
  const url = new URL(req.url, "http://x");
  const net = url.searchParams.get("net") === "devnet" ? "devnet" : "mainnet";
  const who = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?").split(",")[0].trim();
  let text, calls;
  try { text = await readBody(req); calls = JSON.parse(text); }
  catch (e) { return out(res, e.status || 400, rpcError(null, -32700, e.status ? "body too large" : "not JSON")); }
  const batch = Array.isArray(calls);
  const list = batch ? calls : [calls];
  if (!list.length || list.length > MAX_BATCH) return out(res, 400, rpcError(null, -32600, `send 1 to ${MAX_BATCH} calls`));
  for (const c of list) {
    const why = refuse(c);
    if (why) return out(res, 403, rpcError(c?.id, -32601, why));
    if (!allow(who, kindOf(c.method))) return out(res, 429, rpcError(c.id, -32005, "too many requests from this address; wait a little"));
  }
  const r = await forward(JSON.stringify(calls), process.env, net);
  return out(res, r.status, r.text);
}
