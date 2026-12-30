// The Solana nodes this deployment reads from, best first, and one way to fall over between them: the operator's own
// (SOLANA_RPC, a comma list), then the Helius keys of the pool, then a public node. A node that is out of requests, down or
// silent passes the call on; an answer of the chain is returned at once, also when it is a refusal.
export const PUBLIC_NODE = "https://solana-rpc.publicnode.com";
/** The public node keeps only recent blocks and answers an older question with nothing, which would read as "no record": it is
 *  never asked for history. */
export const history = (body) => /"method"\s*:\s*"get(SignaturesForAddress|Transaction|Block|Blocks|BlockTime)"/.test(String(body || ""));
const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
export const heliusKeys = (env) => [...new Set([...list(env.HELIUS_API_KEY), ...list(env.HELIUS_KEYS)])];

export function nodes(env = process.env) {
  const own = list(env.SOLANA_RPC || env.RPC_URL);
  if (!own.length) return []; // nothing configured: the callers say so
  if (/^(devnet|localnet)$/.test(env.POF_NETWORK || "") || own.every((u) => /127\.0\.0\.1|localhost|devnet/.test(u))) return own; // another chain has no spare here
  return [...new Set([...own, ...heliusKeys(env).map((k) => `https://mainnet.helius-rpc.com/?api-key=${k}`), PUBLIC_NODE])];
}

const busy = (status) => status === 429 || status === 401 || status === 403 || status >= 500;

/** A fetch that ignores the URL it is given and asks the nodes in turn, starting at the one that answered last. */
export function rotating(urls, fetchImpl = (...a) => fetch(...a), perNodeMs = 4_000) {
  let first = 0;
  return async (_url, init = {}) => {
    let last = null, error = null;
    const past = history(init.body);
    for (let i = 0; i < urls.length; i++) {
      const at = (first + i) % urls.length;
      if (past && urls[at] === PUBLIC_NODE) continue;
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), perNodeMs);
      const stop = () => ctl.abort();
      init.signal?.addEventListener("abort", stop, { once: true });
      try {
        const r = await fetchImpl(urls[at], { ...init, signal: ctl.signal });
        if (!busy(r.status)) { first = at; return r; }
        last = r;
      } catch (e) {
        error = e;
        if (init.signal?.aborted) throw e;
      } finally { clearTimeout(t); init.signal?.removeEventListener("abort", stop); }
    }
    if (last) return last;
    throw error || new Error("no node answered");
  };
}
