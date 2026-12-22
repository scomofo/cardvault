import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { startTestServer } from "./helpers/testServer.js";
import { buildManualSaleFulfillment, hydrateManualSale } from "../src/lib/salesViewState.js";
import { salesAPI } from "../src/lib/api.js";

async function request(baseUrl, path, body, expected = 200, method = body ? "POST" : "GET") {
  const response = await fetch(baseUrl + "/api" + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(response.status, expected, path);
  return response.json();
}

async function setup(t, listed = true) {
  const { baseUrl, dbPath } = await startTestServer(t, { dirPrefix: "cardvault-manual-sale-" });
  const db = new Database(dbPath);
  t.after(() => db.close());
  const card = await request(baseUrl, "/items", {
    id: "card-1", name: "Card", set: "Series", costBasis: 15, listedOn: [], priceHistory: [],
  }, 201);
  const listing = { id: listed ? "listing-1" : null, cardId: card.id, cardName: card.name, platform: "ebay", startPrice: 50, shipping: 2, status: "active" };
  if (listed) await request(baseUrl, "/listings", listing, 201);
  let count = 0;
  const inputs = { idFactory: () => `manual-${++count}`, listing, card, feeRate: 0.1, salePrice: "50", trackingNumber: " TRK-1 " };
  return { db, baseUrl, inputs, attempt: buildManualSaleFulfillment(inputs) };
}

test("stale edits through either item write route cannot undo a completed sale", async (t) => {
  const { baseUrl, inputs, attempt } = await setup(t);
  const saved = await request(baseUrl, "/sales/manual", attempt.sale, 201);
  for (const [path, method] of [["/items", "POST"], ["/items/card-1", "PUT"]]) {
    await request(baseUrl, path, { ...inputs.card, notes: method }, 200, method);
    const card = await request(baseUrl, "/items/card-1");
    assert.equal(card.status, "sold");
    assert.equal(card.profitRealized, saved.sale.netProfit);
    assert.equal(card.soldAt, saved.item.soldAt);
    assert.equal(card.notes, method);
  }
});

test("a lost manual-sale response reuses both IDs, and fresh IDs cannot double-sell the same card", async (t) => {
  const { baseUrl, inputs, attempt } = await setup(t);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (path, options) => {
    if (path !== "/api/sales/manual") return originalFetch(path, options);
    const response = await originalFetch(baseUrl + path, options);
    if (++calls === 1) {
      assert.equal(response.status, 201);
      await response.body.cancel();
      throw new Error("Response lost after commit");
    }
    assert.equal(response.status, 200);
    return response;
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  await assert.rejects(salesAPI.recordManual(attempt), /Response lost after commit/);
  const retry = buildManualSaleFulfillment({ ...inputs, previousAttempt: attempt });
  assert.deepEqual(retry, attempt);
  const saved = await salesAPI.recordManual(retry);
  assert.equal(saved.sale.orderId, saved.order.id);
  assert.equal(saved.order.saleId, saved.sale.id);
  assert.equal(saved.sale.netProfit, 28);
  assert.equal(saved.item.profitRealized, 28);
  assert.equal(saved.item.status, "sold");
  assert.equal(saved.listing.status, "sold");
  assert.equal(saved.order.fulfillmentStatus, "pending");
  assert.equal(saved.order.shippedAt, null);
  assert.equal(saved.order.trackingNumber, "TRK-1");
  assert.equal(saved.sale.trackingNumber, "TRK-1");
  let hydrated;
  hydrateManualSale((data, options) => { hydrated = { data, options }; }, saved);
  assert.deepEqual(hydrated, {
    data: { sales: [saved.sale], orders: [saved.order], catalog: [saved.item], listings: [saved.listing] },
    options: { merge: true },
  });
  await request(baseUrl, "/sales/manual", { ...attempt.sale, salePrice: 49 }, 409);
  await request(baseUrl, "/sales/manual", { ...attempt.sale, orderId: "new-order" }, 409);
  const newAttempt = buildManualSaleFulfillment({ ...inputs, salePrice: 49, previousAttempt: attempt });
  assert.notEqual(newAttempt.sale.id, attempt.sale.id);
  await request(baseUrl, "/sales/manual", newAttempt.sale, 409);
  assert.deepEqual(await request(baseUrl, "/sales"), [saved.sale]);
  assert.deepEqual(await request(baseUrl, "/orders"), [saved.order]);
});

test("an order insert failure rolls back the manual sale and leaves the item and listing eligible for retry", async (t) => {
  const { baseUrl, db, attempt } = await setup(t);
  const before = await request(baseUrl, "/items");
  const listings = await request(baseUrl, "/listings");
  db.exec("CREATE TRIGGER reject_order BEFORE INSERT ON orders BEGIN SELECT RAISE(ABORT, 'simulated order write failure'); END");
  const error = await request(baseUrl, "/sales/manual", attempt.sale, 500);
  assert.match(error.error, /simulated order write failure/);
  assert.deepEqual(await request(baseUrl, "/sales"), []);
  assert.deepEqual(await request(baseUrl, "/orders"), []);
  assert.deepEqual(await request(baseUrl, "/items"), before);
  assert.deepEqual(await request(baseUrl, "/listings"), listings);
  db.exec("DROP TRIGGER reject_order");
  const results = await Promise.all([1, 2].map(() => fetch(baseUrl + "/api/sales/manual", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(attempt.sale),
  })));
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 201]);
  assert.equal((await request(baseUrl, "/sales")).length, 1);
  assert.equal((await request(baseUrl, "/orders")).length, 1);
});

