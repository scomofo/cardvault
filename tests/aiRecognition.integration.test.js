import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { identifyCard } from "../src/server/integrations/ai/cardVision.js";
import { startTestServer } from "./helpers/testServer.js";

const front = "data:image/jpeg;base64,ZnJvbnQ=";
const back = "data:image/png;base64,YmFjaw==";
const input = { provider: "openai", front, back };
const keys = { anthropic: "sk-ant-test-0123456789", openai: "sk-proj-test-synthetic-9876" };
const candidate = {
  name: "Player", set: "Set", year: "2025-26", number: "001", parallel: "", rarity: "",
  type: "sports", sport: "Hockey", team: "Team", manufacturer: "Brand", confidence: "medium",
  evidence: "Back shows #001.", uncertainties: ["Finish obscured"], variantStatus: "unclear",
};
function openAiReply(result) {
  const usage = { input_tokens: 1234, output_tokens: 156, input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 128 } };
  return { status: "completed", usage, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(result) }] }] };
}

test("the local identification routes require a session, isolate credentials and share a request budget", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "cardvault-identify-"));
  const env = {
    CARDVAULT_DB_PATH: join(temp, "cardvault.db"),
    ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "", PROXY_TOKEN: "",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const localFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, { headers, body, signal }) => {
    calls.push({ url, headers, body: JSON.parse(body), signal });
    if (url === "https://api.openai.com/v1/responses") return Response.json(openAiReply(candidate));
    if (url === "https://api.anthropic.com/v1/messages") {
      return Response.json({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({ ...candidate, condition: "mint", price: 30 }) }],
      });
    }
    throw new Error("Unexpected outbound request");
  };
  const database = await import("../src/server/database.js");
  const { startServer } = await import("../server.js");
  const server = await startServer({ port: 0, host: "127.0.0.1" });
  t.after(async () => {
    globalThis.fetch = localFetch;
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    database.getDB().close();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(temp, { recursive: true, force: true });
  });
  const headers = { "Content-Type": "application/json" };
  const base = "http://127.0.0.1:" + server.address().port;
  const request = (path, data) => localFetch(base + "/api/" + path, {
    method: data ? "POST" : "GET", headers, body: JSON.stringify(data),
  });

  const { token } = await (await request("auth/setup", { password: "test-only-password" })).json();
  for (const path of ["ai/identify", "ai", "ai/key"]) assert.equal((await request(path, input)).status, 401);
  headers.Authorization = "Bearer " + token;
  for (const params of [{ key: keys.openai }, { provider: "openai", key: keys.anthropic }, { provider: "other", key: keys.openai }]) {
    assert.equal((await request("ai/key", params)).status, 400);
  }
  const saved = await (await request("ai/key", { provider: "openai", key: keys.openai })).json();
  assert.deepEqual(saved, {
    configured: true, masked: null, openai: { configured: true, masked: "sk-...9876" },
    anthropic: { configured: false, masked: null },
  });
  assert.equal(database.get("SELECT value FROM settings WHERE key = 'openai_api_key'").value, keys.openai);
  assert.equal((await request("ai/identify", { front })).status, 503);
  assert.equal((await request("ai/key", { key: keys.anthropic })).status, 200);
  const status = await (await request("ai/status")).json();
  assert.equal(status.masked, "sk-ant-...6789");
  assert.deepEqual(status.openai, saved.openai);
  assert.doesNotMatch(await (await request("settings")).text(), /openai|anthropic|sk-/);

  for (const extras of [{ provider: "other" }, { model: "any" }, { prompt: "hello" }, { tools: [] },
    { front: "https://example.test/card" }, { back: "data:image/svg+xml;base64,AAAA" }]) {
    assert.equal((await request("ai/identify", { ...input, ...extras })).status, 400);
  }
  assert.equal(calls.length, 0);
  const identified = await request("ai/identify", input);
  assert.equal(identified.status, 200);
  assert.equal(identified.headers.get("X-CardVault-Input-Tokens"), "1234");
  assert.equal(identified.headers.get("X-CardVault-Output-Tokens"), "156");
  assert.equal(identified.headers.get("X-CardVault-Cached-Tokens"), "1024");
  assert.equal(identified.headers.get("X-CardVault-Cache-Write-Tokens"), "128");
  assert.equal(identified.headers.get("X-CardVault-Web-Searches"), null);
  assert.match(identified.headers.get("Access-Control-Expose-Headers"), /X-CardVault-Cached-Tokens/);
  assert.match(identified.headers.get("Access-Control-Expose-Headers"), /X-CardVault-Cache-Write-Tokens/);
  assert.deepEqual(await identified.json(), candidate);
  assert.deepEqual(await (await request("ai/identify", { front, back })).json(), candidate);
  assert.equal(calls.length, 2);
  const [openai, anthropic] = calls;
  assert.equal(openai.url, "https://api.openai.com/v1/responses");
  assert.equal(openai.headers.Authorization, "Bearer " + keys.openai);
  assert.equal(openai.headers["x-api-key"], undefined);
  assert.equal(openai.body.model, "gpt-6-luna");
  assert.equal(openai.body.reasoning.effort, "none");
  assert.equal(openai.body.store, false);
  assert.equal(openai.body.text.format.strict, true);
  assert.equal(openai.body.text.format.schema.additionalProperties, false);
  assert.deepEqual(openai.body.input[0].content.slice(0, 2).map((part) => part.image_url), [front, back]);
  assert.equal(anthropic.url, "https://api.anthropic.com/v1/messages");
  assert.equal(anthropic.headers["x-api-key"], keys.anthropic);
  assert.equal(anthropic.headers.Authorization, undefined);
  assert.equal(anthropic.body.model, "claude-haiku-4-5-20251001");
  assert.deepEqual(anthropic.body.messages[0].content.slice(0, 2).map((part) => part.source.media_type), ["image/jpeg", "image/png"]);
  for (const { body, signal } of calls) {
    assert.equal(body.tools, undefined);
    assert.ok((body.max_tokens || body.max_output_tokens) <= 400);
    assert.match(JSON.stringify(body), /printed number/);
    assert.doesNotMatch(JSON.stringify(body), /sk-ant-|sk-proj-/);
    assert.ok(signal);
  }

  // Nine requests so far. Use invalid payloads to exhaust the shared limiter without provider calls.
  for (let i = 0; i < 11; i++) assert.equal((await request("ai", {})).status, 400);
  assert.equal((await request("ai/identify", input)).status, 429);
  assert.equal(calls.length, 2);
});

