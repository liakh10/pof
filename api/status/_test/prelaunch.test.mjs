// The key pool (HELIUS_KEYS) counts as a key for the indexer check
import { test } from "node:test";
import assert from "node:assert/strict";
import { depsFromEnv } from "../_core.js";

test("HELIUS_KEYS alone configures the indexer check", () => {
  assert.equal(depsFromEnv({ HELIUS_KEYS: "a,b" }).indexer.apiKeys[0], "a");
  assert.equal(depsFromEnv({ HELIUS_API_KEY: "c", HELIUS_KEYS: "a" }).indexer.apiKeys[0], "c");
  assert.equal(depsFromEnv({}).indexer, null);
});
