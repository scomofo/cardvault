import test from "node:test";
import assert from "node:assert/strict";
import { createSyncEngine } from "../src/lib/sync/syncEngine.js";
import { createPendingStore } from "../src/lib/sync/pendingStore.js";
import { queueSale, saleReplay, withPendingSales } from "../src/lib/sync/offlineSales.js";
import { loadInitialData } from "../src/lib/bootstrap/loadInitialData.js";
import { startTestServer } from "./helpers/testServer.js";

// Model separate browser lifetimes. A reload loses every timer and retains
// only serializable local storage and the database.
function device() {
  let saved = [];
  const read = () => structuredClone(saved);
  const write = (rows) => { saved = structuredClone(rows); return true; };
  return {
    start: (snapshot = {}) => createSyncEngine({ snapshot, ...createPendingStore({ read, write }) }),
    read,
  };
}

const a = { id: "a", name: "First card" };
const b = { id: "b", name: "Second card" };
const c = { id: "c", name: "Third card" };

function recorder(events) {
  return {
    create: async (row) => { events.push(["create", row.id]); return row; },
    update: async (id, row) => { events.push(["update", id]); return row; },
    delete: async (id) => { events.push(["delete", id]); },
  };
}

test("reconnect replays only explicit local edits and removals, never stale unedited rows", async () => {
  const store = device();
  const changed = { ...a, notes: "Recheck grade" };
  const tab = store.start({ catalog: [a, b, c] });
  tab.scheduleCollectionSync("catalog", null, [changed, c, { id: "d", name: "Imported offline" }]);
  assert.equal(store.read().length, 3);
  const browser = store.start({ catalog: tab.rows("catalog") });
  const rows = browser.hydrate("catalog", [a, b, { id: "e" }]);
  assert.deepEqual(rows, [{ id: "d", name: "Imported offline" }, changed, { id: "e" }]);
  const events = [];
  await browser.replay({ catalog: recorder(events) });
  assert.deepEqual(events, [["create", "d"], ["update", "a"], ["delete", "b"]]);
  assert.deepEqual(store.read(), []);
  await browser.replay({ catalog: recorder(events) });
  assert.equal(events.length, 3);
});

test("server refresh and partial import preserve pending edits and never generate writes", async () => {
  const browser = device().start({ catalog: [a, b] });
  const events = [];
  const api = recorder(events);
  const edited = { ...a, notes: "Local" };
  browser.scheduleCollectionSync("catalog", api, [edited, b], 10000);
  assert.deepEqual(browser.hydrate("catalog", [a]), [edited]);
  assert.deepEqual(browser.hydrate("catalog", [c], { merge: true }), [c, edited]);
  assert.deepEqual(browser.hydrate("catalog", [{ id: "bad" }, { id: "bad" }]), [c, edited]);
  await browser.flushSync();
  assert.deepEqual(events, [["update", a.id]]);
  browser.hydrate("catalog", []);
  browser.scheduleCollectionSync("catalog", api, [b]);
  await browser.flushSync();
  assert.deepEqual(events, [["update", a.id], ["create", b.id]]);
});

test("a lost acknowledgement and already deleted rows reconcile without repeat writes", async () => {
  const store = device();
  const tab = store.start({ catalog: [a, b] });
  const edited = { ...a, notes: "Local" };
  tab.scheduleCollectionSync("catalog", null, [edited, c]);
  const browser = store.start();
  browser.hydrate("catalog", [{ ...edited, updatedAt: "new" }, { ...c, condition: "NM" }]);
  const events = [];
  await browser.replay({ catalog: recorder(events) });
  assert.deepEqual(events, []);
  assert.deepEqual(store.read(), []);
});

test("conflicting edits, deletes and reused IDs retain both versions across retries", async () => {
  const store = device();
  const browser = store.start({ catalog: [a, b] });
  const edited = { ...a, name: "Offline" };
  browser.scheduleCollectionSync("catalog", null, [edited, c]);
  const changed = { ...b, status: "sold" };
  const reused = { ...c, name: "Different card" };
  browser.hydrate("catalog", [changed, reused]);
  const events = [];
  await browser.replay({ catalog: recorder(events) });
  assert.deepEqual(events, []);
  assert.equal(browser.status().syncConflicts.length, 3);
  const again = store.start({ catalog: browser.rows("catalog") });
  assert.deepEqual(again.status().syncConflicts.find((entry) => entry.id === a.id).local, edited);
  assert.equal(again.status().syncConflicts.find((entry) => entry.id === a.id).server, null);
  again.acceptServer("catalog", a.id);
  again.acceptServer("catalog", b.id);
  again.acceptServer("catalog", c.id);
  assert.deepEqual(again.rows("catalog"), [changed, reused]);
  assert.equal(again.status().pendingCount, 0);
});