test("OpenAI environment key appears only as a masked configured provider", async (t) => {
  const { baseUrl } = await startTestServer(t, {
    dirPrefix: "cardvault-vision-env-",
    env: { OPENAI_API_KEY: keys.openai, ANTHROPIC_API_KEY: "", PROXY_TOKEN: "" },
  });
  const status = await (await fetch(baseUrl + "/api/ai/status")).json();
  assert.equal(status.configured, true);
  assert.equal(status.anthropic.configured, false);
  assert.equal(status.openai.masked, "sk-...9876");
});

test("incomplete, malformed and refused provider replies cannot become candidates or leak details", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const refusal = { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "private" }] }] };
  const cases = [
    [502, { ...openAiReply(candidate), status: "incomplete" }],
    [502, openAiReply({ ...candidate, confidence: "sure" })],
    [502, openAiReply({ ...candidate, price: 40 })],
    [502, openAiReply({ ...candidate, uncertainties: [null] })],
    [502, refusal],
    [422, openAiReply({ ...candidate, name: "" })],
    [429, { error: "private" }],
  ];
  const urls = [];
  for (const [status, data] of cases) {
    globalThis.fetch = async (url) => {
      urls.push(url);
      return Response.json(data, { status: status === 429 ? 429 : 200 });
    };
    const result = await identifyCard(input, keys);
    assert.equal(result.status, status);
    assert.deepEqual(result.body, { error: "Card identification failed" });
  }
  assert.equal(urls.length, cases.length);
  assert.ok(urls.every((url) => url === "https://api.openai.com/v1/responses"));
});
