import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createIdentifier, photoKey, preparePair } from "../src/lib/identifyOnce.js";

const options = { provider: "anthropic" };
const suggestion = { name: "Player", number: "YG-007", evidence: "Back #YG-007" };

function memoryCache() {
  const values = new Map();
  return {
    values,
    read: async (key) => structuredClone(values.get(key)),
    save: async (key, value) => { values.set(key, structuredClone(value)); },
  };
}

test("resize keeps side order and more detail on the back, and skips an absent side", async () => {
  const settings = {};
  const resize = async (photo, opts) => {
    settings[photo] = opts;
    return "small-" + photo;
  };
  assert.deepEqual(await preparePair("front", null, resize), ["small-front", null]);
  assert.deepEqual(Object.keys(settings), ["front"]);
  assert.deepEqual(await preparePair("front", "back", resize), ["small-front", "small-back"]);
  assert.ok(settings.front.maxEdge < settings.back.maxEdge);
  assert.ok(settings.back.maxEdge < 1600);
  assert.ok(settings.back.quality >= settings.front.quality);
});

test("cache reuses a saved match before resizing, keyed by provider and both original sides in order", async () => {
  const cache = memoryCache();
  const prepared = [], requests = [];
  const identify = () => createIdentifier({ ...cache, prepare: async (front, back) => {
    prepared.push([front, back]);
    return ["resized-front", back && "resized-back"];
  } });
  const request = async (front, back) => {
    requests.push([front, back]);
    return suggestion;
  };
  const run = identify();
  assert.deepEqual(await run("front", "back", options, request), suggestion);
  const key = await photoKey("front", "back", options.provider);
  assert.ok(key && !key.includes("front") && !key.includes("back"));
  assert.deepEqual(cache.values.get(key), suggestion);
  assert.deepEqual(await identify()("front", "back", options, request), { ...suggestion, reused: true });
  assert.deepEqual(requests, [["resized-front", "resized-back"]]);
  assert.deepEqual(prepared, [["front", "back"]]);
  await run("front", "back", { provider: "openai" }, request);
  await run("back", "front", options, request);
  await run("new-front", "back", options, request);
  await run("front", "new-back", options, request);
  await run("front", null, options, request);
  assert.equal(requests.length, 6);
  assert.equal(cache.values.size, 6);
});

test("failed and nameless results are never cached and can be retried", async () => {
  const cache = memoryCache();
  const identify = createIdentifier(cache);
  const run = (request) => identify("front", "back", options, request);
  await assert.rejects(run(async () => { throw new Error("Offline"); }), /Offline/);
  await run(async () => ({ name: "" }));
  assert.equal(cache.values.size, 0);
  assert.deepEqual(await run(async () => suggestion), suggestion);
  assert.equal(cache.values.size, 1);
});

test("unavailable fingerprinting or storage still permits a fresh match", async () => {
  const unavailable = async () => { throw new Error("Unavailable"); };
  for (const overrides of [{ keyFor: unavailable }, { read: unavailable, save: unavailable }]) {
    const identify = createIdentifier({ ...memoryCache(), ...overrides });
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await identify("front", "back", options, async () => suggestion), suggestion);
    }
  }
});

test("concurrent callers share one request and cancelling one leaves the other active", async () => {
  const cache = memoryCache();
  const identify = createIdentifier({ ...cache, keyFor: async () => "pair" });
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  const first = new AbortController();
  let requests = 0;
  const request = (_front, _back, signal) => {
    requests++;
    started.resolve(signal);
    return response.promise;
  };
  const pending = identify("front", "back", { ...options, signal: first.signal }, request);
  const shared = identify("front", "back", options, request);
  const requestSignal = await started.promise;
  first.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(requestSignal.aborted, false);
  response.resolve(suggestion);
  assert.deepEqual(await shared, { ...suggestion, reused: true });
  assert.equal(requests, 1);
  assert.deepEqual(cache.values.get("pair"), suggestion);
});

test("last caller cancellation prevents even a same-turn late result from being cached", async () => {
  const cache = memoryCache();
  const identify = createIdentifier({ ...cache, keyFor: async () => "pair" });
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  const controller = new AbortController();
  const pending = identify("front", "back", { ...options, signal: controller.signal }, (_front, _back, signal) => {
    started.resolve(signal);
    return response.promise;
  });
  const requestSignal = await started.promise;
  controller.abort();
  response.resolve(suggestion);
  await assert.rejects(pending, { name: "AbortError" });
  await nextTurn();
  assert.equal(requestSignal.aborted, true);
  assert.equal(cache.values.size, 0);
  assert.deepEqual(await identify("front", "back", options, async () => suggestion), suggestion);
});

test("cancelling while reading or resizing prevents a request even if preparation finishes later", async () => {
  for (const step of ["read", "prepare"]) {
    const cache = memoryCache();
    const controller = new AbortController();
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const identify = createIdentifier({ ...cache, [step]: async () => {
      started.resolve();
      await release.promise;
      return step === "read" ? null : ["small-front", "small-back"];
    } });
    let sent = false;
    const pending = identify("front", "back", { ...options, signal: controller.signal }, async () => { sent = true; return suggestion; });
    await started.promise;
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    release.resolve();
    await nextTurn();
    assert.equal(sent, false);
    assert.equal(cache.values.size, 0);
  }
});