test("a pending timer survives reload, and a failed write cannot clear another record's progress", async () => {
  const store = device();
  const tab = store.start();
  tab.scheduleCollectionSync("catalog", recorder([]), [a, b], 10000);
  tab.clearTimers();
  const restart = store.start();
  restart.hydrate("catalog", []);
  const status = await restart.replay({ catalog: {
    create: async (row) => {
      if (row.id === b.id) throw new Error("Not connected");
      return row;
    },
  } });
  assert.equal(status.pendingCount, 1);
  assert.deepEqual(store.read().map((entry) => entry.id), [b.id]);
  const again = store.start();
  again.hydrate("catalog", [a]);
  const events = [];
  await again.replay({ catalog: recorder(events) });
  assert.deepEqual(events, [["create", b.id]]);
});

test("acknowledging a prior in-flight create does not discard its subsequent edit", async () => {
  const store = device();
  const tab = store.start();
  const events = [];
  const api = recorder(events);
  const edited = { ...a, notes: "new" };
  api.create = async (row) => {
    tab.scheduleCollectionSync("catalog", api, [edited]);
    return row;
  };
  tab.scheduleCollectionSync("catalog", api, [a]);
  await tab.flushSync();
  assert.deepEqual(events, [["update", a.id]]);
  assert.deepEqual(store.read(), []);
});

test("stale tabs preserve other IDs and refuse to overwrite the same pending row", async () => {
  const store = device();
  const first = store.start();
  const other = store.start();
  first.scheduleCollectionSync("catalog", null, [a]);
  other.scheduleCollectionSync("catalog", null, [b]);
  assert.deepEqual(store.read().map((entry) => entry.id), ["a", "b"]);
  const events = [];
  other.scheduleCollectionSync("catalog", recorder(events), [b, { ...a, name: "Changed elsewhere" }]);
  const status = await other.flushSync();
  assert.equal(status.storageError, true);
  assert.deepEqual(store.read().find((entry) => entry.id === a.id).local, a);
  assert.deepEqual(events, []);
});

test("missing photos keep offline scans pending until photo and card writes succeed", async () => {
  const browser = device().start();
  const events = [];
  browser.scheduleCollectionSync("catalog", null, [a]);
  const api = recorder(events);
  api.prepareCreate = async () => { throw new Error("missing photo"); };
  await browser.replay({ catalog: api });
  assert.equal(browser.status().pendingCount, 1);
  assert.deepEqual(events, []);
  api.prepareCreate = async (row) => events.push(["upload", row.id]);
  await browser.replay({ catalog: api });
  assert.deepEqual(events, [["upload", "a"], ["create", "a"]]);
});

test("offline sale replays after its new card via the atomic endpoint against real SQLite", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-replay-" });
  const request = async (path, body) => {
    const response = await fetch(baseUrl + "/api/" + path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : {});
    assert.ok(response.ok, `${path} returned ${response.status}`);
    return response.json();
  };
  const store = device();
  const tab = store.start({ manualSales: [] });
  tab.scheduleCollectionSync("catalog", null, [a]);
  const sale = { id: "s1", orderId: "o1", cardId: a.id, salePrice: 40, platform: "ebay", date: "2026-06-04T00:00:00.000Z" };
  const order = { id: "o1", saleId: sale.id };
  queueSale(tab, { sale, order });
  const browser = store.start({ manualSales: [] });
  browser.hydrate("catalog", []);
  const preview = withPendingSales({ sales: [], orders: [], catalog: [a], listings: [] }, browser.pendingRows("manualSales"));
  assert.equal(preview.catalog[0].status, "sold");
  assert.equal(browser.rows("catalog")[0].status, undefined);
  let saved;
  const apis = {
    catalog: { create: (row) => request("items", row) },
    manualSales: saleReplay(browser, { recordManual: ({ sale }) => request("sales/manual", sale) }, (rows) => { saved = rows; }),
  };
  const status = await browser.replay(apis);
  assert.equal(status.pendingCount, 0);
  assert.equal(saved.catalog[0].status, "sold");
  assert.equal(saved.orders[0].saleId, sale.id);
  await browser.replay(apis);
  assert.equal((await request("sales")).length, 1);
  assert.equal((await request("orders")).length, 1);
  assert.deepEqual(store.read(), []);
});

