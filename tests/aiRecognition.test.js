import test from "node:test";
import assert from "node:assert/strict";
import { aiGradePredict, aiIdentifyCard, aiPrice, aiRecognize, aiVisualSearch } from "../src/lib/ai.js";
import { normalizeIdentity } from "../src/lib/aiIdentity.js";
import { TYPES } from "../src/lib/constants.js";

const front = "data:image/jpeg;base64,ZnJvbnQ=";
const back = "data:image/png;base64,YmFjaw==";

function browser(t, respond) {
  const original = globalThis.fetch;
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    globalThis.fetch = original;
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const tokens = { cv_session_token: "session", cv_proxy_token: "proxy" };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: (key) => tokens[key] },
  });
  const calls = [];
  globalThis.fetch = async (path, options) => {
    const call = { path, payload: JSON.parse(options.body), auth: options.headers.Authorization, signal: options.signal };
    calls.push(call);
    return respond(call);
  };
  return { calls, tokens };
}

test("identification sends the chosen pair once to the local proxy with the active bearer", async (t) => {
  const { calls, tokens } = browser(t, () => Response.json({ name: "Card", number: "007" }));
  const result = await aiIdentifyCard(front, back, { provider: "openai" });
  assert.equal(result.name, "Card");
  assert.equal(result.number, "007");
  assert.equal(calls[0].path, "/api/ai/identify");
  assert.equal(calls[0].auth, "Bearer session");
  assert.deepEqual(calls[0].payload, { provider: "openai", front, back });
  delete tokens.cv_session_token;
  assert.equal((await aiRecognize(front)).name, "Card");
  assert.deepEqual(calls[1].payload, { provider: "anthropic", front, back: null });
  assert.equal(calls[1].auth, "Bearer proxy");
  await aiRecognize(front, back, { provider: "openai" });
  assert.deepEqual(calls[2].payload, calls[0].payload);
  await assert.rejects(aiIdentifyCard(front, back, { provider: "other" }), { status: 400 });
  assert.equal(calls.length, 3);
});

test("only bounded identity fields survive and evidence is required for confident variants", () => {
  const result = normalizeIdentity({
    name: "  Téo\n Player ", set: "A".repeat(200), year: 2025, number: "#009/100",
    type: "Sports", team: {}, manufacturer: ["A"], sport: "Hockey", parallel: "Blue", rarity: "N/A",
    variantStatus: "variant", evidence: "Back says Blue #009/100", confidence: "HIGH",
    uncertainties: [null, " ? ", "Border\t unclear", ...Array(20).fill("Test")],
    condition: "mint", priceEstimate: { mid: 500 }, serialNumber: 8, rookie: true,
  });
  assert.deepEqual(result, {
    name: "Téo Player", set: "A".repeat(120), year: "2025", number: "009/100", type: "sports",
    team: "", manufacturer: "", sport: "Hockey", parallel: "Blue", rarity: "",
    variantStatus: "variant", evidence: "Back says Blue #009/100", confidence: "high",
    uncertainties: ["Border unclear", "Test", "Test", "Test", "Test"],
  });
  const weak = normalizeIdentity({ ...result, evidence: "", year: "maybe 2025", type: "unlisted" });
  assert.equal(weak.confidence, "low");
  assert.equal(weak.variantStatus, "unclear");
  assert.equal(weak.parallel, "");
  assert.equal(weak.year, "");
  assert.equal(weak.type, "other");
  assert.equal(normalizeIdentity({ ...result, variantStatus: "base" }).variantStatus, "unclear");
  for (const { v } of TYPES) assert.equal(normalizeIdentity({ name: "Card", type: v }).type, v);
});

test("pricing and grading retain their Anthropic tools and optional paired visual search", async (t) => {
  const { calls } = browser(t, () => Response.json({ content: [{ type: "text", text: '{"name":"Card"}' }] }));
  assert.equal((await aiVisualSearch(front, back)).name, "Card");
  await aiVisualSearch(front);
  await aiPrice("Card");
  await aiGradePredict(front);
  for (const { path, payload } of calls) {
    assert.equal(path, "/api/ai");
    assert.equal(payload.model, "claude-sonnet-4-6");
  }
  assert.deepEqual(calls[0].payload.messages[0].content.slice(0, 2).map((part) => part.source.media_type),
    ["image/jpeg", "image/png"]);
  assert.equal(calls[1].payload.messages[0].content.length, 2);
  for (const { payload } of calls.slice(0, 3)) assert.equal(payload.tools[0].name, "web_search");
  assert.equal(calls[3].payload.tools, undefined);
});

test("errors are actionable, redact server and provider data, and never trigger a paid retry", async (t) => {
  let response;
  const { calls } = browser(t, () => response());
  const cases = [
    [401, /sign in/i], [403, /permissions/i], [429, /minute/i], [503, /key/i], [504, /retry/i],
    [422, /retake/i, () => Response.json({ name: "Unknown" })],
    [502, /retry/i, () => Response.json({ error: "private reply" })],
    [502, /retry/i, () => new Response("private reply")],
    [0, /connection/i, () => { throw new Error("private reply"); }],
  ];
  for (const [status, message, mock] of cases) {
    response = mock || (() => new Response("private reply", { status }));
    await assert.rejects(aiIdentifyCard(front), (error) => {
      assert.equal(error.status, status);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /private reply/);
      assert.equal(error.raw, undefined);
      return true;
    });
  }
  assert.equal(calls.length, cases.length);
  assert.equal(await aiRecognize(front), null);
  assert.equal(await aiVisualSearch(front), null);
});

test("a retake cancels the active request and a stalled request times out", async (t) => {
  const { calls } = browser(t, () => new Promise(() => {}));
  const controller = new AbortController();
  const pending = aiIdentifyCard(front, back, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError", status: 499 });
  await assert.rejects(aiIdentifyCard(front, null, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].signal.aborted);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = aiIdentifyCard(front);
  t.mock.timers.tick(30_000);
  await assert.rejects(stalled, { status: 504 });
  assert.ok(calls[1].signal.aborted);
});