test("a card sold without a listing retains tracking and only records dispatch on confirmation", async (t) => {
  const { baseUrl, attempt } = await setup(t, false);
  for (const invalid of [{ salePrice: -2 }, { fees: "bad" }, { trackingNumber: {} }, { orderId: "" }]) {
    await request(baseUrl, "/sales/manual", { ...attempt.sale, ...invalid }, 400);
  }
  await request(baseUrl, "/sales/manual", { ...attempt.sale, cardId: "missing" }, 404);
  const result = await request(baseUrl, "/sales/manual", { ...attempt.sale, netProfit: 800, costBasis: 0 }, 201);
  assert.equal(result.listing, null);
  assert.equal(result.sale.netProfit, 28);
  const path = `/orders/${result.order.id}/dispatch`;
  await request(baseUrl, path, {}, 409);
  const shipment = await request(baseUrl, path, { confirmed: true, shippingCost: 12, packagingCost: 0.75 });
  assert.equal(shipment.tracking_number, "TRK-1");
  assert.equal(shipment.status, "shipped");
  await request(baseUrl, path, { confirmed: true, shippingCost: 25 });
  const replay = await request(baseUrl, "/sales/manual", attempt.sale);
  assert.equal(replay.order.fulfillmentStatus, "shipped");
  assert.equal(replay.sale.shippingCost, 12);
  assert.equal(replay.sale.packagingCost, 0.75);
  assert.equal(replay.sale.netProfit, 17.25);
  assert.equal(replay.item.profitRealized, 17.25);
});

test("grouped marketplace orders resist stale writes and split actual costs once, down to the cent", async (t) => {
  const { baseUrl, db, attempt } = await setup(t);
  const { sale, order } = await request(baseUrl, "/sales/manual", attempt.sale, 201);
  // Simulate a marketplace update including another line and a payment hold.
  db.prepare("UPDATE orders SET external_order_id = 'provider-id', payment_status = 'awaiting_payment', sale_price = 100 WHERE id = ?").run(order.id);
  db.prepare("INSERT INTO user_items (id, name, status, sale_status, profit_realized) VALUES ('card-2','Second','sold','sold',30)").run();
  db.prepare("INSERT INTO sales (id, card_id, order_id, sale_price, net_profit) VALUES ('second','card-2',?,50,30)").run(order.id);
  for (const method of ["POST", "PUT"]) {
    const path = (key, id) => "/" + key + (method === "POST" ? "" : "/" + id);
    await request(baseUrl, path("orders", order.id), { ...order, saleId: null }, 200, method);
    await request(baseUrl, path("sales", "second"), { id: "second", orderId: null, cardId: "card-2", salePrice: 1 }, 200, method);
  }
  const [current] = await request(baseUrl, "/orders");
  assert.equal(current.paymentStatus, "awaiting_payment");
  assert.equal(current.saleId, sale.id);
  assert.equal(current.salePrice, 100);
  const dispatch = `/orders/${order.id}/dispatch`;
  await request(baseUrl, dispatch, { confirmed: true }, 409);
  db.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?").run(order.id);
  await request(baseUrl, dispatch, { confirmed: true, shippingCost: 10.01, packagingCost: 0.33, trackingNumber: "GROUP" });
  const sales = await request(baseUrl, "/sales");
  assert.equal(sales.length, 2);
  const cents = (key) => sales.reduce((sum, line) => sum + Math.round(100 * line[key]), 0);
  assert.equal(cents("shippingCost"), 1001);
  assert.equal(cents("packagingCost"), 33);
  assert.equal(cents("netProfit"), 4966);
  for (const line of sales) {
    assert.equal(line.orderId, order.id);
    assert.equal(line.trackingNumber, "GROUP");
    assert.equal((await request(baseUrl, "/items/" + line.cardId)).profitRealized, line.netProfit);
  }
});

test("a secondary card in an unpaid eBay order cannot be sold separately", async (t) => {
  const { db, baseUrl, attempt } = await setup(t);
  db.prepare("INSERT INTO orders (id,platform,external_order_id,payment_status) VALUES ('held','ebay','provider-id','awaiting_payment')").run();
  db.prepare("INSERT INTO ebay_order_lines (order_id,listing_id,item_id) VALUES ('held','listing-1','card-1')").run();
  await request(baseUrl, "/sales/manual", attempt.sale, 409);
  await request(baseUrl, "/sales/manual", { ...attempt.sale, listingId: null }, 409);
  assert.deepEqual(await request(baseUrl, "/sales"), []);
  assert.equal((await request(baseUrl, "/orders")).length, 1);
  assert.equal((await request(baseUrl, "/orders"))[0].paymentStatus, "awaiting_payment");
});
