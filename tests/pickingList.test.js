import test from "node:test";
import assert from "node:assert/strict";
import { buildPickingList } from "../src/lib/pickingList.js";

const paid = { id: "paid", paymentStatus: "paid", fulfillmentStatus: "pending" };

test("only paid orders awaiting dispatch can appear, including purchased labels", () => {
  const orders = [
    paid, { ...paid, id: "label", fulfillmentStatus: "label_purchased" },
    { ...paid, id: "stale", shipmentStatus: "in_transit" }, { ...paid, id: "sent", shippedAt: "2026-12-01" },
    { ...paid, id: "sent-2", shipped_at: "2026-12-01" },
    ...["shipped", "delivered", "cancelled", "refunded", "unknown"].map((status) => ({ ...paid, id: status, fulfillmentStatus: status })),
    ...["pending", "awaiting_payment", "needs_review", "cancelled", "refunded", ""].map((status) => ({ ...paid, id: "payment" + status, paymentStatus: status })),
  ];
  const { rows, orderCount } = buildPickingList({ orders });
  assert.equal(orderCount, 2);
  assert.deepEqual(rows.map((row) => row.orderRef), ["label", "paid"]);
});

test("one picking route sorts bins numerically and preserves each parcel's lines without leaking the primary location", () => {
  const data = {
    orders: [
      { ...paid, itemId: "a", externalOrderId: "A-123", storageLocation: "Box 10", buyerHandle: "PRIVATE", destinationPostalCode: "PRIVATE" },
      { id: "b", item_id: "b", payment_status: "paid", fulfillment_status: "processing", sale_id: "single" },
    ],
    sales: [
      { id: "primary", orderId: paid.id, cardId: "a" },
      { id: "missing", order_id: paid.id, card_id: "c", card_name: "Missing slot" },
      { id: "single", cardId: "b", cardName: "Solo" },
      { id: "other", orderId: "unrelated", cardName: "PRIVATE" },
    ],
    catalog: [
      { id: "a", name: "Primary", year: "2024", cardSet: "Premier", number: "001", parallel: "Gold", notes: "PRIVATE" },
      { id: "b", storage_location: "Box 2" },
    ],
  };
  const before = structuredClone(data);
  const result = buildPickingList(data);
  assert.deepEqual(data, before);
  assert.equal(result.orderCount, 2);
  assert.equal(result.missing, 1);
  assert.deepEqual(result.rows.map((row) => row.location), ["Box 2", "Box 10", ""]);
  assert.deepEqual(result.rows.map((row) => row.name), ["Solo", "Primary", "Missing slot"]);
  assert.equal(result.rows[1].detail, "2024 · Premier · #001 · Gold");
  assert.match(result.rows[1].parcel, /A-123.*1 of 2/);
  assert.match(result.rows[2].parcel, /A-123.*2 of 2/);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test("catalog locations take precedence and checked rows are distinct even for identical card names", () => {
  const orders = [{ ...paid, itemId: "a", storageLocation: "Old" }, { ...paid, id: "second", itemId: "b" }];
  const catalog = [{ id: "a", name: "Player", storageLocation: "Box 001" }, { id: "b", name: "Player", binder: "Box 002" }];
  const { rows } = buildPickingList({ orders, catalog });
  assert.deepEqual(rows.map((row) => row.location), ["Box 001", "Box 002"]);
  assert.notEqual(rows[0].id, rows[1].id);
  const moved = buildPickingList({ orders, catalog: [{ ...catalog[0], storageLocation: "Box 003" }] });
  assert.notEqual(moved.rows[0].id, rows[0].id);
});
