import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initDB, run, get, all } from "../src/server/database.js";
import { syncMarketplaceListings } from "../src/server/services/marketplaces/syncService.js";
import { automateShipment } from "../src/server/services/automation/shippingAutomation.js";
import { confirmShipmentDispatch } from "../src/server/services/automation/dispatchShipment.js";
import { deriveSellerWorkflow } from "../src/lib/sellerWorkflow.js";
import { reviseListingOnMarketplace, endListingOnMarketplace } from "../src/server/services/marketplaces/publishService.js";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "cardvault-ebay-lifecycle-"));
  const path = process.env.CARDVAULT_DB_PATH, fetch = globalThis.fetch;
  process.env.CARDVAULT_DB_PATH = join(dir, "cv.sqlite");
  const db = initDB();
  t.after(async () => {
    globalThis.fetch = fetch;
    db.close();
    if (path === undefined) delete process.env.CARDVAULT_DB_PATH;
    else process.env.CARDVAULT_DB_PATH = path;
    await rm(dir, { recursive: true, force: true });
  });
  const state = { calls: [], orders: [], response: "<R><Ack>Success</Ack><ItemID>101</ItemID></R>" };
  globalThis.fetch = async (url, options) => {
    state.calls.push(options);
    if (String(url).includes("/order?")) return Response.json({ orders: state.orders });
    if (["ReviseItem", "EndItem"].includes(options.headers["X-EBAY-API-CALL-NAME"])) return new Response(state.response);
    throw new Error("Unexpected network request");
  };
  for (const [key, value] of Object.entries({ ebay_app_id: "test", ebay_cert_id: "test", ebay_ru_name: "test",
    ebay_access_token: "test", ebay_token_expires: new Date(Date.now() + 3600000).toISOString() })) {
    run("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)", [key, value]);
  }
  for (const id of ["101", "102"]) {
    run("INSERT INTO user_items(id,name,listing_status,status) VALUES (?, 'Test card','listed','listed')", ["item" + id]);
    run(`INSERT INTO listings(id,card_id,card_name,platform,format,start_price,shipping,status,publish_status,external_listing_id)
         VALUES (?,?,'Test card','ebay','fixed',30,0,'active','active',?)`, ["listing" + id, "item" + id, id]);
    run("INSERT INTO listing_channels(id,listing_id,marketplace,external_listing_id,status) VALUES (?,?,'ebay',?,'active')", ["channel" + id, "listing" + id, id]);
  }
  return state;
}

test("disconnecting eBay cannot end or revise a real listing locally", async (t) => {
  const state = await fixture(t);
  run("DELETE FROM settings WHERE key LIKE 'ebay_%'");
  await assert.rejects(endListingOnMarketplace("listing101", "ebay"), /reconnect/i);
  await assert.rejects(reviseListingOnMarketplace("listing101", "ebay", { startPrice: 42 }), /reconnect/i);
  assert.equal(state.calls.length, 0);
  assert.equal(get("SELECT status FROM user_items WHERE id='item101'").status, "listed");
  assert.deepEqual(get("SELECT status,start_price FROM listings WHERE id='listing101'"), { status: "active", start_price: 30 });
});

test("reprice updates only the requested price and persists it after eBay acknowledgement", async (t) => {
  const state = await fixture(t);
  const revise = () => reviseListingOnMarketplace("listing101", "ebay", { startPrice: 42.35 });
  state.response = "<R><ItemID>101</ItemID></R>";
  await assert.rejects(revise(), /acknowledgement/i);
  await assert.rejects(endListingOnMarketplace("listing101", "ebay"), /acknowledgement/i);
  assert.deepEqual(get("SELECT status,start_price FROM listings WHERE id='listing101'"), { status: "active", start_price: 30 });
  state.response = "<R><Ack>Success</Ack><ItemID>101</ItemID></R>";
  const channel = await revise();
  assert.equal(channel.status, "revised");
  assert.match(state.calls.at(-1).body, /<StartPrice>42\.35<\/StartPrice>/);
  assert.doesNotMatch(state.calls.at(-1).body, /ShippingDetails|ReturnPolicy/);
  assert.equal(get("SELECT start_price FROM listings WHERE id='listing101'").start_price, 42.35);
  await assert.rejects(reviseListingOnMarketplace("listing101", "ebay", { startPrice: -3 }), /price/i);
  assert.equal(state.calls.length, 3);
});

