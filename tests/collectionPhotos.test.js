import test from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";
import { collectBackupImages, loadCardPhoto, restorePhotos, validateRestore } from "../src/lib/collectionPhotos.js";
import { createBackupPayload, missingBackupRecords, normalizeBackupState } from "../src/lib/backupState.js";

const photo = "data:image/png;base64,AQID";
const catalog = [{ id: "rookie", name: "Rookie", frontImgId: "front", backImgId: "back" }];
const fixture = (overrides = {}) => createBackupPayload(normalizeBackupState({
  catalog, images: { front: photo, back: photo }, ...overrides,
}));
const read = async () => new Blob([Uint8Array.of(1, 2, 3)], { type: "image/png" });

test("backup and catalog read local photos first and recover missing server photos once", async () => {
  const calls = [];
  const api = { read(id) { calls.push(id); return read(); } };
  assert.equal(await loadCardPhoto("front", async () => photo, api), photo);
  assert.deepEqual(await collectBackupImages([...catalog, ...catalog], { front: photo }, api), fixture().images);
  assert.deepEqual(calls, ["back"]);
  await assert.rejects(collectBackupImages(catalog, {}, null), /Missing/);
  await assert.rejects(collectBackupImages(catalog, {}, { read: async () => { throw new Error(); } }), /Could not back up/);
});

test("incomplete records and invalid photo references cannot start restore", () => {
  validateRestore(fixture());
  assert.throws(() => validateRestore({ _cardvaultBackup: true }), /catalog/);
  assert.throws(() => validateRestore(fixture({ catalog: [...catalog, ...catalog] })), /catalog/);
  assert.throws(() => validateRestore(fixture({ images: { front: photo } })), /back/);
  assert.throws(() => validateRestore(fixture({ images: { front: photo, back: "not an image" } })), /back/);
});

test("mismatched local or remote bytes stop a restore", async () => {
  const other = "data:image/png;base64,AAEC";
  const data = fixture();
  await assert.rejects(restorePhotos(data, null, assert.fail, async () => other), /different device photo/);
  const api = { upload: async () => {}, read: async () => new Blob(["bad"], { type: "image/png" }) };
  await assert.rejects(restorePhotos(data, api, assert.fail, async () => null), /verify server/);
  await assert.rejects(restorePhotos(data, null, async () => {}, async () => null), /verify local/);
});

test("restoring missing records preserves newer inventory and refuses partial sale graphs", () => {
  const current = { catalog: [{ id: "rookie", status: "sold" }], listings: [], orders: [], sales: [] };
  const records = fixture({ catalog: [...catalog, { id: "new" }] });
  assert.deepEqual(missingBackupRecords(records, current).catalog, [{ id: "new" }]);
  assert.throws(() => missingBackupRecords({ ...records, sales: [{ id: "sale", cardId: "rookie" }] }, current), /overlap/);
});

test("image restoration checks actual server bytes and cannot replace a different photo", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-recovery-" });
  const send = (id, dataUrl, options) => fetch(baseUrl + "/api/images/" + id, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dataUrl, ...options }),
  });
  const api = {
    upload: async (...args) => assert.ok((await send(...args)).ok),
    read: async (id) => {
      const response = await fetch(baseUrl + "/api/images/" + id);
      assert.equal(response.status, 200);
      return response.blob();
    },
  };
  const local = {};
  const restore = () => restorePhotos(fixture(), api, async (images) => Object.assign(local, images), async (id) => local[id]);
  await restore();
  await restore();
  assert.deepEqual(local, fixture().images);
  assert.equal((await send("front", "data:image/png;base64,AAEC", { onlyIfMissing: true })).status, 409);
  assert.equal(await loadCardPhoto("front", async () => null, api), photo);
});

test("collection restore is atomic across duplicate IDs, links and rows added concurrently", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-restore-" });
  const migrate = (data) => fetch(baseUrl + "/api/migrate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const rows = async (path) => {
    const result = await fetch(baseUrl + "/api/" + path);
    assert.equal(result.status, 200);
    return result.json();
  };
  const payload = { ...fixture({
    sales: [{ id: "sale", cardId: "rookie", salePrice: 20, orderId: "order", trackingNumber: "tracked" }],
    orders: [{ id: "order", saleId: "sale", itemId: "rookie", platform: "ebay" }],
  }), restoreEmpty: true };
  assert.equal((await migrate({ ...payload, catalog: [...catalog, ...catalog] })).status, 500);
  assert.deepEqual(await rows("items"), []);
  assert.equal((await migrate(payload)).status, 200);
  assert.equal((await rows("sales"))[0].orderId, "order");
  assert.equal((await rows("orders"))[0].trackingNumber, "tracked");
  assert.equal((await migrate(payload)).status, 500);
  const merge = { ...fixture(), restoreMissing: true };
  const second = { id: "second", name: "Second" };
  assert.equal((await migrate({ ...merge, catalog: [second, ...catalog] })).status, 500);
  assert.deepEqual((await rows("items")).map((item) => item.id), ["rookie"]);
  assert.equal((await migrate({ ...merge, catalog: [second] })).status, 200);
  assert.equal((await rows("items")).length, 2);
});
