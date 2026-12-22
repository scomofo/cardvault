import test from "node:test";
import assert from "node:assert/strict";
import { aiIdentifyCard, researchCard } from "../src/lib/ai.js";
import { createIdentifier } from "../src/lib/identifyOnce.js";
import { readTokenUsage, resetTokenUsage } from "../src/lib/tokenUsage.js";

const headers = (input, output) => ({ "x-cardvault-input-tokens": String(input), "x-cardvault-output-tokens": String(output) });
const empty = { requests: 0, input: 0, output: 0 };
const identify = () => aiIdentifyCard("front", "back", { provider: "openai" });

function device(t, respond) {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const stored = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  } });
  globalThis.fetch = respond;
  return stored;
}

test("OpenAI photo IDs and research accumulate independently, including error responses with usage", async (t) => {
  let status = 200;
  const stored = device(t, async (url) => Response.json({ name: "Private card" }, {
    headers: url.endsWith("/research") ? headers(500, 120) : headers(91, 9), status,
  }));
  await identify();
  await researchCard({ name: "Private card" });
  await aiIdentifyCard("front", "back", { provider: "anthropic" });
  status = 422;
  await assert.rejects(identify(), { status });
  assert.deepEqual(readTokenUsage(), {
    identify: { requests: 2, input: 182, output: 18 }, research: { requests: 1, input: 500, output: 120 },
  });
  assert.deepEqual(JSON.parse([...stored.values()][0]), readTokenUsage());
  assert.equal(resetTokenUsage(), true);
  assert.equal(stored.size, 0);
  assert.deepEqual(readTokenUsage(), { identify: empty, research: empty });
});

test("cache hits and local matches make no additional token entries", async (t) => {
  let calls = 0, cached;
  device(t, async () => {
    calls++;
    return Response.json({ name: "Card" }, { headers: headers(100, 10) });
  });
  const run = createIdentifier({
    keyFor: async () => "pair", prepare: async (a, b) => [a, b],
    read: async () => cached, save: async (_, value) => { cached = value; },
  });
  const pair = () => run("front", "back", { provider: "openai" }, identify);
  await pair();
  assert.equal((await pair()).reused, true);
  await aiIdentifyCard("front", "back", { provider: "local", checkLocal: async () => ({ name: "Card" }) });
  assert.equal(calls, 1);
  assert.deepEqual(readTokenUsage().identify, { requests: 1, input: 100, output: 10 });
});

test("missing or malformed headers are ignored and storage failures do not affect the AI reply", async (t) => {
  let reported;
  device(t, async () => Response.json({ name: "Card" }, { headers: reported }));
  for (reported of [{}, { "x-cardvault-input-tokens": "1" }, headers("", 1), headers(-1, 1), headers(1, "abc"), headers(1e18, 1)]) {
    assert.equal((await identify()).name, "Card");
  }
  assert.deepEqual(readTokenUsage(), { identify: empty, research: empty });
  reported = headers(70, 6);
  localStorage.setItem = () => { throw new Error("Storage full"); };
  assert.equal((await identify()).name, "Card");
  assert.deepEqual(readTokenUsage().identify, empty);
});
