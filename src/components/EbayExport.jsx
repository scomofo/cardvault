import { useState, useMemo } from "react";
import { useData } from "../lib/DataContext";
import { marketplacesAPI } from "../lib/api";
import { download } from "../lib/utils";
import { buildDraftContent, ungradedCardCondition } from "../lib/listingContent";
import { ebayCsvBlock, exportFingerprint, genEbayCSV } from "../lib/ebayCsv";
import { filterCatalog } from "../lib/catalogState";
import { useToast } from "./Toast";

export default function EbayExport({ selectedIds }) {
  const { catalog, listings, shipFrom, flushSync, useServer } = useData();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [currency, setCurrency] = useState("CAD");
  const [location, setLocation] = useState(shipFrom || "");
  const [service, setService] = useState("");
  const [shipping, setShipping] = useState("");
  const [reviews, setReviews] = useState(new Map());
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [onlySelected, setOnlySelected] = useState(false);
  const reserved = useMemo(() => new Set(listings.filter((listing) => listing.status !== "ended")
    .map((row) => row.cardId || row.card_id)), [listings]);
  const candidates = useMemo(() => catalog.filter((card) => (!selectedIds || selectedIds.has(card.id)) && !ebayCsvBlock(card, reserved)), [catalog, reserved, selectedIds]);
  const filtered = useMemo(() => filterCatalog(candidates, { search: query }), [candidates, query]);
  const selected = candidates.filter((row) => reviews.has(row.id));
  const rows = onlySelected ? selected : filtered;
  const start = Math.min(page, Math.max(0, Math.ceil(rows.length / 20) - 1)) * 20;
  const edit = (card, value) => {
    const next = new Map(reviews);
    if (value === null) next.delete(card.id);
    else next.set(card.id, { ...next.get(card.id), approved: false, ...value, fingerprint: exportFingerprint(card),
      currency, service, shipping });
    setReviews(next);
  };
  const changeDefault = (set, value) => { set(value); setReviews(new Map()); setOnlySelected(false); };
  const save = async () => {
    setSaving(true);
    try {
      if ((await flushSync()).pendingCount) throw new Error("Finish syncing changes before export.");
      if (selected.length !== reviews.size) throw new Error("Inventory changed. Clear selection and review the rows again.");
      const preview = genEbayCSV(selected, location, currency, reviews, reserved);
      const result = await marketplacesAPI.export({
        marketplace: "ebay",
        review: { shipFrom: location, currency, reviews: selected.map(({ id }) => ({ id, ...reviews.get(id) })) },
      });
      if (result.content !== preview) throw new Error("Export changed. Reload the inventory and review the selected cards.");
      download(preview, `ebay-${currency}-reviewed.csv`);
    } catch (error) { toast.error(error.message); }
    finally { setSaving(false); }
  };
  return <section className="card collection-form">
    <h2>Review eBay CSV</h2>
    <p>For raw sports singles with two photos and no draft, sale or listing. {candidates.length} eligible of {selectedIds?.size ?? catalog.length}. Review up to 100 copies. Enter actual prices in {currency}. Changing shipping or currency clears selections.</p>
    <p>Each exported row requests a new fixed-price listing. Add publicly hosted photos, check the latest eBay template and confirm fees, policies and availability in Seller Hub before uploading. Downloading does not publish or reserve inventory.</p>
    <div className="collection-fields">
      <label>Currency<select className="inp" value={currency} onChange={(e) => changeDefault(setCurrency, e.target.value)}>
        <option>CAD</option><option>USD</option></select></label>
      <label>Ship from (city, province)<input className="inp" value={location} onChange={(e) => changeDefault(setLocation, e.target.value)} /></label>
      <label>Shipping service code<input className="inp" value={service} onChange={(e) => changeDefault(setService, e.target.value)} /></label>
      <label>Buyer shipping ({currency})<input type="number" min="0" step=".01" className="inp" value={shipping} onChange={(e) => changeDefault(setShipping, e.target.value)} /></label>
    </div>
    <div className="collection-actions">
      <button className="chip" onClick={() => { setOnlySelected(!onlySelected); setPage(0); }}>{onlySelected ? "Show all eligible" : `Selected (${reviews.size})`}</button>
      {reviews.size > 0 && <button className="chip" onClick={() => { setReviews(new Map()); setOnlySelected(false); }}>Clear selection</button>}
    </div>
    {!onlySelected && <input type="search" className="inp" placeholder="Search eligible cards" aria-label="Search eligible cards"
      value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />}
    <div className="collection-scroll">
      {rows.slice(start, start + 20).map((card) => {
        const row = reviews.get(card.id);
        const title = buildDraftContent(card).listingTitle;
        return <div className="collection-row" key={card.id}>
          <label className="collection-select"><input type="checkbox" checked={!!row} disabled={!row && reviews.size >= 100}
            onChange={() => edit(card, row ? null : { price: "" })} />{title} · {ungradedCardCondition(card.condition).label}</label>
          {row && <>
            <label>Price ({currency})<input className="inp" type="number" min=".01" step=".01" value={row.price}
              onChange={(e) => edit(card, { price: e.target.value })} /></label>
            <label className="collection-select"><input type="checkbox" disabled={!(+row.price > 0)}
              checked={row.approved && row.fingerprint === exportFingerprint(card)}
              onChange={(e) => edit(card, { approved: e.target.checked })} />I checked this copy, condition and price</label>
          </>}
        </div>;
      })}
    </div>
    {rows.length > 20 && <div className="collection-pager">
      <button className="chip" disabled={!start} onClick={() => setPage(start / 20 - 1)}>Previous</button>
      <span>{start + 1}–{Math.min(start + 20, rows.length)} of {rows.length}</span>
      <button className="chip" disabled={start + 20 >= rows.length} onClick={() => setPage(start / 20 + 1)}>Next</button>
    </div>}
    <button className="btn btn-primary" disabled={saving || !useServer || !selected.length || selected.some((card) => !reviews.get(card.id).approved)} onClick={save}>
      {saving ? "Checking inventory…" : useServer ? `Download reviewed rows (${selected.length})` : "Reconnect to export"}
    </button>
  </section>;
}
