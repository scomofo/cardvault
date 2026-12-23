import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createBatchDraftStore } from "../src/lib/batchDraftStore.js";
import { createIdentificationQueue } from "../src/lib/identificationQueue.js";
import { editIdentityField, replaceEntryPhoto } from "../src/lib/cardIdentification.js";
import { newDraftEntry } from "../src/lib/batchDraft.js";

const example = (name) => ({
  name, year: "2004", set: "Premier", number: "001", confidence: "high", variantStatus: "base",
  evidence: "Back #001, Base", type: "sports",
});
const photo = (id) => ({ ...newDraftEntry({ id }), frontImgId: "front" + id, backImgId: "back" + id });
async function setup(entries, extra = {}) {
  const store = createBatchDraftStore({ load: async () => ({ id: "session", entries, revision: 0 }), save: async () => {} });
  await store.init();
  const calls = [];
  const queue = createIdentificationQueue({ store, readImage: async (id) => id,
    identify: async (front, back, options) => {
      await options.beforeRequest(options.signal);
      return new Promise((resolve, reject) => { calls.push({ front, back, options, resolve, reject }); });
    }, ...extra });
  return { queue, calls, store, rows: () => store.getSnapshot().session.entries,
    update: (fn) => store.mutate((session) => ({ ...session, entries: session.entries.map(fn) })) };
}

test("auto runs only for unnamed pairs, coalesces jobs, and accepts out-of-order results while edits continue", async () => {
  const entries = [photo("a"), photo("b"), { ...photo("c"), backImgId: null }, { ...photo("d"), identityConfirmed: true },
    { ...photo("e"), source: "inventory" }, { ...photo("f"), stage: "saved" }, { ...photo("g"), card: { name: "typed" } }];
  const { queue, calls, rows, update, store } = await setup(entries);
  queue.add(entries, "openai", true);
  queue.add(entries, "openai", true);
  await nextTurn();
  assert.equal(calls.length, 2);
  assert.equal(store.getSnapshot().busy, null);
  assert.deepEqual(calls.map((c) => [c.front, c.back, c.options.provider]), [["fronta", "backa", "openai"], ["frontb", "backb", "openai"]]);
  await update((row) => row.id === "a" ? editIdentityField(row, "team", "Typed") : row);
  calls[1].resolve({ ...example("Second"), local: true });
  await nextTurn();
  assert.equal(rows()[1].card.name, "Second");
  assert.equal(rows()[1].identification.provider, "local");
  assert.equal(queue.getSnapshot().pending, 1);
  calls[0].resolve({ ...example("First"), team: "Wrong" });
  await nextTurn();
  assert.equal(rows()[0].card.team, "Typed");
  assert.equal(rows()[0].identification.status, "review");
  assert.equal(rows()[0].identityConfirmed, false);
  assert.equal(rows()[0].price, "");
  assert.equal(queue.getSnapshot().pending, 0);
});

test("retake, cancel, confirmation, save or changed session rejects stale calls, including late successes", async () => {
  for (const event of ["retake", "cancel", "confirm", "save", "session", "remove"]) {
    const { store, queue, calls, rows, update } = await setup([photo("a")]);
    queue.add(rows(), "openai");
    await nextTurn();
    if (event === "cancel") { queue.cancel("a"); assert.ok(calls[0].options.signal.aborted); }
    if (event === "retake") await update((entry) => replaceEntryPhoto(entry, "back", "new"));
    if (event === "confirm") await update((entry) => ({ ...entry, identityConfirmed: true }));
    if (event === "save") await update((entry) => ({ ...entry, stage: "saved" }));
    if (event === "session") await store.mutate((session) => ({ ...session, id: "new" }));
    if (event === "remove") await store.mutate((session) => ({ ...session, entries: [] }));
    calls[0].resolve(example("Stale"));
    await nextTurn();
    assert.ok(!rows()[0]?.card.name, event);
    assert.equal(queue.getSnapshot().pending, 0);
  }
});

