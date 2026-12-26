// /api/spr/[method]: a prover call reaches the prover under the url the browser used and under the rewritten one
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../../spr/[method].js";

const real = globalThis.fetch;
async function upstreamOf(url, init) {
  let seen = null;
  globalThis.fetch = async (u) => ((seen = String(u)), new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  try { const r = await handle(new Request(url, init), { keys: ["k"] }); return { seen, status: r.status }; } finally { globalThis.fetch = real; }
}
test("the prover is reached by both urls, with its route and without our own parameters", async () => {
  for (const u of ["http://x/api/spr-prover/attestation?net=mainnet", "http://x/api/spr-prover/attestation?path=attestation", "http://x/api/spr/prover?path=attestation"]) {
    const { seen, status } = await upstreamOf(u, { method: "GET" });
    assert.equal(status, 200, u);
    assert.match(seen, /\/v1\/spr\/attestation\?api-key=k$/);
  }
  const { seen } = await upstreamOf("http://x/api/spr-prover/prove/abc/status", { method: "POST", body: "{}" });
  assert.match(seen, /\/v1\/spr\/prove\/abc\/status\?/);
});
test("the indexer methods still go to the indexer", async () => {
  const { seen } = await upstreamOf("http://x/api/spr/getMerkleProofs", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMerkleProofs", params: {} }) });
  assert.match(seen, /\/v1\/spr\/getMerkleProofs\?/);
});
