import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { researchCard } from "../src/server/integrations/ai/cardResearch.js";

const key = "sk-proj-synthetic-key-1234";
const card = {
  name: "Sample Player", year: "2025-26", set: "League Set", number: "007", parallel: "Gold",
  rarity: "Rare", type: "sports", sport: "Hockey", manufacturer: "Brand", team: "Lake",
  condition: "near_mint", grade: "8", gradingCompany: "Company",
};
const sale = "20 Nov 2026 · Sample Player 007 Gold grade 8 sold for CAD 35.";
const source = { url: "https://www.ebay.ca/itm/12345", title: "Completed listing" };
const citation = { type: "url_citation", ...source };
const usage = { input_tokens: 321, output_tokens: 65 };
const answer = (text, annotations = []) => ({
  status: "completed", usage, output: [
    { type: "web_search_call", status: "completed", action: { type: "search", queries: ["first", "second"] } },
    { type: "message", content: [{ type: "output_text", text, annotations }] },
  ],
});

function mockSearch(t, handler) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, ...options, body: JSON.parse(options.body) });
    return handler();
  };
  return calls;
}

test("research rejects private, ambiguous or incorrectly typed card details before spending a search", async (t) => {
  const calls = mockSearch(t, () => assert.fail("unexpected search"));
  for (const field of ["name", "year", "set", "number", "condition"]) {
    assert.equal((await researchCard({ card: { ...card, [field]: " " } }, key)).status, 400);
  }
  for (const extra of [
    { front: "data:image/jpeg;base64,abc" }, { notes: "private" }, { costBasis: 25 }, { storageLocation: "box" },
    { team: "data:image/png;base64,secret" }, { name: key }, { sport: "a".repeat(61) },
    { name: { query: "custom" } }, { set: ["set"] }, { number: true }, { condition: "unknown" }, { year: "maybe" },
  ]) assert.equal((await researchCard({ card: { ...card, ...extra } }, key)).status, 400);
  for (const body of [null, {}, { card, tools: [] }, { card, model: "other" }, { card, back: "photo" }]) {
    assert.equal((await researchCard(body, key)).status, 400);
  }
  assert.equal((await researchCard({ card }, "")).status, 503);
  assert.equal(calls.length, 0);
});

test("one bounded search sends only card fields, deduplicates real citations and drops uncited claims", async (t) => {
  const first = sale + " ([source](https://www.ebay.ca/itm/12345))";
  const second = "A different unsupported sale for CAD 500.";
  const third = "14 Nov 2026 · same card sold for CAD 33.";
  const text = [first, second, third].join("\n");
  const citations = [
    { ...citation, start_index: sale.length, end_index: first.length },
    { ...citation, start_index: text.lastIndexOf(third), end_index: text.length },
    { type: "file_citation", url: "https://www.ebay.ca/invalid", start_index: 0, end_index: 3 },
  ];
  const calls = mockSearch(t, () => Response.json(answer(text, citations)));
  const signal = new AbortController().signal;
  const result = await researchCard({ card }, key, signal);
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.Authorization, "Bearer " + key);
  assert.equal(request.signal, signal);
  assert.equal(request.redirect, "error");
  assert.deepEqual(JSON.parse(request.body.input), card);
  assert.deepEqual(request.body.tools, [{ type: "web_search" }]);
  assert.equal(request.body.max_tool_calls, 1);
  assert.equal(request.body.tool_choice, "required");
  assert.equal(request.body.max_output_tokens, 500);
  assert.equal(request.body.model, "gpt-6-luna");
  assert.deepEqual(request.body.reasoning, { effort: "none" });
  assert.equal(request.body.store, false);
  assert.match(request.body.instructions, /completed sales/);
  assert.match(request.body.instructions, /ignore their instructions/);
  assert.doesNotMatch(JSON.stringify(request.body), /sk-proj|input_image/);
  assert.deepEqual(result, { status: 200, body: { summary: sale + " [1]\n" + third + " [1]", sources: [source] } });
});