test("two active reads, rolling start limit, throttling, and no automatic re-billing", async () => {
  let time = 0, timer;
  const { queue, calls, rows } = await setup([photo("a"), photo("b"), photo("c")], {
    limit: 2, now: () => time, schedule: (fn, wait) => (timer = { fn, wait }), unschedule: () => { timer = null; },
  });
  queue.add(rows(), "openai");
  await nextTurn();
  assert.equal(calls.length, 2);
  time = 1000;
  calls[0].reject(Object.assign(new Error("Please wait"), { status: 429 }));
  calls[1].resolve(example("B"));
  await nextTurn();
  assert.equal(rows()[0].identification.status, "failed");
  assert.ok(queue.getSnapshot().waiting);
  assert.equal(timer.wait, 60_000);
  time += timer.wait;
  timer.fn();
  await nextTurn();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].front, "frontc");
  calls[2].resolve(example("C"));
  await nextTurn();
  assert.equal(queue.getSnapshot().pending, 0);
});

test("missing credentials pause automatic calls until deliberate intervention", async () => {
  const { queue, calls, rows } = await setup([photo("a"), photo("b"), photo("c")]);
  queue.add(rows(), "openai", true);
  await nextTurn();
  calls[0].reject(Object.assign(new Error("Check key"), { status: 503 }));
  calls[1].resolve(example("B"));
  await nextTurn();
  assert.equal(queue.getSnapshot().paused, "Check key");
  queue.add(rows(), "openai", true);
  await nextTurn();
  assert.equal(calls.length, 2);
  queue.add([rows()[2]], "openai");
  await nextTurn();
  assert.equal(calls.length, 3);
  queue.cancel();
  calls[2].resolve(example("C"));
  await nextTurn();
  assert.equal(rows()[2].card.name, "");
});

test("an automatic job still waiting in the queue skips a newly named card", async () => {
  const { queue, calls, rows, update } = await setup([photo("a"), photo("b"), photo("c")]);
  queue.add(rows(), "openai", true);
  await nextTurn();
  await update((row) => row.id === "c" ? editIdentityField(row, "name", "Already known") : row);
  calls.forEach((call) => call.resolve(example("Known")));
  await nextTurn();
  assert.equal(calls.length, 2);
  assert.equal(rows()[2].card.name, "Already known");
  assert.equal(queue.getSnapshot().pending, 0);
});

test("local and cached results do not consume provider quota", async () => {
  const { queue, rows } = await setup([photo("a"), photo("b"), photo("c")], {
    limit: 1,
    identify: async (front, back, options) => {
      if (front === "fronta") return { ...example("Local"), local: true };
      if (front === "frontb") return { ...example("Reused"), reused: true };
      await options.beforeRequest(options.signal);
      return example("Remote");
    },
  });
  queue.add(rows(), "openai", true);
  await nextTurn();
  assert.equal(queue.getSnapshot().pending, 0);
  assert.equal(rows()[2].card.name, "Remote");
});

test("queue records the latest read, original mode and local reference details without updating the sale", async () => {
  let time = 1000;
  const { queue, rows, update } = await setup([photo("a"), photo("b"), photo("c")], {
    now: () => time,
    identify: async (front) => {
      time += 35;
      if (front === "frontb") throw new Error("No match");
      return { ...example("Local player"), local: front === "fronta", referenceDetails: [{ artist: "Painter", variant: "Foil" }],
        referenceDetailsTruncated: true, checklist: "Set.csv", variantStatus: "unclear" };
    },
  });
  for (const item of rows()) {
    queue.add([item], "openai");
    await nextTurn();
  }
  for (const entry of rows()) {
    assert.equal(entry.identification.durationMs, 35);
    assert.equal(entry.identification.requestedProvider, "openai");
    assert.equal(entry.identityConfirmed, false);
    assert.equal(entry.card.parallel, "");
    assert.equal(entry.card.artist, undefined);
    assert.equal(entry.price, "");
  }
  assert.equal(rows()[1].identification.status, "failed");
  assert.equal(rows()[2].identification.referenceDetails, undefined);
  await update((entry) => editIdentityField(entry, "team", "Edited"));
  assert.deepEqual(rows()[0].identification.referenceDetails, [{ artist: "Painter", variant: "Foil" }]);
  assert.equal(rows()[0].identification.referenceDetailsTruncated, true);
  await update((entry) => replaceEntryPhoto(entry, "front", "new"));
  assert.equal(rows()[0].identification, null);
});
