import test from "node:test";
import assert from "node:assert/strict";
import { applyScanIdentity, createScanIdentifier } from "../src/hooks/scanIdentification.js";

function session() {
  const calls = [];
  const reports = [];
  const identify = (front, back, options) => new Promise((resolve, reject) => {
    calls.push({ front, back, ...options, resolve, reject });
  });
  const scan = createScanIdentifier(identify, (result) => reports.push(result));
  return { scan, calls, reports };
}

test("Scan only sends two new, processed photos under the same opt-in", async () => {
  const { scan, calls } = session();
  scan.configure(null, true);
  const beforeConsent = scan.begin("front", null);
  scan.configure("openai", true);
  await beforeConsent("old-front");
  await scan.begin("back", "openai")("back");
  assert.equal(calls.length, 0);
  scan.configure(null, true);
  scan.configure("openai", true);
  await scan.begin("front", "openai")("front");
  await scan.begin("back", "openai")(null);
  assert.equal(calls.length, 0);
  scan.configure("anthropic", true);
  await scan.begin("back", "anthropic")("new-back");
  assert.equal(calls.length, 0);
});

test("Scan waits for slower processing and submits each pair once", async () => {
  const { scan, calls, reports } = session();
  scan.configure("openai", true);
  const finishFront = scan.begin("front", "openai");
  const finishBack = scan.begin("back", "openai");
  await finishBack("warped back");
  assert.equal(calls.length, 0);
  const pending = finishFront("warped front");
  await finishFront("warped front");
  scan.configure("openai", true);
  await finishBack("warped back");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "openai");
  assert.equal(calls[0].front, "warped front");
  assert.equal(calls[0].back, "warped back");
  assert.equal(reports.at(-1).loading, true);
  const suggestion = { name: "Test Player", confidence: "low" };
  calls[0].resolve(suggestion);
  await pending;
  assert.deepEqual(reports.at(-1), { suggestion });
  scan.configure("openai", false);
  assert.deepEqual(reports.at(-1), { suggestion });
  scan.configure("openai", true);
  assert.deepEqual(reports.at(-1), { suggestion });
  assert.equal(calls.length, 1);
  scan.configure("anthropic", true);
  assert.equal(reports.at(-1), null);
});

test("a retake invalidates old processing and rejects a late AI response", async () => {
  const { scan, calls, reports } = session();
  scan.configure("anthropic", true);
  const oldFront = scan.begin("front", "anthropic");
  await scan.begin("front", "anthropic")("new front");
  await oldFront("wrong photo");
  const oldRequest = scan.begin("back", "anthropic")("old back");
  scan.begin("back", null);
  assert.equal(calls[0].signal.aborted, true);
  const newRequest = scan.begin("back", "anthropic")("new back");
  assert.equal(calls[1].front, "new front");
  assert.equal(calls[1].back, "new back");
  calls[1].resolve({ name: "New result" });
  await newRequest;
  calls[0].resolve({ name: "Stale result" });
  await oldRequest;
  assert.deepEqual(reports.at(-1), { suggestion: { name: "New result" } });
});

test("reset, leaving capture, disabling and switching providers abort pending work", async () => {
  for (const stop of [
    (scan) => scan.reset(),
    (scan) => scan.configure("openai", false),
    (scan) => scan.configure(null, true),
    (scan) => scan.configure("anthropic", true),
  ]) {
    const { scan, calls, reports } = session();
    scan.configure("openai", true);
    await scan.begin("front", "openai")("front");
    const pending = scan.begin("back", "openai")("back");
    stop(scan);
    assert.equal(calls[0].signal.aborted, true);
    const count = reports.length;
    calls[0].reject(new Error("stale failure"));
    await pending;
    assert.equal(reports.length, count);
    assert.equal(calls.length, 1);
  }
});

test("a failed match never retries automatically", async () => {
  const { scan, calls, reports } = session();
  scan.configure("openai", true);
  await scan.begin("front", "openai")("front");
  const finish = scan.begin("back", "openai");
  const pending = finish("back");
  calls[0].reject(new Error("No match"));
  await pending;
  assert.deepEqual(reports.at(-1), { failed: true });
  await finish("back");
  assert.equal(calls.length, 1);
});

test("applying suggestions preserves corrections, cleared fields and seller-controlled values", () => {
  const card = { name: "User edit", parallel: "", type: "pokemon", condition: "good", costBasis: 45, status: "inventory" };
  const suggestion = {
    name: "Model guess", type: "sports", parallel: "Blue", number: "12", manufacturer: "Example",
    condition: "mint", costBasis: 0, status: "sold", price: 120, confidence: "high",
  };
  const applied = applyScanIdentity(card, suggestion, new Set(["name", "parallel", "type"]));
  assert.equal(applied.name, card.name);
  assert.equal(applied.parallel, "");
  assert.equal(applied.type, "pokemon");
  assert.equal(applied.number, "12");
  assert.equal(applied.manufacturer, "Example");
  assert.equal(applied.condition, card.condition);
  assert.equal(applied.costBasis, 45);
  assert.equal(applied.status, "inventory");
  assert.ok(!("price" in applied) && !("confidence" in applied));
  assert.equal(card.number, undefined);
  const retaken = applyScanIdentity(applied, {}, new Set(["name", "parallel", "type"]));
  assert.equal(retaken.number, "");
  assert.equal(retaken.manufacturer, "");
  assert.equal(retaken.name, card.name);
  assert.equal(retaken.type, card.type);
});