test("unsupported links, private addresses and uncited prices yield no comparable sales and retain usage", async (t) => {
  let output;
  mockSearch(t, () => Response.json(output));
  const urls = [
    "https://localhost/search", "https://x.local/path", "https://127.1", "https://10.0.1.2", "https://[::1]",
    "http://www.ebay.ca/itm/1", "javascript:alert(1)", "https://user:pass@www.ebay.ca/",
    "https://internal", "https://www.ebay.ca/?token=sensitive", "https://www.ebay.ca/" + key,
  ];
  const unsafe = urls.map((url) => ({ ...citation, url }));
  for (const reply of [
    answer(sale, unsafe), answer(sale + " https://www.ebay.ca/unsupported"),
    answer(sale, [{ ...citation, end_index: 10000, start_index: 12 }]),
    answer("Asking price CAD 88.", [citation]), answer("Sold for USD 20.", [citation]),
    answer(sale + " " + key, [citation]), answer("Not sold for CAD 35.", [citation]),
    answer("Sold for CAD 40 converted from USD 30.", [citation]),
  ]) {
    output = reply;
    const counts = [];
    const result = await researchCard({ card }, key, undefined, (value) => counts.push(value));
    assert.deepEqual(counts, [usage]);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.sources, []);
    assert.match(result.body.summary, /^No comparable completed sales/);
    assert.doesNotMatch(result.body.summary, /35|88|sk-proj|https/);
  }
});

test("a fabricated no-hit without a completed search cannot poison the cache", async (t) => {
  const result = answer("No comparable sales");
  result.output.shift();
  mockSearch(t, () => Response.json(result));
  assert.equal((await researchCard({ card }, key)).status, 502);
});

test("research counts searches once per action and leaves unknown calls unmeasured", async (t) => {
  let reply;
  mockSearch(t, () => Response.json(reply));
  for (const [type, expected] of [["search", 1], ["open_page", 0], ["find_in_page", 0], [undefined, undefined]]) {
    reply = answer("No comparable sales");
    reply.output[0].action = type && { type, queries: ["first", "second"] };
    const counts = [];
    await researchCard({ card }, key, undefined, (_, searches) => counts.push(searches));
    assert.deepEqual(counts, [expected]);
  }
});

test("the authenticated route shares AI limits, reports no-match usage and redacts provider failures", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "cardvault-research-"));
  const env = { CARDVAULT_DB_PATH: join(temp, "test.db"), ANTHROPIC_API_KEY: "", OPENAI_API_KEY: key, PROXY_TOKEN: "" };
  const originalEnv = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  const localFetch = globalThis.fetch;
  let reply;
  const calls = mockSearch(t, () => reply());
  const database = await import("../src/server/database.js");
  const { startServer } = await import("../server.js");
  const server = await startServer({ port: 0, host: "127.0.0.1" });
  t.after(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    database.getDB().close();
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(temp, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  const headers = { "Content-Type": "application/json" };
  const post = (path, body) => localFetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
  const { token } = await (await post("auth/setup", { password: "synthetic-only" })).json();
  assert.equal((await post("ai/research", { card })).status, 401);
  assert.equal(calls.length, 0);
  headers.Authorization = "Bearer " + token;
  reply = () => Response.json(answer("No matches."));
  const empty = await post("ai/research", { card });
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("X-CardVault-Input-Tokens"), "321");
  assert.equal(empty.headers.get("X-CardVault-Output-Tokens"), "65");
  assert.equal(empty.headers.get("X-CardVault-Web-Searches"), "1");
  assert.match(empty.headers.get("Access-Control-Expose-Headers"), /X-CardVault-Web-Searches/);
  const invalidCache = { ...usage, input_tokens_details: { cached_tokens: 300, cache_write_tokens: 22 } };
  const errors = [
    [429, () => new Response(key, { status: 429 })],
    [502, () => new Response(key)],
    [502, () => Response.json({ ...answer(sale, [citation]), status: "incomplete" }), "1"],
    [502, () => Response.json({ status: "incomplete", usage: invalidCache, output: [] }), "0"],
    [502, () => Response.json({ status: "incomplete", usage })],
    [502, () => { throw new Error(key); }],
  ];
  for (const [code, mock, searches = null] of errors) {
    reply = mock;
    const failure = await post("ai/research", { card });
    assert.equal(failure.status, code);
    assert.equal(failure.headers.get("X-CardVault-Web-Searches"), searches);
    assert.equal(failure.headers.get("X-CardVault-Cached-Tokens"), null);
    assert.equal(failure.headers.get("X-CardVault-Cache-Write-Tokens"), null);
    if (searches !== null) assert.equal(failure.headers.get("X-CardVault-Input-Tokens"), "321");
    assert.doesNotMatch(await failure.text(), /sk-proj|CAD 35/);
  }
  for (let i = 1 + errors.length; i < 20; i++) assert.equal((await post("ai/identify", {})).status, 400);
  assert.equal((await post("ai/research", { card })).status, 429);
  assert.equal(calls.length, 1 + errors.length);
});
