import { useState, useEffect, useCallback } from "react";
import { sellerAPI } from "../lib/api";
import { useToast } from "./Toast";
import { fmtShort } from "../lib/utils";

export function EbayOrderFeed({ onRefresh, onEnvironment }) {
  const [status, setStatus] = useState(null);
  const [show, setShow] = useState(25);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const snapshot = await sellerAPI.feed();
      setStatus(snapshot);
      onEnvironment(snapshot.environment);
      setError(snapshot.error || "");
    } catch (err) { setError(err.message); }
  }, [onEnvironment]);

  useEffect(() => {
    load();
    window.addEventListener("cardvault-order-feed", load);
    return () => window.removeEventListener("cardvault-order-feed", load);
  }, [load]);

  const sync = async (backfill) => {
    setBusy(true);
    try {
      await sellerAPI.sync({ backfill });
      await load();
      await onRefresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  if (!status?.connected && !error) return null;
  return <div className="card mb-12 text-xs">
    <div className="flex items-center gap-8 flex-wrap">
      <strong>eBay · {status?.environment}</strong>
      <span>{status?.latest ? "Checked " + new Date(status.latest).toLocaleString() : "Waiting for first refresh"}</span>
      {status?.connected && <>
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => sync(false)}>{busy ? "Checking…" : "Sync orders"}</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => sync(true)}>Recheck 89 days</button>
      </>}
    </div>
    {status?.summary && <div className="mt-6">Last sync · {status.summary.matched} matched · {status.summary.held} held · {status.summary.unmatched} unmatched in Seller Hub</div>}
    <div className="text-dim mt-6">Checks every five minutes while this app is open and visible. Only matched CardVault listings create orders.</div>
    {!!status?.unmatched?.length && <details className="mt-8">
      <summary>{status.unmatched.length} unmatched eBay orders</summary>
      <p>Check these order IDs in Seller Hub. After fixing a listing link, recheck 89 days to match it.</p>
      <ul>{status.unmatched.slice(0, show).map((id) => <li key={id}>{id}</li>)}</ul>
      {show < status.unmatched.length && <button className="btn btn-outline btn-sm" onClick={() => setShow(show + 25)}>Show more</button>}
    </details>}
    {error && <p role="alert" className="text-red">Sync incomplete. {error}</p>}
  </div>;
}

