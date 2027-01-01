// /api/rpc: which calls pass, and what happens when a node will not serve a method
import { test } from "node:test";
import assert from "node:assert/strict";
import { refuse, forward } from "../../rpc.js";

const POF = "pofP4QRRDXnmDN9CNYiAGHfwMEgM7sLWhVcUMpsbynT";
const env = { SOLANA_RPC: "http://one.invalid,http://two.invalid" };
const call = (method, params = []) => ({ jsonrpc: "2.0", id: 1, method, params });
const res = (status, body) => new Response(JSON.stringify(body), { status });
const gone = { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" } };
const good = { jsonrpc: "2.0", id: 1, result: [] };

test("account lists pass only for our programs and only with filters, under both names", () => {
  for (const m of ["getProgramAccounts", "getProgramAccountsV2"]) {
    assert.equal(refuse(call(m, [POF, { filters: [{ dataSize: 1 }] }])), null);
    assert.match(refuse(call(m, [POF, {}])), /filters/);
    assert.match(refuse(call(m, ["11111111111111111111111111111111", { filters: [{ dataSize: 1 }] }])), /only for/);
  }
});
test("a node that does not serve the method, or shuts us out, passes the turn to the next", async () => {
  for (const first of [res(200, gone), res(403, { error: "no" }), res(429, {}), res(500, {})]) {
    let n = 0;
    const r = await forward("{}", env, "mainnet", async () => (n++ ? res(200, good) : first));
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.text), good);
  }
});
test("when no node serves it the refusal goes back, and a shut door is an error, not an answer", async () => {
  const a = await forward("{}", env, "mainnet", async () => res(200, gone));
  assert.equal(JSON.parse(a.text).error.code, -32601);
  const b = await forward("{}", env, "mainnet", async () => res(403, {}));
  assert.equal(b.status, 502);
  assert.ok(JSON.parse(b.text).error);
});
test("a public node that keeps no history cannot say that a transaction never landed; what it finds is passed on", async () => {
  const ask = JSON.stringify(call("getSignatureStatuses", [["sig"], { searchTransactionHistory: true }])), node = value => ({ jsonrpc: "2.0", id: 1, result: { context: { slot: 9 }, value: [value] } });
  const from = value => async url => (/publicnode/.test(url) ? res(200, node(value)) : res(429, {}));
  assert.equal((await forward(ask, env, "mainnet", from(null))).status, 502);
  const found = { slot: 8, err: null, confirmationStatus: "finalized" };
  assert.deepEqual(JSON.parse((await forward(ask, env, "mainnet", from(found))).text), node(found));
  assert.deepEqual(JSON.parse((await forward(ask, env, "mainnet", async () => res(200, node(null)))).text), node(null), "a node of our own keeps history: its answer counts");
});
