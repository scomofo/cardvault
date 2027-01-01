import { useState } from "react";
import { useToast } from "./Toast";
import { sellerAPI } from "../lib/api";
import { EbayDispatch } from "./SellerOrderTools";

const addressFields = [
  ["name", "Recipient"], ["addressLine1", "Street"], ["addressLine2", "Unit (optional)"],
  ["city", "City"], ["province", "Province code"], ["country", "Country code"], ["postalCode", "Postal code"],
];

function LabelForm({ order, busy, onPrepare, needsReview, close }) {
  const external = order.platform === "ebay" && order.externalOrderId;
  const [address, setAddress] = useState(external ? null : {
    country: order.destinationCountry || "CA", postalCode: order.destinationPostalCode || "",
  });
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  async function load() {
    setLoading(true);
    try { setAddress(await sellerAPI.destination(order.id)); }
    catch (error) { toast.error(error.message); }
    finally { setLoading(false); }
  }
  async function submit(event) {
    event.preventDefault();
    const weightOz = Number(new FormData(event.currentTarget).get("weight"));
    if (await onPrepare(order.id, needsReview, { destination: address, weightOz })) close();
  }
  return <form className="mt-8 text-xs" onSubmit={submit} autoComplete="off">
    {!address && <button className="btn btn-outline btn-sm" type="button" disabled={busy || loading} onClick={load}>
      {loading ? "Loading…" : "Review shipping address from eBay"}
    </button>}
    {address && <>
      <div className="form-grid">
        {addressFields.map(([key, label]) => <label key={key}>{label}
          <input className="inp" readOnly={!!external} required={key !== "addressLine2"} value={address[key] || ""}
            onChange={(e) => setAddress({ ...address, [key]: ["country", "province", "postalCode"].includes(key) ? e.target.value.toUpperCase() : e.target.value })} />
        </label>)}
        <label>Package weight (oz)<input type="number" name="weight" className="inp" required step="0.01" min="0.01" defaultValue="3" /></label>
      </div>
      <p className="text-dim mt-6">Check the recipient and measured weight before purchasing. Address details are sent to your configured carrier.</p>
      <button className="btn btn-primary btn-sm mt-8" type="submit" disabled={busy}>Confirm label request</button>
    </>}
    <button className="btn btn-ghost btn-sm" type="button" onClick={close}>Cancel</button>
  </form>;
}

function DispatchForm({ order, orders, onDispatch, busy, close }) {
  const [also, setAlso] = useState([]);
  const peers = order.platform === "ebay" && order.externalOrderId && order.buyerHandle && !order.shipmentId
    ? orders.filter((o) => o.id !== order.id && o.platform === "ebay" && o.externalOrderId && o.buyerHandle === order.buyerHandle
      && o.paymentStatus === "paid" && o.fulfillmentStatus === "pending" && !o.shipmentId) : [];
  const submit = async (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const payload = { carrier: data.get("carrier").trim(), trackingNumber: data.get("tracking").trim() };
    for (const field of ["shippingCost", "packagingCost"]) if (data.get(field) !== "") payload[field] = Number(data.get(field));
    if (also.length) payload.orderIds = [order.id, ...also];
    if (await onDispatch(order.id, payload)) close();
  };
  return <form className="mt-8 text-xs" onSubmit={submit}>
    {peers.length > 0 && <fieldset>
      <legend>Combine in this parcel · {order.buyerHandle}</legend>
      {peers.map((peer) => <label key={peer.id} className="flex gap-8 items-center">
        <input type="checkbox" checked={also.includes(peer.id)} onChange={(event) => setAlso(event.target.checked ? [...also, peer.id] : also.filter((id) => id !== peer.id))} />
        {peer.externalOrderId} · {peer.cardName}
      </label>)}
      <p>Enter the total parcel costs once. Combined dispatch checks eBay addresses and splits costs by order value. Upload tracking separately for each order.</p>
    </fieldset>}
    <div className="form-grid mt-6">
      <label>Carrier<input name="carrier" className="inp" required defaultValue={order.carrier || "Canada Post"} maxLength="80" /></label>
      <label>Tracking number<input name="tracking" className="inp" required={!!also.length} defaultValue={order.trackingNumber || ""} maxLength="120" /></label>
      <label>Actual postage (CAD)<input className="inp" name="shippingCost" type="number" min="0" step="0.01" required={!!also.length || (order.labelStatus === "purchased" && order.postagePaid == null)} placeholder={order.postagePaid == null ? "Enter actual cost" : String(order.postagePaid)} /></label>
      <label>Packaging (CAD)<input className="inp" name="packagingCost" type="number" min="0" step="0.01" /></label>
    </div>
    <button type="submit" className="btn btn-primary btn-sm mt-8" disabled={busy}>Confirm dispatched</button>
    <button className="btn btn-ghost btn-sm" type="button" onClick={close}>Cancel</button>
  </form>;
}

export default function OrderShippingActions({ order, orders, grouped, busy, onPrepare, onDispatch, environment, onRefresh }) {
  const [panel, setPanel] = useState(null);
  const fulfillment = order.fulfillmentStatus || order.fulfillment_status;
  const payment = order.paymentStatus || order.payment_status;
  const label = order.labelStatus || order.label_status;
  const rawUrl = order.labelUrl || order.label_url;
  let labelUrl = null;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    if (rawUrl && ["http:", "https:"].includes(parsed.protocol)) labelUrl = parsed.href;
  } catch { /* Never execute a malformed provider URL. */ }
  if (["shipped", "delivered"].includes(fulfillment)) return <EbayDispatch order={order} disabled={busy} environment={environment} onRefresh={onRefresh} />;
  if (payment !== "paid") return <div className="text-xs text-dim mt-8">
    {["pending", "awaiting_payment"].includes(payment) ? "Awaiting payment. Shipping is on hold." : "Shipping is on hold. Review the order with the marketplace."}
  </div>;
  const needsReview = ["failed", "purchase_unknown", "purchasing"].includes(label);
  return <div className="mt-8">
    {!grouped && order.storageLocation && <div className="text-xs fw-700 mb-8">Pick from: {order.storageLocation}</div>}
    {needsReview && <p className="text-xs text-red">Check provider history before retrying. A timeout may still have resulted in a charge.</p>}
    <div className="flex gap-8 flex-wrap">
      {label === "purchased" && labelUrl && <a className="btn btn-outline btn-sm" href={labelUrl} target="_blank" rel="noopener noreferrer">Open purchased label</a>}
      {label !== "purchased" && <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => setPanel("label")}>{needsReview ? "Review and retry label" : "Prepare / buy label"}</button>}
      {!needsReview && <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => setPanel("dispatch")}>Record dispatch</button>}
    </div>
    {panel === "label" && label !== "purchased" && <LabelForm order={order} busy={busy} needsReview={needsReview} onPrepare={onPrepare} close={() => setPanel(null)} />}
    {panel === "dispatch" && !needsReview && <DispatchForm order={order} orders={orders} busy={busy} onDispatch={onDispatch} close={() => setPanel(null)} />}
    <div className="text-xxs text-dim mt-6">Buying a label does not mark an order shipped. Confirm only after handing the package to the carrier.</div>
  </div>;
}