test("bootstrap rejects malformed reads, and an intentionally emptied server stays empty", async () => {
  const cache = new Map();
  globalThis.localStorage = { getItem: (k) => cache.get(k), setItem: (k, v) => cache.set(k, v) };
  const apis = Object.fromEntries(["items", "sales", "orders", "listings", "trades", "watchlist", "gradings", "purchases"]
    .map((key) => [key, { list: async () => [] }]));
  apis.settings = { get: async () => ({}) };
  let visible;
  const args = {
    apis, checkBackend: async () => true, migrate: () => assert.fail("unexpected migration"),
    hydrate: (state) => { visible = state; cache.set("cv8_catalog", JSON.stringify({ data: state.catalog })); },
  };
  apis.items.list = async () => [a];
  await loadInitialData(args);
  apis.items.list = async () => ({});
  await assert.rejects(loadInitialData(args), /Invalid catalog/);
  assert.deepEqual(visible.catalog, [a]);
  apis.items.list = async () => [];
  await loadInitialData(args);
  assert.deepEqual(visible.catalog, []);
});

test("a conflicting card blocks its dependent offline draft", async () => {
  const browser = device().start();
  browser.scheduleCollectionSync("catalog", null, [a]);
  browser.scheduleCollectionSync("listings", null, [{ id: "draft", cardId: a.id }]);
  browser.hydrate("catalog", [{ id: a.id, name: "Unrelated existing card" }]);
  browser.hydrate("listings", []);
  const events = [];
  const status = await browser.replay({ catalog: recorder(events), listings: recorder(events) });
  assert.equal(status.pendingCount, 2);
  assert.equal(status.syncConflicts.length, 2);
  browser.acceptServer("catalog", a.id);
  browser.hydrate("listings", []);
  await browser.replay({ listings: recorder(events) });
  assert.deepEqual(events, []);
  assert.equal(browser.status().syncConflicts[0].id, "draft");
});

test("an offline sale is never confirmed to the UI if it could not be persisted", () => {
  const engine = createSyncEngine({ snapshot: { manualSales: [] }, savePending: () => false });
  assert.throws(() => queueSale(engine, {
    sale: { id: "sale", cardId: a.id, orderId: "order" },
    order: { id: "order", saleId: "sale" },
  }), /Cannot save/);
  assert.deepEqual(engine.pendingRows("manualSales"), []);
});

