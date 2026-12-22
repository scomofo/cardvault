import test from "node:test";
import assert from "node:assert/strict";
import { migrateDraftSession, newDraftEntry, buildDraftPayload } from "../src/lib/batchDraft.js";
import { createBatchDraftStore } from "../src/lib/batchDraftStore.js";
import { configureStorageSequence, appendCapture, nextStorageLocation, applyBatchDefaults } from "../src/lib/storageSequence.js";

const fresh = () => migrateDraftSession(null);
const capture = (id, defaults) => ({
  ...newDraftEntry({ id, defaults }), frontImgId: id + "_front", backImgId: id + "_back", selected: true,
});
const start = (session, prefix = "A-", next = 1) => configureStorageSequence(session, { enabled: true, prefix, next });

test("numbering is opt-in and gives each new photo card one location in capture order", () => {
  const initial = fresh();
  const defaults = { ...initial.defaults, storageLocation: "Default box" };
  const first = capture("first", defaults), second = capture("second", defaults);
  assert.equal(nextStorageLocation(initial), "");
  assert.equal(appendCapture(initial, first).entries[0].storageLocation, "Default box");
  const enabled = start({ ...initial, defaults }, "Box 2 · ", "017");
  const result = appendCapture(appendCapture(enabled, first), second);
  assert.deepEqual(result.entries.map((row) => row.storageLocation), ["Box 2 · 017", "Box 2 · 018"]);
  assert.equal(nextStorageLocation(result), "Box 2 · 019");
  assert.equal(first.storageLocation, "Default box");
  assert.equal(buildDraftPayload(result.entries[0], "batch").item.storageLocation, "Box 2 · 017");
  assert.equal(nextStorageLocation(start(initial, "", 999)), "999");
  assert.equal(nextStorageLocation(appendCapture(start(initial, "", 999), first)), "999");
  assert.equal(nextStorageLocation(appendCapture(start(initial, "", 999), capture("plain"))), "1000");
});

test("preview and allocation skip catalog and queued locations including aliases and numeric equivalents", () => {
  const inventory = [{ storageLocation: "  a-1 " }, { storage_location: "A-002" }, { binder: "A-003" }];
  const initial = start({ ...fresh(), entries: [
    { ...capture("pending"), storageLocation: "A-004" },
    { ...capture("saved"), storageLocation: "A-005", stage: "saved" },
  ] });
  assert.equal(nextStorageLocation(initial, inventory), "A-006");
  const next = appendCapture(initial, capture("added"), inventory);
  assert.equal(next.entries.at(-1).storageLocation, "A-006");
  assert.equal(nextStorageLocation(next, inventory), "A-007");
  assert.equal(nextStorageLocation(start(fresh(), "A-", 101), [{ storageLocation: "A-011" }]), "A-101");
});

test("removing rows, restarting a prefix or reloading with a legacy migration cannot reuse assigned numbers", () => {
  const initial = appendCapture(start({ ...fresh(), unrelated: { flag: true } }), capture("a"));
  const removed = { ...initial, entries: [] };
  const disabled = configureStorageSequence(removed, { enabled: false });
  const other = appendCapture(start(disabled, "B-"), capture("b"));
  const restored = migrateDraftSession(structuredClone(other), [{ id: "older", front: "photo" }]);
  assert.deepEqual(restored.unrelated, { flag: true });
  assert.deepEqual(restored.storageSequence, other.storageSequence);
  assert.equal(nextStorageLocation(start(restored, "a-", 1)), "a-002");
  assert.equal(nextStorageLocation(start(restored, "B-", 1)), "B-002");
  assert.equal(nextStorageLocation(start(restored, "A-", 25)), "A-025");
});

test("selected defaults preserve inventory, manually edited and assigned locations, even intentional clears", () => {
  const assigned = appendCapture(start(fresh()), capture("a"));
  const entries = [...assigned.entries,
    { ...capture("b"), storageLocation: "Manual" },
    { ...capture("c"), storageLocationEdited: true },
    { ...capture("d"), source: "inventory" },
    { ...capture("e"), stage: "saved" },
    { ...capture("f"), selected: false },
    capture("g"),
  ];
  const updated = applyBatchDefaults({ ...assigned, entries, defaults: { storageLocation: "Default", shippingCost: "4" } });
  assert.deepEqual(updated.entries.map((row) => row.storageLocation), ["A-001", "Manual", "", "", "", "", "Default"]);
  assert.equal(updated.entries[0].shippingCost, "4");
  assert.equal(updated.entries[4], entries[4]);
  assert.equal(updated.entries[5], entries[5]);
  for (const entry of entries.slice(0, 6)) {
    const next = appendCapture(assigned, entry);
    if (entry.selected) assert.equal(next.entries.at(-1).storageLocation, entry.storageLocation);
  }
});

test("a failed session write leaves neither a phantom card nor a consumed number", async () => {
  const disk = start(fresh());
  const store = createBatchDraftStore({ load: async () => structuredClone(disk), save: async () => { throw new Error("Quota exceeded"); } });
  await store.init();
  await assert.rejects(store.mutate((session) => appendCapture(session, capture("first"))), /Quota/);
  assert.equal(nextStorageLocation(store.getSnapshot().session), "A-001");
  assert.equal(store.getSnapshot().session.entries.length, 0);
  for (const next of ["", "1.2", "0", "-4", "Infinity", "1e4"]) assert.throws(() => start(disk, "A-", next), /whole number/);
});
