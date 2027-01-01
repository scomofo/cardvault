import test from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";
import { newDraftEntry, buildDraftPayload, migrateDraftSession } from "../src/lib/batchDraft.js";
import { createBatchDraftStore } from "../src/lib/batchDraftStore.js";
import { saveDraftSelection } from "../src/lib/batchDraftSave.js";
import { groupPayload, groupedDraftCsv, photoPairs, shareIntake, sharedSnapshot, resumeIntake, switchBatch } from "../src/lib/batchIntake.js";

const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

function card(id, metadata) {
  return {
    ...newDraftEntry({ id, card: { name: "Star", year: "2021", number: "37", set: "Set", condition: "good", ...metadata } }),
    frontImgId: "img_" + id + "_front", backImgId: "img_" + id + "_back",
    price: "20", shippingCost: "3", identityConfirmed: true, conditionConfirmed: true, selected: true,
  };
}
async function server(t) {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-intake-" });
  const request = async (path, body) => {
    const response = await fetch(baseUrl + "/api/" + path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : {});
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
    return value;
  };
  const images = {
    upload: (id, dataUrl, options) => request("images/" + id, { dataUrl, ...options }),
    read: async (id) => (await fetch(baseUrl + "/api/images/" + id)).blob(),
  };
  return { request, images, upload: async (entries) => {
    for (const entry of entries) {
      await images.upload(entry.frontImgId, photo);
      await images.upload(entry.backImgId, photo);
    }
  } };
}

test("a mixed ten-card intake keeps seven and drafts three, preserving unknown costs and inspection state", async (t) => {
  const { request, upload } = await server(t);
  const keep = Array.from({ length: 7 }, (_, i) => ({
    ...card("keep" + i, i ? {} : { costBasis: 0, serialNumber: "11/25", binder: "A" }),
    frontImgId: null, backImgId: null, price: "", shippingCost: "", conditionConfirmed: false, disposition: "keep",
  }));
  const sell = [card("sell1", { notes: "Private source" }), card("sell2"), card("sell3")];
  await upload(sell);
  const entries = [...keep, ...sell];
  const persist = (body) => request(body.draft ? "listings/draft" : "batch/cards", body);
  const result = await saveDraftSelection({ entries, batchId: "abc", feeRate: .1, persist, onSaved() {}, onError(_, err) { throw err; } });
  assert.equal(result.savedIds.length, 10);
  assert.equal((await persist(buildDraftPayload(keep[0], "abc"))).reused, true);
  await assert.rejects(persist(buildDraftPayload({ ...keep[0], storageLocation: "Changed" }, "abc")), { status: 409 });
  await assert.rejects(persist(buildDraftPayload({ ...sell[0], price: "123" }, "abc")), { status: 409 });
  const inventory = await request("items"), drafts = await request("listings");
  assert.equal(inventory.length, 10);
  assert.equal(inventory.filter((item) => item.listingStatus === "not_listed").length, 7);
  assert.equal(drafts.length, 3);
  assert.ok(drafts.every((draft) => !draft.externalListingId && draft.status === "draft" && !draft.listingDescription.includes("Private source")));
  const zero = inventory.find((item) => item.id === "keep0");
  assert.equal(zero.costBasisKnown, true);
  assert.equal(zero.conditionKnown, false);
  assert.equal(zero.serialNumber, "11/25");
  assert.equal(zero.binder, "A");
  assert.equal(inventory.find((item) => item.id === "keep1").costBasisKnown, false);
});

async function device(session, { images, request }) {
  const api = { share: (payload) => request("batch/shared", payload), resume: (id) => request("batch/shared/" + id) };
  const store = createBatchDraftStore({ load: async () => session, save: async () => {} });
  await store.init();
  const photos = new Map();
  return { store, api, images, photos, load: (id) => photos.get(id), save: (id, value) => photos.set(id, value) };
}

