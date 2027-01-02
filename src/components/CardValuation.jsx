import { useEffect, useMemo, useState } from "react";
import { useData } from "../lib/DataContext";
import { itemsAPI } from "../lib/api";
import { cardEstimate, knownCost, netProceeds, pricingIdentity, valueSource } from "../lib/valuation";
import { reviewedValue } from "../lib/collectionEditor";
import { useSaveCard } from "./CollectionEditor";
import { fmtShort } from "../lib/utils";
import { PLATFORMS } from "../lib/constants";
import PriceChart from "./PriceChart";

function Source({ href, children }) {
  return typeof href === "string" && /^https:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>;
}

export function ExpensePreview({ card, getFeeRate }) {
  const [platform, setPlatform] = useState("ebay");
  const [values, set] = useState({ price: cardEstimate(card) || "", buyerShipping: 0, tax: 0, flatFee: 0.40,
    postage: "", packaging: 0, grading: 0, other: 0, cost: knownCost(card) ?? "" });
  const inputs = { feePercent: +(getFeeRate(platform) * 100).toFixed(3), ...values };
  const totals = netProceeds(inputs);
  return <details className="card collection-form">
    <summary>Net proceeds calculator</summary>
    <p>Estimate in CAD. Check the fee schedule for your account. Fees apply to price, buyer shipping and buyer tax. Tax passes through and adds no income.</p>
    <div className="collection-fields">
      <label>Marketplace<select className="inp" value={platform} onChange={(e) => {
        setPlatform(e.target.value);
        const next = { ...values, flatFee: ({ ebay: .40, shopify: .30 })[e.target.value] ?? 0 };
        delete next.feePercent;
        set(next);
      }}>{PLATFORMS.map(({ v, l }) => <option key={v} value={v}>{l}</option>)}</select></label>
      {Object.entries({ price: "Sale price", buyerShipping: "Buyer shipping", tax: "Buyer tax", feePercent: "Fee rate (%)",
        flatFee: "Fixed fee", postage: "Postage", packaging: "Packaging", grading: "Grading",
        other: "Ads and other fees", cost: "Acquisition cost" }).map(([key, label]) => <label key={key}>
        {label}<input className="inp" type="number" min="0" step=".01" placeholder={key === "cost" ? "Unknown" : ""}
          value={inputs[key]} onChange={(e) => set({ ...values, [key]: e.target.value })} />
      </label>)}
    </div>
    {totals ? <div className="collection-row" role="status">
      <span>Fees {fmtShort(totals.fees)}</span>
      <strong>Net proceeds {fmtShort(totals.net)}</strong>
      <strong>Profit {totals.profit == null ? "unknown" : fmtShort(totals.profit)}</strong>
    </div> : <p>Enter the price, postage and fees to see estimated proceeds.</p>}
  </details>;
}