const sync = (id = "101") => syncMarketplaceListings("ebay", "listing" + id);
const line = (id, amount) => ({ lineItemId: "line" + id, legacyItemId: id, total: { value: String(amount) } });
const providerOrder = (overrides = {}) => ({
  orderId: "order-1", orderPaymentStatus: "PAID", cancelStatus: { cancelState: "NONE_REQUESTED" },
  lineItems: [line("101", 30)], ...overrides,
});

async function assertHeld(order) {
  assert.equal(deriveSellerWorkflow({ orders: [order] }).ship.length, 0);
  await assert.rejects(automateShipment(order.id), /payment/i);
  assert.throws(() => confirmShipmentDispatch(order.id, { confirmed: true }), /payment/i);
  assert.equal(get("SELECT COUNT(*) AS n FROM shipments").n, 0);
}

test("eBay payment holds survive sync and block both shipping actions until explicitly paid", async (t) => {
  const state = await fixture(t);
  for (const orderPaymentStatus of ["PENDING", "FAILED", undefined]) {
    state.orders = [providerOrder({ orderPaymentStatus })];
    await sync();
    const order = get("SELECT * FROM orders");
    assert.equal(order.payment_status, "awaiting_payment");
    await assertHeld(order);
    assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 0);
  }
  state.orders = [providerOrder()];
  await sync();
  assert.equal(get("SELECT COUNT(*) AS n FROM orders WHERE payment_status='paid'").n, 1);
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 1);
  state.orders = [providerOrder({ orderPaymentStatus: "FULLY_REFUNDED" })];
  await sync();
  const order = get("SELECT * FROM orders");
  assert.equal(order.payment_status, "refunded");
  await assertHeld(order);
  state.orders = [];
  await sync();
  assert.equal(get("SELECT payment_status FROM orders").payment_status, "refunded");
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 1, "a refund preserves booked history");
});

test("eBay cancellations and partial refunds never become new paid sales", async (t) => {
  const state = await fixture(t);
  state.orders = [providerOrder({ cancelStatus: { cancelState: "CANCELED" } }),
    providerOrder({ orderId: "order-2", orderPaymentStatus: "PARTIALLY_REFUNDED", lineItems: [line("102", 20)] })];
  await sync();
  await sync("102");
  const orders = all("SELECT * FROM orders ORDER BY external_order_id");
  assert.deepEqual(orders.map((o) => o.payment_status), ["cancelled", "refunded"]);
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 0);
  for (const order of orders) await assertHeld(order);
});

test("syncing either eBay line books one complete parcel and one conserved payout across retries", async (t) => {
  const state = await fixture(t);
  const order = providerOrder({ lineItems: [line("101", 30), line("102", 20)],
    pricingSummary: { deliveryCost: { value: "5" }, tax: { value: "2.03" } },
    paymentSummary: { totalDueSeller: { value: "45.01" } } });
  state.orders = [order];
  await sync();
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 2);
  order.lineItems.reverse();
  await sync("102");
  await sync();
  const orders = all("SELECT * FROM orders");
  assert.equal(orders.length, 1);
  assert.equal(deriveSellerWorkflow({ orders }).ship.length, 1);
  assert.equal(orders[0].sale_price, 50);
  assert.equal(orders[0].shipping_charge, 5);
  const sales = all("SELECT * FROM sales ORDER BY listing_id");
  assert.deepEqual(sales.map((s) => s.order_id), [orders[0].id, orders[0].id]);
  assert.deepEqual(sales.map((s) => s.payout_amount), [27.01, 18]);
  assert.deepEqual(sales.map((s) => s.tax_collected), [1.22, 0.81]);
  assert.equal(get("SELECT COUNT(*) AS n FROM user_items WHERE status='sold'").n, 2);
  order.cancelStatus = { cancelState: "CANCELED" };
  await sync("102");
  assert.equal(get("SELECT payment_status FROM orders").payment_status, "cancelled");
  await assertHeld(get("SELECT * FROM orders"));
});