test("device transfer restores both photos, parks unsynced work, recovers retries and rejects stale edits or saves", async (t) => {
  const service = await server(t);
  const row = card("device");
  const session = { ...migrateDraftSession(), entries: [row], groupFields: { cards: { title: "Unfinished", price: "27" } } };
  const a = await device(session, service);
  const b = await device({ ...migrateDraftSession(), entries: [card("local")] }, service);
  const first = { session: sharedSnapshot(session), expectedVersion: 0 };
  await assert.rejects(a.api.share(first), { status: 409 });
  a.photos.set(row.frontImgId, photo);
  a.photos.set(row.backImgId, photo);
  await shareIntake(a);
  assert.equal((await a.api.share(first)).version, 1);
  await assert.rejects(service.images.upload(row.backImgId, "data:image/png;base64,Yg=="), { status: 409 });
  assert.equal((await service.request("batch/shared"))[0].count, 1);
  b.photos.set(row.backImgId, "different");
  await assert.rejects(resumeIntake(session.id, b), /different local photo/);
  assert.equal(b.store.getSnapshot().session.entries[0].id, "local");
  b.photos.delete(row.backImgId);
  const restored = await resumeIntake(session.id, b);
  assert.deepEqual(restored.entries, [row]);
  assert.deepEqual(restored.groupFields, session.groupFields);
  assert.equal(restored.parked[0].entries[0].id, "local");
  for (const id of [row.frontImgId, row.backImgId]) assert.equal(b.photos.get(id), photo);
  await b.store.mutate((value) => ({ ...value, entries: [{ ...row, price: "15" }] }));
  await shareIntake(b);
  await a.store.mutate((value) => ({ ...value, entries: [{ ...row, price: "99" }] }));
  await assert.rejects(shareIntake(a), { status: 409 });
  await assert.rejects(service.request("listings/draft", { ...buildDraftPayload(row, session.id), sharedVersion: 1 }), { status: 409 });
  const newest = await resumeIntake(session.id, a);
  assert.equal(newest.entries[0].price, "15");
  assert.equal(newest.parked[0].entries[0].price, "99");
  assert.equal(switchBatch(newest, newest.parked[0], 0).entries[0].price, "99");
  assert.deepEqual(await service.request("items"), []);
});

function group(kind, cards) {
  const group = { id: kind, kind, members: cards.map((entry) => entry.id) };
  const entries = cards.map((entry) => ({ ...entry, disposition: "lot", groupHold: group, price: "", shippingCost: "" }));
  return groupPayload({ id: "stack", entries }, group,
    { title: "=formula()", description: 'Line 1\n"Line 2"', price: "42.01", shipping: "5", confirmed: true });
}

test("quantity validation rolls back every copy, then holds matching inventory through an exact partial sale and release", async (t) => {
  const { request, upload } = await server(t);
  const rows = [card("a"), card("b", { costBasis: 5 }), card("c")];
  await upload(rows);
  for (const overrides of [{ number: "38" }, { grade: "9", gradingCompany: "PSA" }, { serialNumber: "7/100" }]) {
    await assert.rejects(request("batch/groups", group("quantity", [rows[0], card("b", overrides)])), /Quantity/);
    assert.deepEqual(await request("items"), []);
  }
  const body = group("quantity", rows);
  const draft = await request("batch/groups", body);
  assert.equal(draft.quantity, 3);
  assert.equal((await request("batch/groups", body)).reused, true);
  assert.ok(draft.items.every((row) => row.listingStatus === "group_draft"));
  const prefix = "batch/groups/quantity/";
  await assert.rejects(request("listings/draft", { ...buildDraftPayload(rows[0], "stack"), source: "inventory" }), { status: 409 });
  await assert.rejects(request("sales/manual", { id: "single", orderId: "single", cardId: "a", date: new Date().toISOString(), platform: "local", salePrice: 100 }), /group/i);
  const paid = { orderId: "invoice", itemIds: ["a", "b"], confirmed: true, price: 40.01, fees: 2, shipping: 5 };
  const receipt = await request(prefix + "sale", paid);
  assert.equal(receipt.sales.length, 2);
  assert.equal(receipt.items.filter((item) => item.status === "sold").length, 2);
  assert.equal(receipt.order.paymentStatus, "paid");
  assert.equal(receipt.order.settledPayout, 43.01);
  assert.equal(receipt.sales.find((sale) => sale.cardId === "a").netProfit, null);
  assert.ok(receipt.sales.find((sale) => sale.cardId === "b").netProfit > 0);
  assert.equal((await request(prefix + "sale", paid)).reused, true);
  await assert.rejects(request(prefix + "sale", { ...paid, fees: 1 }), { status: 409 });
  await assert.rejects(request(prefix + "sale", { ...paid, orderId: "stale" }), { status: 409 });
  const last = await request("batch/groups/quantity");
  assert.equal(last.quantity, 1);
  assert.equal(last.items[0].id, "c");
  await assert.rejects(request(prefix + "release", { confirmed: true, count: 3 }), { status: 409 });
  assert.equal((await request(prefix + "release", { confirmed: true, count: 1 })).items[0].listingStatus, "not_listed");
  assert.deepEqual(await request("batch/groups"), []);
  assert.equal((await request("sales")).length, 2);
});

