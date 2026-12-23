import test from "node:test";
import assert from "node:assert/strict";
import { buildStackPlan } from "../src/lib/stackPlan.js";
import { runPriceChecks, approvalKey } from "../src/lib/priceChecks.js";
import { newDraftEntry } from "../src/lib/batchDraft.js";

function setup() {
  const entries = ["01", "01", "02"].map((number, i) => ({
    ...newDraftEntry({ id: String(i), card: { number, name: "Player", year: "2024", set: "Deck", condition: "good",
      parallel: "Gold", notes: "Private", storageLocation: "Box A", costBasis: 9, frontImgId: "privatePhoto" } }),
    identityConfirmed: true, conditionConfirmed: true, selected: true,
  }));
  let session = { entries };
  const { searches } = buildStackPlan(session);
  const store = { getSnapshot: () => ({ session }), mutate: (edit) => { session = edit(session); } };
  const controller = new AbortController();
  return { searches, approved: approvalKey(searches), store, controller, signal: controller.signal, progress() {} };
}

test("only submit approved cards, checkpoint matching copies before the next request, preserve asking prices", async () => {
  const state = setup();
  const rows = () => state.store.getSnapshot().session.entries;
  const calls = [];
  const request = async (card) => {
    calls.push(card.number);
    assert.deepEqual(Object.keys(card).sort(), ["condition", "name", "number", "parallel", "set", "year"]);
    if (calls.length === 2) assert.equal(rows()[1].research.summary, "First");
    return { summary: calls.length === 1 ? "First" : "Last", sources: [] };
  };
  assert.equal(await runPriceChecks({ ...state, request }), 2);
  assert.deepEqual(calls, ["01", "02"]);
  assert.deepEqual(rows().map((row) => row.price), ["", "", ""]);
  assert.equal(buildStackPlan(state.store.getSnapshot().session).totalSearches, 0);
  assert.equal(await runPriceChecks({ ...state, request }), 0);
  assert.equal(calls.length, 2);
});

test("changes to approval or selection cancel spending", async () => {
  const state = setup();
  let calls = 0;
  const request = async () => { calls++; };
  await assert.rejects(runPriceChecks({ ...state, request, searches: state.searches.slice(0, 1) }), /selection changed/);
  state.store.getSnapshot().session.entries.forEach((entry) => entry.selected = false);
  assert.equal(await runPriceChecks({ ...state, request }), 0);
  assert.equal(calls, 0);
});

test("a timeout or stop never auto-retries and does not start another request", async () => {
  for (const cancel of [true, false]) {
    const state = setup();
    let calls = 0;
    const request = async () => {
      calls++;
      if (cancel) state.controller.abort();
      throw new Error("Timeout");
    };
    await assert.rejects(runPriceChecks({ ...state, request }), cancel ? /still be billed/ : /Timeout/);
    assert.equal(calls, 1);
    const { session } = state.store.getSnapshot();
    assert.ok(session.entries[0].research.error);
    assert.equal(session.entries[2].research, undefined);
    assert.equal(buildStackPlan(session).totalSearches, 1);
  }
});

test("a late result cannot attach to a different edition", async () => {
  const state = setup();
  const rows = () => state.store.getSnapshot().session.entries;
  const request = async () => {
    rows()[0].card.parallel = "Blue";
    state.controller.abort();
    return { summary: "Gold only", sources: [] };
  };
  assert.equal(await runPriceChecks({ ...state, request }), 1);
  assert.equal(rows()[0].research, undefined);
  assert.equal(rows()[1].research.summary, "Gold only");
  assert.equal(rows()[2].research, undefined);
});