test("unmatched eBay lines or duplicate legacy order rows block fulfillment", async (t) => {
  const state = await fixture(t);
  state.orders = [providerOrder({ lineItems: [line("101", 30), line("999", 12)] })];
  await sync();
  const held = get("SELECT * FROM orders");
  assert.equal(held.payment_status, "needs_review");
  await assertHeld(held);
  state.orders = [providerOrder()];
  run("INSERT INTO orders (id,listing_id,platform,external_order_id,payment_status) VALUES ('legacy','listing101','ebay','order-1','paid')");
  await sync();
  assert.equal(get("SELECT COUNT(*) AS n FROM orders WHERE payment_status='needs_review'").n, 2);
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 0);
});

test("grouped dispatch costs and tracking survive a later eBay order sync", async (t) => {
  const state = await fixture(t);
  state.orders = [providerOrder({ lineItems: [line("101", 30), line("102", 20)],
    paymentSummary: { totalDueSeller: { value: "45.01" } } })];
  await sync("102");
  const order = get("SELECT * FROM orders");
  confirmShipmentDispatch(order.id, { confirmed: true, shippingCost: 4.02, packagingCost: 1, trackingNumber: "parcel" });
  const amounts = () => all("SELECT id,shipping_cost,packaging_cost,tracking_number,net_profit FROM sales ORDER BY id");
  const shipped = amounts();
  const total = (key) => Math.round(shipped.reduce((sum, s) => sum + s[key], 0) * 100);
  assert.equal(total("shipping_cost"), 402);
  assert.equal(total("packaging_cost"), 100);
  assert.equal(total("net_profit"), 3999);
  await sync();
  assert.deepEqual(amounts(), shipped);
  assert.equal(get("SELECT fulfillment_status FROM orders").fulfillment_status, "shipped");
  assert.equal(get("SELECT COUNT(*) AS n FROM shipments").n, 1);
});

test("cancellation requests, refund evidence and previous fulfillment block new shipping", async (t) => {
  const state = await fixture(t);
  for (const extra of [{ cancelStatus: { cancelState: "CANCEL_REQUESTED" } },
    { paymentSummary: { refunds: [{ amount: { value: "5" } }] } }, { orderFulfillmentStatus: "FULFILLED" }]) {
    state.orders = [providerOrder(extra)];
    await sync();
    const order = get("SELECT * FROM orders");
    assert.equal(order.payment_status, "needs_review");
    await assertHeld(order);
  }
});

test("pending orders reserve all matched cards before there are any paid sales", async (t) => {
  const state = await fixture(t);
  const remote = providerOrder({ orderPaymentStatus: "PENDING", lineItems: [line("101", 30), line("102", 20)] });
  state.orders = [remote];
  await sync("102");
  const order = get("SELECT * FROM orders");
  const members = () => all("SELECT item_id FROM ebay_order_lines WHERE order_id=? ORDER BY item_id", [order.id]).map((r) => r.item_id);
  assert.deepEqual(members(), ["item101", "item102"]);
  assert.equal(get("SELECT COUNT(*) AS n FROM sales").n, 0);
  await assertHeld(order);
  remote.orderPaymentStatus = "PAID";
  await sync();
  assert.deepEqual(members(), ["item101", "item102"]);
  assert.equal(get("SELECT COUNT(*) AS n FROM sales WHERE order_id=?", [order.id]).n, 2);
  assert.equal(get("SELECT payment_status FROM orders WHERE id=?", [order.id]).payment_status, "paid");
});

test("a sale recorded while eBay acknowledges repricing cannot reopen inventory", async (t) => {
  await fixture(t);
  globalThis.fetch = async () => {
    run("UPDATE listings SET status='sold',publish_status='sold',sold_price=30 WHERE id='listing101'");
    run("UPDATE user_items SET status='sold',sale_status='sold' WHERE id='item101'");
    return new Response("<R><Ack>Success</Ack><ItemID>101</ItemID></R>");
  };
  await assert.rejects(reviseListingOnMarketplace("listing101", "ebay", { startPrice: 42 }), /closed/i);
  assert.equal(get("SELECT status FROM user_items WHERE id='item101'").status, "sold");
  assert.deepEqual(get("SELECT status,start_price FROM listings WHERE id='listing101'"), { status: "sold", start_price: 30 });
});