test("one guarded lot export retains both physical IDs and one paid order survives simultaneous retries", async (t) => {
  const { request, upload, images } = await server(t);
  const rows = [card("first"), card("second", { name: "Different", number: "2" })];
  await upload(rows);
  const draft = await request("batch/groups", group("lot", rows));
  assert.equal(draft.quantity, 1);
  await assert.rejects(images.upload(rows[0].frontImgId, "data:image/png;base64,Yg=="), { status: 409 });
  const csv = groupedDraftCsv(draft);
  assert.ok(csv.includes("'=formula()"));
  assert.match(csv, /img_first_front.*img_second_back/);
  assert.doesNotMatch(csv, /costBasis/);
  assert.deepEqual(await request("listings"), []);
  const sale = { orderId: "paid1", itemIds: ["first", "second"], confirmed: true, price: 18.57, shipping: 0, fees: 1.42 };
  const pay = (body) => request("batch/groups/lot/sale", body);
  await assert.rejects(pay({ ...sale, itemIds: ["first"] }), /lot must sell together/);
  await assert.rejects(pay({ ...sale, confirmed: false }), /Confirm payment/);
  const results = await Promise.all([pay(sale), pay(sale)]);
  assert.equal(results.filter((result) => result.reused).length, 1);
  const { sales, order } = results[0];
  assert.equal(order.salePrice, 18.57);
  assert.ok(sales.every((s) => s.platform === "manual_lot" && s.orderId === order.id));
  for (const [key, total] of [["salePrice", 1857], ["fees", 142], ["payoutAmount", 1715]]) {
    assert.equal(sales.reduce((sum, s) => sum + Math.round(100 * s[key]), 0), total);
  }
  assert.deepEqual(await request("batch/groups"), []);
  assert.equal((await request("orders")).length, 1);
  assert.equal((await request("sales")).length, 2);
});

test("paired import keeps front and back together through selection and concurrent keep and sell writes", async (t) => {
  const { request, images } = await server(t);
  const files = Array.from({ length: 8 }, (_, i) => ({ name: "frame.png", type: "image/png", size: 1, id: "frame" + i }));
  assert.throws(() => photoPairs(files.slice(1), true), /even number/);
  assert.throws(() => photoPairs([...files, { size: 0 }], false), /JPEG/);
  assert.ok(photoPairs(files, false).every((item) => !item.back));
  const entries = photoPairs(files, true).map(({ front, back }, index) => ({
    ...card("card" + index), disposition: index % 2 ? "keep" : "sell", selected: index !== 1,
    frontImgId: front.id, backImgId: back.id,
  }));
  const result = await saveDraftSelection({
    entries, batchId: "pairs", feeRate: .1,
    async persist(payload) {
      const { frontImgId, backImgId } = payload.item;
      await Promise.all([images.upload(backImgId, photo), images.upload(frontImgId, photo)]);
      return request(payload.draft ? "listings/draft" : "batch/cards", payload);
    },
    onSaved() {}, onError(_, error) { throw error; },
  });
  assert.deepEqual(result.savedIds, ["card0", "card2", "card3"]);
  assert.deepEqual((await request("items")).map((item) => [item.id, item.frontImgId, item.backImgId]).sort(), [
    ["card0", "frame0", "frame1"], ["card2", "frame4", "frame5"], ["card3", "frame6", "frame7"],
  ]);
});