export default function CardValuation({ card, remote, catalog }) {
  const save = useSaveCard();
  const { useServer, sales, orders } = useData();
  const [snapshot, setSnapshot] = useState(null);
  const [form, setForm] = useState({ date: new Date().toISOString().slice(0, 10), evidence: "seller_estimate",
    source: "", price: "", confirmed: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = pricingIdentity(card);
  useEffect(() => {
    let live = true;
    if (useServer) itemsAPI.pricing(card.id).then((result) => {
      if (live) setSnapshot(result);
    }).catch(() => { if (live) setError("Could not load online price references."); });
    return () => { live = false; };
  }, [card.id, useServer, remote, key]);

  const ownSales = useMemo(() => {
    if (!key || !sales.length) return [];
    const items = new Map(catalog.map((row) => [row.id, row]));
    const paid = new Set(orders.filter((row) => row.paymentStatus === "paid").map((row) => row.id));
    return sales.filter((sale) => sale.platform !== "manual_lot" && sale.orderId && paid.has(sale.orderId) && sale.salePrice > 0 &&
      !/refund|cancel|void/i.test(sale.status || "") && (!sale.currency || sale.currency === "CAD") &&
      Number(sale.quantity ?? 1) === 1 && pricingIdentity(items.get(sale.cardId) || {}) === key);
  }, [catalog, sales, orders, key]);
  const history = (Array.isArray(card.priceHistory) ? card.priceHistory : []).filter((row) =>
    row && ["matched_sales", "seller_estimate", "reviewed_sale"].includes(row.evidence) && Number.isFinite(Number(row.price || row.avgPrice)) && Number(row.price || row.avgPrice) > 0 &&
    row.currency === "CAD" && !/active|ask|simulated/i.test(row.source || "") &&
    (!row.match || row.match === key) && Number.isFinite(Date.parse(row.date || row.month)) &&
    Date.parse(row.date || row.month) <= Date.now())
    .sort((a, b) => String(a.date || a.month).localeCompare(String(b.date || b.month)));
  const latest = ["ebay-browse-active", "sportscardspro"].includes(snapshot?.latest?.source) ? snapshot.latest : null;
  const asking = latest?.source === "ebay-browse-active";
  const reviewed = history.filter((row) => row.evidence === "reviewed_sale");
  const change = (field, value) => setForm({ ...form, confirmed: false, [field]: value });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await save(card, reviewedValue(card, form));
      setForm({ ...form, source: "", price: "", confirmed: false });
      setError("");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <section className="card collection-form">
    <div className="collection-row"><h3>Value and evidence</h3><span>{valueSource(card)} {card.priceEstimate?.date}</span></div>
    <p>{ownSales.length} matching paid sales · {reviewed.length} seller-reviewed comparisons</p>
    {ownSales.slice(0, 8).map((sale) => <div className="collection-row" key={sale.id}>
      <span>Paid · {sale.platform} · {sale.date?.slice(0, 10)}</span><strong>{fmtShort(sale.salePrice)}</strong>
    </div>)}
    {latest && <details open>
      <summary>{asking ? "Active asks · unverified matches" : "Provider-matched sales"} · {latest.sample_size}</summary>
      <p>{asking ? "eBay Browse search results can include other versions. Asking prices do not change this valuation." :
        `SportsCardsPro · ${snapshot.recommendations?.[0]?.confidence || "low"} confidence by sample size`} Checked {latest.observed_at?.slice(0, 10)}.</p>
      <div className="collection-scroll">{snapshot.comps.map((row) => <div className="collection-row" key={row.id}>
        <Source href={row.url}>{row.title || "Source"} {row.comp_date?.slice(0, 10)}</Source>
        <strong>{asking ? "Ask" : "Sold"} {fmtShort(row.comp_price_cents / 100)}</strong>
      </div>)}</div>
    </details>}
    {history.length > 0 && <details>
      <summary>Valuation history · {history.length}</summary>
      <PriceChart data={history.slice(-120)} />
      <div className="collection-scroll">{history.slice(-120).reverse().map((row, index) => <div key={index} className="collection-row">
        <span>{row.date || row.month || "Date unknown"}</span>
        <Source href={row.url}>{row.evidence === "reviewed_sale" ? "Seller-reviewed sale" :
          row.evidence === "seller_estimate" ? "Seller estimate" : row.evidence === "matched_sales" ? "Matched sales median" : "Unverified estimate"}</Source>
        <strong>{fmtShort(row.price || row.avgPrice)}</strong>
      </div>)}</div>
    </details>}
    <details>
      <summary>Record a value or sold comparison</summary>
      <p>This updates the current collection estimate. It does not change a listing or report a sale of your own card.</p>
      <form className="collection-form" onSubmit={submit}>
        <div className="collection-fields">
          <label>Evidence<select className="inp" value={form.evidence} onChange={(e) => change("evidence", e.target.value)}>
            <option value="seller_estimate">My estimate</option><option value="reviewed_sale">Completed sale I reviewed</option>
          </select></label>
          <label>Amount (CAD)<input className="inp" required type="number" min=".01" step=".01" value={form.price} onChange={(e) => change("price", e.target.value)} /></label>
          <label>Source date<input className="inp" required type="date" value={form.date} onChange={(e) => change("date", e.target.value)} /></label>
          <label>Source link<input className="inp" type="url" required={form.evidence === "reviewed_sale"} placeholder="https://…" value={form.source} onChange={(e) => change("source", e.target.value)} /></label>
        </div>
        {form.evidence === "reviewed_sale" && <label className="collection-select"><input required type="checkbox" checked={form.confirmed} onChange={(e) => change("confirmed", e.target.checked)} />
          I checked the exact issue, variant, serial number, grade, condition and actual sold price in CAD.</label>}
        <button className="btn btn-primary" disabled={busy}>Save valuation</button>
      </form>
    </details>
    {error && <p role="alert">{error}</p>}
  </section>;
}
