import test from "node:test";
import assert from "node:assert/strict";
import { batchPerformance } from "../src/lib/batchPerformance.js";
import { editIdentityField, replaceEntryPhoto } from "../src/lib/cardIdentification.js";
import { costSettings, estimateCosts } from "../src/lib/batchCost.js";

const identity = { name: "Example Player", year: "2021", set: "Topps Project70", number: "007" };
function row(id, match = {}, fields = {}) {
  return { id, source: "photo", card: { ...identity }, frontImgId: "f" + id, backImgId: "b" + id,
    identityConfirmed: true, identification: { status: "review", suggestion: { ...identity }, uncertainties: [],
      provider: "local", requestedProvider: "openai", durationMs: 100, ...match }, ...fields };
}

test("only reviewed, complete printed identities measure accuracy, including saved drafts", () => {
  const a = row("a", {}, { stage: "saved", card: { ...identity, number: "#007", name: "EXAMPLE   PLAYER", parallel: "Gold" } });
  const b = row("b", {}, { card: { ...identity, number: "7" } });
  const entries = [a, b, row("c", {}, { identityConfirmed: false }), row("d", { suggestion: { name: "Player" } }),
    row("e", {}, { card: { ...identity, year: "" } }), row("f", {}, { source: "inventory" }),
    row("g", {}, { frontImgId: null }), row("h"), row("i", {}, { identification: null })];
  const before = structuredClone(entries);
  const stats = batchPerformance(entries, { h: "reading" });
  assert.deepEqual(entries, before);
  assert.equal(stats.photos, 7);
  assert.equal(stats.completed, 5);
  assert.equal(stats.reviewed, 2);
  assert.equal(stats.correct, 1);
  assert.equal(stats.pending, 1);
  assert.equal(stats.accuracy, 50);
  const edit = editIdentityField(row("z"), "set", "New set");
  assert.equal(batchPerformance([edit]).accuracy, null);
  assert.equal(batchPerformance([{ ...edit, identityConfirmed: true }]).accuracy, 0);
  assert.equal(batchPerformance([replaceEntryPhoto(edit, "front", "again")]).completed, 0);
});

test("local and shared work counts once, failures affect coverage and speed but never savings", () => {
  const entries = [row("a", { reused: true }), row("b", { provider: "openai", reused: true, durationMs: 0 }),
    row("c", { provider: "openai", durationMs: 300 }), row("d", { requestedProvider: "local", durationMs: undefined }),
    row("e", { requestedProvider: "anthropic", durationMs: -20 }),
    row("f", { provider: "anthropic", requestedProvider: "anthropic", reused: true, durationMs: null }),
    row("g", { requestedProvider: undefined, durationMs: NaN }),
    row("h", { status: "failed", provider: undefined, durationMs: 400, suggestion: undefined }),
    row("i", { provider: "openai", reused: true, requestedProvider: undefined, durationMs: undefined })];
  const settings = costSettings({ image: 900, text: 100, inputRate: 1, photoOutput: 0, fx: 1.5 });
  const { photo } = estimateCosts({ identify: { input: 0, output: 0, requests: 0 }, research: { input: 0, output: 0, requests: 0 } }, settings);
  const stats = batchPerformance(entries, {}, photo * settings.fx);
  assert.equal(stats.completed, 9);
  assert.equal(stats.failed, 1);
  assert.equal(stats.local, 4);
  assert.equal(stats.reused, 3);
  assert.equal(stats.noCall, 7);
  assert.equal(stats.openAiSkipped, 2);
  assert.equal(stats.savedCad, 0.003);
  assert.equal(stats.timed, 4);
  assert.equal(stats.meanMs, 200);
  assert.equal(stats.reviewed, 8);
});

test("new, legacy and failed batches never display invented timings, accuracy or spending", () => {
  for (const entries of [[], [row("a", {}, { identification: null })],
    [row("b", { status: "failed", durationMs: undefined })],
    [row("c", { requestedProvider: undefined, durationMs: undefined }, { identityConfirmed: false })]]) {
    const stats = batchPerformance(entries);
    assert.equal(stats.meanMs, null);
    assert.equal(stats.accuracy, null);
    assert.equal(stats.openAiSkipped, 0);
    assert.equal(stats.savedCad, 0);
  }
});
