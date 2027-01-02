import { all } from "../../database.js";

function score({ base = 0, marketPrice = 0, ageDays = 0, urgency = 0, blockedCash = 0, risk = 0, marketMovement = 0, profitOpportunity = 0 }) {
  return Math.round(base + marketPrice + ageDays + urgency + blockedCash + risk + marketMovement + profitOpportunity);
}

function parseJson(value, fallback = {}) {
  if (!value) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function shippingRetryReason(order) {
  const serviceParts = [order.carrier, order.service_level].filter(Boolean);
  const service = serviceParts.length > 0 ? `${serviceParts.join(" ")} label` : "Shipping label";
  const eventPayload = parseJson(order.shipping_event_payload, {});
  const error = typeof eventPayload.error === "string" && eventPayload.error.trim()
    ? eventPayload.error.trim()
    : "";

  return `${service} for ${order.platform} order needs retry${error ? `: ${error}` : ""}`;
}

/**
 * Build a prioritized action queue from orders, listings, pricing, and grading state.
 * @returns {{ queue: string, subjectType: string, subjectId: string, reason: string, priorityScore: number }[]}
 */
export function getActionQueue() {
  const queue = [];

  for (const order of all(`
    SELECT
      orders.id,
      orders.sale_price,
      orders.platform,
      shipments.carrier,
      shipments.service_level,
      shipments.label_status,
      shipments.status AS shipment_status,
      (
        SELECT listing_channel_events.payload
        FROM listing_channel_events
        JOIN listing_channels ON listing_channels.id = listing_channel_events.listing_channel_id
        WHERE listing_channels.listing_id = orders.listing_id
          AND listing_channel_events.event_type = 'shipping_exception'
        ORDER BY listing_channel_events.created_at DESC
        LIMIT 1
      ) AS shipping_event_payload
    FROM orders
    JOIN shipments
      ON shipments.id = (
        SELECT id
        FROM shipments
        WHERE order_id = orders.id
        ORDER BY created_at DESC
        LIMIT 1
      )
    WHERE orders.payment_status='paid' AND orders.fulfillment_status = 'shipping_exception'
       OR shipments.status = 'exception'
       OR shipments.label_status = 'failed'
  `)) {
    queue.push({
      queue: "shipping_exception",
      item: order.id,
      itemId: order.id,
      itemName: null,
      reason: shippingRetryReason(order),
      suggestedAction: "retry_shipment",
      priorityScore: score({ base: 240, marketPrice: Number(order.sale_price || 0), urgency: 70, risk: 40 }),
      subjectType: "order",
      subjectId: order.id,
    });
  }

  for (const channel of all(`
    SELECT
      listing_channels.listing_id,
      listing_channels.marketplace,
      listing_channels.publish_error,
      listing_channels.overrides,
      listings.card_name,
      listings.start_price
    FROM listing_channels
    JOIN listings ON listings.id = listing_channels.listing_id
    WHERE listing_channels.status = 'handoff_exception'
  `)) {
    const handoff = parseJson(channel.overrides, {}).handoff || {};
    queue.push({
      queue: "marketplace_handoff_exception",
      item: channel.card_name || channel.listing_id,
      itemId: channel.listing_id,
      itemName: channel.card_name || null,
      reason: channel.publish_error || `${channel.marketplace} handoff needs retry`,
      marketplace: channel.marketplace,
      listingId: channel.listing_id,
      submissionReference: handoff.submissionReference || null,
      handoffNote: handoff.note || null,
      suggestedAction: "retry_handoff",
      priorityScore: score({ base: 210, marketPrice: Number(channel.start_price || 0), urgency: 60, risk: 35 }),
      subjectType: "listing",
      subjectId: channel.listing_id,
    });
  }

  // Stub publishes: the eBay adapter falls back to a local stub when not
  // connected, minting external ids of the form `${marketplace}-${listingId
  // slice 12}` — the listing claims "active" but nothing is live.
  for (const channel of all(`
    SELECT
      listing_channels.listing_id,
      listing_channels.marketplace,
      listings.card_name,
      listings.start_price
    FROM listing_channels
    JOIN listings ON listings.id = listing_channels.listing_id
    WHERE listing_channels.marketplace = 'ebay'
      AND listing_channels.status IN ('draft', 'active', 'revised')
      AND listing_channels.external_listing_id = listing_channels.marketplace || '-' || substr(listing_channels.listing_id, 1, 12)
  `)) {
    queue.push({
      queue: "stub_publish",
      item: channel.card_name || channel.listing_id,
      itemId: channel.listing_id,
      itemName: channel.card_name || null,
      reason: `${channel.marketplace} publish ran while disconnected — nothing is live`,
      marketplace: channel.marketplace,
      listingId: channel.listing_id,
      suggestedAction: "republish_listing",
      priorityScore: score({ base: 150, marketPrice: Number(channel.start_price || 0), risk: 30 }),
      subjectType: "listing",
      subjectId: channel.listing_id,
    });
  }

  for (const order of all(`SELECT id, sale_price, platform FROM orders WHERE payment_status='paid' AND fulfillment_status IN ('pending','paid','processing','label_purchased')`)) {
    queue.push({
      queue: "ship_now",
      item: order.id,
      itemId: order.id,
      itemName: null,
      reason: `Order from ${order.platform} is awaiting fulfillment`,
      suggestedAction: "create_shipment",
      priorityScore: score({ base: 200, marketPrice: Number(order.sale_price || 0), urgency: 50 }),
      subjectType: "order",
      subjectId: order.id,
    });
  }

  for (const item of all(`SELECT id, name, market_price FROM user_items WHERE sale_status != 'sold' AND (listing_status IS NULL OR listing_status IN ('not_listed', 'draft')) ORDER BY market_price DESC LIMIT 25`)) {
    queue.push({
      queue: "list_now",
      item: item.name,
      itemId: item.id,
      itemName: item.name,
      reason: "Inventory is not live yet",
      suggestedAction: "create_listing",
      priorityScore: score({ base: 120, marketPrice: Number(item.market_price || 0), blockedCash: 20 }),
      subjectType: "inventory_item",
      subjectId: item.id,
    });
  }

  for (const item of all(`
    SELECT item_id, name, age_days, market_price,
      (SELECT recommended_price_cents FROM supported_prices
       WHERE supported_prices.item_id = aging_inventory_view.item_id
       ORDER BY created_at DESC LIMIT 1) AS recommended_price_cents
    FROM aging_inventory_view WHERE age_days >= 30 ORDER BY age_days DESC LIMIT 25`)) {
    const marketMovement = Number(item.market_price || 0) > 0 ? 10 : 0;
    queue.push({
      queue: "reprice_now",
      item: item.name,
      itemId: item.item_id,
      itemName: item.name,
      reason: `${item.age_days} days in inventory`,
      suggestedAction: "revise_listing_price",
      recommendedPrice:
        item.recommended_price_cents != null ? item.recommended_price_cents / 100 : null,
      priorityScore: score({ base: 90, marketPrice: Number(item.market_price || 0), ageDays: item.age_days, risk: 15, marketMovement }),
      subjectType: "inventory_item",
      subjectId: item.item_id,
    });
  }

  for (const item of all(`SELECT id, name, market_price, projected_grade, psa10_price FROM user_items WHERE grading_candidate = 1 OR (psa10_price > market_price + 40 AND projected_grade >= 9) ORDER BY market_price DESC LIMIT 25`)) {
    queue.push({
      queue: "grade_now",
      item: item.name,
      itemId: item.id,
      itemName: item.name,
      reason: "Grade upside appears meaningful",
      suggestedAction: "move_to_grading_queue",
      priorityScore: score({ base: 80, marketPrice: Number(item.market_price || 0), blockedCash: 10 }),
      subjectType: "inventory_item",
      subjectId: item.id,
    });
  }

  for (const item of all(`SELECT item_id, name, age_days, market_price FROM aging_inventory_view WHERE age_days >= 180 ORDER BY age_days DESC LIMIT 25`)) {
    queue.push({
      queue: "dead_inventory",
      item: item.name,
      itemId: item.item_id,
      itemName: item.name,
      reason: `Dead inventory risk after ${item.age_days} days`,
      suggestedAction: "mark_clearance",
      priorityScore: score({ base: 70, marketPrice: Number(item.market_price || 0), ageDays: item.age_days, risk: 25, blockedCash: Number(item.market_price || 0) * 0.2 }),
      subjectType: "inventory_item",
      subjectId: item.item_id,
    });
  }

  for (const item of all(`SELECT item_id, name, age_days, market_price FROM aging_inventory_view WHERE age_days >= 120 AND market_price < 15 ORDER BY age_days DESC LIMIT 25`)) {
    queue.push({
      queue: "bundle_low_value",
      item: item.name,
      itemId: item.item_id,
      itemName: item.name,
      reason: `Low-value card has been sitting ${item.age_days} days`,
      suggestedAction: "add_to_bundle_queue",
      priorityScore: score({ base: 65, marketPrice: Number(item.market_price || 0), ageDays: item.age_days, blockedCash: 15 }),
      subjectType: "inventory_item",
      subjectId: item.item_id,
    });
  }

  for (const item of all(`SELECT id, name, market_price FROM user_items WHERE sale_status != 'sold' AND (listing_status IS NULL OR listing_status IN ('not_listed', 'draft')) AND market_price >= 100 ORDER BY market_price DESC LIMIT 25`)) {
    queue.push({
      queue: "high_value_unlisted",
      item: item.name,
      itemId: item.id,
      itemName: item.name,
      reason: "High-value inventory is not monetizing yet",
      suggestedAction: "create_listing",
      priorityScore: score({ base: 110, marketPrice: Number(item.market_price || 0), blockedCash: 30 }),
      subjectType: "inventory_item",
      subjectId: item.id,
    });
  }

  for (const order of all(`SELECT id, sale_price, platform FROM orders WHERE payment_status = 'awaiting_payment' ORDER BY sold_at ASC LIMIT 25`)) {
    queue.push({
      queue: "orders_awaiting_payment",
      item: order.id,
      itemId: order.id,
      itemName: null,
      reason: `Awaiting payment from ${order.platform}`,
      suggestedAction: "review_order",
      priorityScore: score({ base: 60, marketPrice: Number(order.sale_price || 0), urgency: 20 }),
      subjectType: "order",
      subjectId: order.id,
    });
  }

  for (const alert of all(`SELECT id, item_id, alert_type, severity, suggested_action FROM market_alerts WHERE status = 'open' ORDER BY created_at DESC LIMIT 25`)) {
    queue.push({
      queue: "review_alerts",
      item: alert.item_id,
      itemId: alert.item_id,
      itemName: null,
      reason: alert.alert_type,
      suggestedAction: alert.suggested_action || "review_alert",
      priorityScore: score({ base: alert.severity === "high" ? 95 : 55 }),
      subjectType: "inventory_item",
      subjectId: alert.item_id,
    });
  }

  return queue.sort((a, b) => b.priorityScore - a.priorityScore);
}