test("first empty server migrates two local cards and photos before replaying a queued sale and new scan", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-first-connect-" });
  const request = async (path, body) => {
    const response = await fetch(baseUrl + "/api/" + path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : {});
    assert.ok(response.ok, `${path} returned ${response.status}`);
    return response.json();
  };
  const cache = new Map();
  globalThis.localStorage = { getItem: (k) => cache.get(k), setItem: (k, v) => cache.set(k, v) };
  const legacy = [a, b].map((card) => ({ ...card, frontImgId: card.id + "_front" }));
  const scan = { ...c, frontImgId: "c_front" };
  cache.set("cv8_catalog", JSON.stringify({ v: 1, data: [...legacy, scan] }));
  const tab = createSyncEngine({ snapshot: { catalog: legacy, manualSales: [] }, ...createPendingStore() });
  tab.scheduleCollectionSync("catalog", null, [...legacy, scan]);
  queueSale(tab, {
    sale: { id: "sale", orderId: "order", cardId: a.id, salePrice: 29, platform: "ebay", date: "2026-06-04T00:00:00.000Z" },
    order: { id: "order", saleId: "sale" },
  });
  const browser = createSyncEngine({ snapshot: { catalog: [...legacy, scan], manualSales: [] }, ...createPendingStore() });
  const apis = Object.fromEntries(["items", "sales", "orders", "listings", "trades", "watchlist", "gradings", "purchases"]
    .map((key) => [key, { list: () => request(key) }]));
  apis.settings = { get: () => request("settings") };
  const photos = [];
  apis.catalog = {
    prepareCreate: async (card) => {
      photos.push(card.frontImgId);
      await request("images/" + card.frontImgId, {
        dataUrl: "data:image/jpeg;base64," + btoa(card.name), onlyIfMissing: true,
      });
    },
    create: (row) => request("items", row),
  };
  const result = await loadInitialData({
    apis, checkBackend: async () => true, getPending: browser.pending,
    migrate: async (data) => {
      assert.deepEqual(data.catalog, legacy);
      assert.deepEqual(photos, ["a_front", "b_front"]);
      return request("migrate", { ...data, restoreEmpty: true });
    },
    hydrate: (snapshot) => browser.setSnapshot(snapshot),
  });
  assert.equal(result.useServer, true);
  const status = await browser.replay({
    catalog: apis.catalog,
    manualSales: saleReplay(browser, { recordManual: ({ sale }) => request("sales/manual", sale) },
      (patch) => Object.entries(patch).forEach(([key, rows]) => browser.hydrate(key, rows, { merge: true }))),
  });
  assert.equal(status.pendingCount, 0);
  assert.deepEqual(photos, ["a_front", "b_front", "c_front"]);
  assert.deepEqual((await request("items")).map((row) => [row.id, row.status]).sort(),
    [["a", "sold"], ["b", "inventory"], ["c", "inventory"]]);
  assert.equal((await request("sales")).length, 1);
  assert.equal((await request("orders")).length, 1);
  for (const card of [...legacy, scan]) {
    const response = await fetch(baseUrl + "/api/images/" + card.frontImgId);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), card.name);
  }
});

test("reverting an in-flight edit survives a restart after the first request committed", async () => {
  const store = device();
  const original = { ...a, costBasis: 12 };
  const edited = { ...a, costBasis: 30 };
  const tab = store.start({ catalog: [original] });
  let restarted;
  tab.scheduleCollectionSync("catalog", {
    update: async () => {
      tab.scheduleCollectionSync("catalog", null, [original]);
      restarted = store.start({ catalog: [original] });
      return edited;
    },
  }, [edited]);
  await tab.flushSync();
  const recovered = createSyncEngine({ pending: restarted.pending(), snapshot: { catalog: [original] } });
  assert.deepEqual(recovered.hydrate("catalog", [edited]), [original]);
  const calls = [];
  await recovered.replay({ catalog: { update: async (_id, row) => calls.push(row.costBasis) } });
  assert.deepEqual(calls, [12]);
  assert.equal(recovered.status().pendingCount, 0);
});

test("offline sale tracking length matches the server and validation failures allow explicit review", async () => {
  const base = { id: "sale", cardId: a.id, orderId: "order" };
  const order = { id: "order", saleId: "sale" };
  for (const code of [400, 422]) {
    const engine = createSyncEngine({ snapshot: { manualSales: [], catalog: [a] } });
    assert.throws(() => queueSale(engine, { sale: { ...base, trackingNumber: "z".repeat(121) }, order }), /120/);
    assert.equal(engine.status().pendingCount, 0);
    queueSale(engine, { sale: { ...base, trackingNumber: " " + "z".repeat(120) + " " }, order });
    const sales = { recordManual: async () => { throw Object.assign(new Error("Invalid sale"), { status: code }); } };
    const result = await engine.replay({ manualSales: saleReplay(engine, sales, () => assert.fail()) });
    assert.equal(result.syncConflicts.length, 1);
    assert.equal(result.syncConflicts[0].server.reason, "Invalid sale");
    engine.acceptServer("manualSales", "sale");
    assert.equal(engine.status().pendingCount, 0);
  }
});

test("a rejected collection update remains reviewable after a server refresh", async () => {
  const engine = createSyncEngine({ snapshot: { catalog: [a] } });
  const edited = { ...a, costBasis: -20 };
  engine.scheduleCollectionSync("catalog", {
    update: async () => { throw Object.assign(new Error("Invalid cost"), { status: 422 }); },
  }, [edited]);
  await engine.flushSync();
  engine.hydrate("catalog", [a]);
  const [conflict] = engine.status().syncConflicts;
  assert.equal(conflict.validationError, "Invalid cost");
  assert.deepEqual(conflict.local, edited);
  assert.deepEqual(conflict.server, a);
  assert.deepEqual(engine.acceptServer("catalog", a.id), [a]);
});
