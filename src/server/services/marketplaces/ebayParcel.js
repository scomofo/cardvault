import { get, run, runInImmediateTransaction } from "../../database.js";
import { fulfillmentApiCall } from "../../integrations/ebay/ebayClient.js";
import { fulfillmentOrder } from "../../integrations/ebay/fulfillmentOrder.js";
import { checkedAccount } from "../../integrations/ebay/ebayListingCheckClient.js";
import { recordCombinedDispatch } from "../automation/dispatchShipment.js";

function parcelFor(id, allowLookup = false) {
  const parcel = get(`SELECT p.*, o.external_order_id,o.payment_status,o.fulfillment_status,o.buyer_handle,
      s.tracking_number,s.carrier,s.shipped_at FROM ebay_parcels p JOIN orders o ON o.id=p.order_id
      LEFT JOIN shipments s ON s.order_id=o.id WHERE o.id=? AND o.platform='ebay'
      ORDER BY s.created_at DESC,s.rowid DESC LIMIT 1`, [id]);
  if (!parcel?.external_order_id || parcel.account_key !== checkedAccount().key) throw new Error("Sync this order with the original eBay account first.");
  if (parcel.payment_status !== "paid" && !(allowLookup && parcel.upload_state)) throw new Error("Resolve payment before shipping.");
  const lines = JSON.parse(parcel.lines);
  if (!lines.length || lines.some((l) => !l.lineItemId || l.quantity !== 1)
    || new Set(lines.map((l) => l.lineItemId)).size !== lines.length) throw new Error("Refresh the order to verify its eBay line IDs.");
  return { ...parcel, lines, path: "/order/" + encodeURIComponent(parcel.external_order_id) };
}

function sameLines(a, b) {
  return a.length === b.length && a.every((x) => b.some((y) => y.lineItemId === x.lineItemId && x.quantity === y.quantity));
}

// Keep the buyer's full address out of the cached inventory, sync logs and browser storage.
export async function readDestination(id) {
  const parcel = parcelFor(id);
  const order = await fulfillmentApiCall("GET", parcel.path);
  const current = parcelFor(id);
  if (current.lines.length !== parcel.lines.length || order.orderId !== current.external_order_id ||
      !sameLines(current.lines, order.lineItems || []) || fulfillmentOrder(order, order.lineItems[0]).paymentStatus !== "paid") {
    throw new Error("Payment, fulfillment or parcel contents changed. Refresh the eBay order.");
  }
  const steps = order.fulfillmentStartInstructions;
  const to = steps?.length === 1 && steps[0].shippingStep?.shipTo;
  const address = to?.contactAddress;
  if (!address) throw new Error("No single confirmed eBay shipping address. Review in Seller Hub.");
  return { name: to.fullName || "", addressLine1: address.addressLine1 || "", addressLine2: address.addressLine2 || "",
    city: address.city || "", province: address.stateOrProvince || "", country: address.countryCode || "", postalCode: address.postalCode || "" };
}

export async function dispatchTogether(options) {
  const ids = options.orderIds;
  if (options.confirmed !== true || !Array.isArray(ids) || ids.length < 2 || ids.length > 20 ||
      new Set(ids).size !== ids.length || !ids.every((id) => typeof id === "string" && id)) throw new Error("Confirm 2–20 distinct orders.");
  if (typeof options.trackingNumber !== "string" || !options.trackingNumber.trim() || options.trackingNumber.length > 120 ||
    typeof options.carrier !== "string" || !options.carrier.trim() || options.carrier.length > 80) throw new Error("Enter shared tracking and carrier.");
  for (const amount of [options.shippingCost, options.packagingCost ?? 0]) {
    if (!Number.isSafeInteger(Math.round(amount * 100)) || typeof amount !== "number" || amount < 0) throw new Error("Enter actual postage and packaging costs.");
  }
  const accountKey = checkedAccount().key;
  const addresses = await Promise.all(ids.map(readDestination));
  if (!addresses.every((address) => address.name && address.addressLine1 && address.city && address.postalCode &&
      address.country && JSON.stringify(address) === JSON.stringify(addresses[0]))) throw new Error("Order recipients or addresses differ. Dispatch separately.");
  if (accountKey !== checkedAccount().key) throw new Error("eBay authorization changed.");
  return recordCombinedDispatch(ids, options, accountKey);
}