export function OrderSettlement({ order, lines, onRefresh, disabled }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (!order.saleId || !["paid", "refunded", "cancelled"].includes(order.paymentStatus)) return null;
  const restocked = new Map((order.restocked || []).map((copy) => [copy.saleId, copy]));
  const missing = lines.filter((line) => line.costBasis == null && !restocked.has(line.id));
  const received = order.returnStatus === "received" && order.refundAmount > 0 && order.refundAmount === order.salePrice;
  const available = lines.filter((line) => !restocked.has(line.id));
  const restock = async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const saleIds = data.getAll("saleId");
    if (!saleIds.length) return toast.error("Select the copies you inspected.");
    if (!window.confirm("Confirm all cards were returned and the selected copies are in your possession. Create " +
      saleIds.length + " inventory record(s)? This keeps the original sales and does not publish listings.")) return;
    setBusy(true);
    try {
      await sellerAPI.restock(order.id, {
        revision: order.settlementRevision, saleIds, location: data.get("location"), confirmed: true,
      });
      await onRefresh();
      toast.success("Returned copies added to Collection. Review condition and photos before listing.");
    } catch (error) { toast.error(error.message); }
    finally { setBusy(false); }
  };
  const save = async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!window.confirm("Confirm cumulative totals against your statement? This changes local accounting only. No refund will be sent.")) return;
    setBusy(true);
    try {
      await sellerAPI.settlement(order.id, {
        revision: order.settlementRevision || 0, confirmed: true, fees: Number(data.get("fees")),
        costs: missing.filter((line) => data.get("cost-" + line.id)).map((line) => ({
          saleId: line.id, amount: Number(data.get("cost-" + line.id)),
        })),
        payout: Number(data.get("payout")), refund: Number(data.get("refund")), returnStatus: data.get("return"),
      });
      await onRefresh();
      toast.success("Settlement recorded.");
    } catch (error) { toast.error(error.message); }
    finally { setBusy(false); }
  };
  return <details className="mt-8 text-xs">
    <summary>Fees, refunds and returns · {order.settledPayout == null ? "Review payout" : fmtShort(order.settledPayout) + " payout"}
      {!!missing.length && " · " + missing.length + " missing costs"}
      {order.refundAmount > 0 && ` · ${fmtShort(order.refundAmount)} refunded`}
      {order.returnStatus && order.returnStatus !== "none" && " · " + order.returnStatus}
    </summary>
    <form onSubmit={save} key={order.settlementRevision}>
      <p className="mt-6 text-dim">Enter cumulative CAD totals for this order. Final payout already includes all fees and refunds. A return remains out of stock for inspection. This records your statement locally.</p>
      <div className="form-grid mt-8">
        <label>Item refund<input className="inp" type="number" name="refund" required min="0" max={order.salePrice} step="0.01" defaultValue={order.refundAmount ?? 0} /></label>
        <label>Fees after credits<input className="inp" type="number" name="fees" required min="0" step="0.01" defaultValue={order.settledFees ?? order.fees ?? 0} /></label>
        <label>Final payout<input className="inp" type="number" name="payout" required step="0.01" defaultValue={order.settledPayout ?? ""} /></label>
        <label>Return<select className="inp" name="return" required defaultValue={["review", "cancelled"].includes(order.returnStatus) ? "" : order.returnStatus || "none"}>
          {["review", "cancelled"].includes(order.returnStatus) && <option value="" disabled>Review return status</option>}
          <option value="none">No return</option><option value="expected">Awaiting return</option>
          <option value="received">All cards received</option><option value="kept">Buyer kept cards</option>
        </select></label>
        {missing.map((line) => <label key={line.id}>Acquisition cost · {line.cardName} ({line.cardId?.slice(-6)})
          <input className="inp" type="number" name={"cost-" + line.id} min="0" step="0.01" placeholder="Unknown" />
        </label>)}
      </div>
      <button className="btn btn-outline btn-sm mt-8" disabled={busy || disabled}>Record settlement</button>
    </form>
    {received && restocked.size > 0 && <p className="mt-8 text-grn">{restocked.size} restocked · See Collection for current locations.</p>}
    {received && available.length > 0 && <form onSubmit={restock} className="mt-8" key={"restock-" + order.settlementRevision}>
      <fieldset>
        <legend>Restock inspected copies</legend>
        <p className="text-dim">Select only cards you physically inspected. Each copy keeps its acquisition cost and needs fresh condition and photo review.</p>
        {available.map((line) => <label className="flex items-center gap-8 mt-6" key={line.id}>
          <input type="checkbox" name="saleId" value={line.id} />{line.cardName} · {line.cardId?.slice(-6)}
        </label>)}
        <label className="mt-8">Storage location<input className="inp" name="location" required maxLength="500" /></label>
        <button className="btn btn-primary btn-sm mt-8" disabled={busy || disabled}>Return selected cards to inventory</button>
      </fieldset>
    </form>}
  </details>;
}

export function EbayDispatch({ order, environment, onRefresh, disabled }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (order.platform !== "ebay" || !order.externalOrderId) return null;
  if (order.ebayDispatch === "confirmed") return <p className="text-xs mt-8 text-grn">Shipment confirmed by eBay</p>;
  if (!order.trackingNumber || !order.carrier) return <p className="text-xs mt-8">Local dispatch only. Confirm untracked postage in Seller Hub.</p>;
  const send = async (checkOnly = false) => {
    const retry = !!order.ebayDispatch && !checkOnly;
    if (!checkOnly && !window.confirm(retry
      ? "Check Seller Hub before retrying. Have you confirmed no existing shipment? CardVault will also check eBay before sending."
      : `Send ${order.carrier} tracking ${order.trackingNumber} to eBay ${environment} for ${order.externalOrderId}?`)) return;
    setBusy(true);
    try {
      await sellerAPI.tracking(order.id, { confirmed: true, environment, checkOnly, confirmMissing: retry });
      toast.success("eBay confirmed this shipment.");
    } catch (err) { toast.error(err.message); }
    finally { await onRefresh(); setBusy(false); }
  };
  return <div className="mt-8 text-xs">
    <span>{order.ebayDispatch ? "Upload unconfirmed. Review Seller Hub before retrying." : "Dispatched locally."}</span>
    {order.ebayDispatch && <button className="btn btn-ghost btn-sm" disabled={!environment || disabled || busy} onClick={() => send(true)}>Check receipt</button>}
    <button className="btn btn-outline btn-sm" disabled={!environment || disabled || busy || order.paymentStatus !== "paid"} onClick={() => send()}>
      {busy ? "Checking…" : order.ebayDispatch ? "Check and retry upload" : "Send tracking to eBay"} {environment}
    </button>
  </div>;
}