function shipped(id, allowLookup = false) {
  const parcel = parcelFor(id, allowLookup);
  if (parcel.fulfillment_status !== "shipped" || !parcel.shipped_at || !parcel.tracking_number || !parcel.carrier) {
    throw new Error("Confirm physical dispatch with a carrier and tracking number first.");
  }
  return parcel;
}

function confirm(id, receipt) {
  run("UPDATE ebay_parcels SET upload_state='confirmed',confirmation=? WHERE order_id=?", [receipt, id]);
  return { confirmed: true, receipt };
}

export async function uploadTracking(id, body) {
  const account = checkedAccount();
  if (body.confirmed !== true || body.environment !== account.environment) throw new Error("Confirm the eBay environment and upload.");
  const parcel = shipped(id, true);
  if (parcel.upload_state === "confirmed") return { confirmed: true, receipt: parcel.confirmation };
  const endpoint = parcel.path + "/shipping_fulfillment";
  if (body.checkOnly && !parcel.upload_state) throw new Error("No upload to check.");
  if (parcel.upload_state) {
    const previous = await fulfillmentApiCall("GET", endpoint);
    const found = previous.fulfillments?.find((f) => (f.shipmentTrackingNumber || f.trackingNumber) === parcel.tracking_number &&
      sameLines(parcel.lines, f.lineItems || []));
    if (found?.fulfillmentId) {
      const current = shipped(id, true);
      if (current.tracking_number !== parcel.tracking_number || !sameLines(current.lines, parcel.lines)) throw new Error("Order changed. Check Seller Hub.");
      return confirm(id, found.fulfillmentId);
    }
    if (body.checkOnly || parcel.payment_status !== "paid" || !Array.isArray(previous.fulfillments) || previous.fulfillments.length || body.confirmMissing !== true ||
      Date.now() - parcel.claim_time < 120000) throw new Error("Check eBay for an existing shipment before retrying. Allow two minutes for an active request.");
  }
  // Verify remote payment and parcel membership again immediately before sending.
  await readDestination(id);
  const claim = Date.now();
  const check = () => {
    const current = shipped(id);
    if (current.account_key !== account.key || current.tracking_number !== parcel.tracking_number ||
      !sameLines(current.lines, parcel.lines) || current.external_order_id !== parcel.external_order_id) throw new Error("Order changed. Refresh and review.");
    return current;
  };
  runInImmediateTransaction(() => {
    const current = check();
    if (current.claim_time !== parcel.claim_time || current.upload_state !== parcel.upload_state) throw new Error("An upload is already in progress.");
    run("UPDATE ebay_parcels SET upload_state='sending',claim_time=? WHERE order_id=?", [claim, id]);
  });
  try {
    const body = {
      lineItems: parcel.lines, shippedDate: new Date(parcel.shipped_at.replace(" ", "T") + "Z").toISOString(),
      shippingCarrierCode: /^canada ?post$/i.test(parcel.carrier) ? "CanadaPost" : parcel.carrier,
      trackingNumber: parcel.tracking_number,
    };
    const result = await fulfillmentApiCall("POST", endpoint, { body, beforeSend: check });
    if (!result.location) throw new Error("eBay did not return a fulfillment reference.");
    return confirm(id, result.location);
  } catch (error) {
    run("UPDATE ebay_parcels SET upload_state='unknown' WHERE order_id=? AND claim_time=? AND upload_state='sending'", [id, claim]);
    throw new Error("Upload unconfirmed. Review shipments in Seller Hub before retrying. " + error.message, { cause: error });
  }
}
