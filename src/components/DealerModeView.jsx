import { useState, useMemo, useEffect } from "react";
import { useData } from "../lib/DataContext";
import EbayExport from "./EbayExport";
import { useToast } from "./Toast";
import { CONDITIONS, DEALER_EXPORT_PLATFORMS, TYPES } from "../lib/constants";
import { cardEstimate, knownCost, summarizeCatalog } from "../lib/valuation";
import { csvCell } from "../lib/ebayCsv";
import { fmtShort, condOf } from "../lib/utils";
import { automationAPI, marketplacesAPI, itemsAPI, listingsAPI } from "../lib/api";

function buildDealerExportCsv(rows) {
  const header = ["Title", "Price", "Shipping", "Condition", "Format"];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(
      [row.title, row.price, row.shipping, row.condition, row.format].map(csvCell).join(","),
    );
  }
  return lines.join("\n");
}

function downloadCsvBlob(csv, filename) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const SORT_KEYS = [
  { v: "name", l: "Name" },
  { v: "value", l: "Value" },
  { v: "profit", l: "Profit" },
  { v: "age", l: "Age" },
  { v: "costBasis", l: "Cost" },
];

const STATUS_FILTERS = [
  { v: "all", l: "All" },
  { v: "inventory", l: "Inventory" },
  { v: "listed", l: "Listed" },
  { v: "sold", l: "Sold" },
];

const EXPORTABLE_LISTING_STATUSES = new Set(["draft", "active", "revised", "handoff_ready"]);
const HANDOFF_PLATFORMS = new Set(["comc", "consignment"]);

function daysSince(dateStr) {
  if (!dateStr) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000));
}

function quickPrice(card) {
  return cardEstimate(card) ?? 0;
}

export default function DealerModeView() {
  const { catalog, setCatalog, listings, hydrateCollections, useServer, flushSync } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [reviewingEbay, setReviewingEbay] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [submittingHandoff, setSubmittingHandoff] = useState(false);

  const [selected, setSelected] = useState(new Set());
  const [exportPlatform, setExportPlatform] = useState("ebay");
  const [sortKey, setSortKey] = useState("name");
  const [sortDir, setSortDir] = useState(1);
  const [filterType, setFilterType] = useState("all");
  const [filterStatus, setFilterStatus] = useState("inventory");
  const [filterCond, setFilterCond] = useState("all");
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editPrice, setEditPrice] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [filterType, filterStatus, filterCond, search, sortKey, sortDir]);

  // Filter + sort
  const filtered = useMemo(() => {
    let items = [...catalog];
    if (filterType !== "all") items = items.filter((c) => c.type === filterType);
    if (filterStatus !== "all") items = items.filter((c) => (c.status || "inventory") === filterStatus);
    if (filterCond !== "all") items = items.filter((c) => c.condition === filterCond);
    if (search.trim()) {
      const q = search.toLowerCase();
      items = items.filter((c) => (c.name || "").toLowerCase().includes(q) || (c.set || "").toLowerCase().includes(q));
    }
    items.sort((a, b) => {
      let va, vb;
      if (sortKey === "name") { va = (a.name || "").toLowerCase(); vb = (b.name || "").toLowerCase(); }
      else if (sortKey === "value") { va = quickPrice(a); vb = quickPrice(b); }
      else if (sortKey === "profit") { va = quickPrice(a) - (Number(a.costBasis) || 0); vb = quickPrice(b) - (Number(b.costBasis) || 0); }
      else if (sortKey === "age") { va = daysSince(a.createdAt); vb = daysSince(b.createdAt); }
      else if (sortKey === "costBasis") { va = Number(a.costBasis) || 0; vb = Number(b.costBasis) || 0; }
      else { va = 0; vb = 0; }
      if (va < vb) return -1 * sortDir;
      if (va > vb) return 1 * sortDir;
      return 0;
    });
    return items;
  }, [catalog, filterType, filterStatus, filterCond, search, sortKey, sortDir]);

  // Stats
  const stats = useMemo(() => {
    const inv = catalog.filter((c) => (c.status || "inventory") === "inventory");
    const totalValue = inv.reduce((s, c) => s + quickPrice(c), 0);
    const totalCost = inv.reduce((s, c) => s + (Number(c.costBasis) || 0), 0);
    const aging = inv.filter((c) => daysSince(c.createdAt) > 60).length;
    return { count: inv.length, totalValue, totalCost, potentialProfit: summarizeCatalog(inv).gain, aging };
  }, [catalog]);

  const selectedCards = useMemo(
    () => catalog.filter((card) => selected.has(card.id)),
    [catalog, selected],
  );

  const selectedPlatformListings = useMemo(() => {
    const selectedCardIds = new Set(selectedCards.map((card) => card.id));
    return (listings || [])
      .filter((listing) => {
        const cardId = listing.cardId || listing.card_id;
        const platform = String(listing.marketplace || listing.platform || "").toLowerCase();
        return selectedCardIds.has(cardId) && (!platform || platform === exportPlatform);
      });
  }, [exportPlatform, listings, selectedCards]);

  const selectedListingIds = useMemo(() => selectedPlatformListings
    .filter((listing) => {
      const status = String(listing.publishStatus || listing.publish_status || listing.status || "").toLowerCase();
      return EXPORTABLE_LISTING_STATUSES.has(status);
    })
    .map((listing) => listing.id), [selectedPlatformListings]);

  const selectedHandoffListingIds = useMemo(
    () => selectedPlatformListings.map((listing) => listing.id),
    [selectedPlatformListings],
  );

  const allFilteredSelected = useMemo(
    () => filtered.length > 0 && filtered.every((c) => selected.has(c.id)),
    [filtered, selected],
  );

  const exportPlatformLabel = DEALER_EXPORT_PLATFORMS.find((platform) => platform.v === exportPlatform)?.l || exportPlatform;
  const isHandoffPlatform = HANDOFF_PLATFORMS.has(exportPlatform);

  // Actions
  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function selectAll() {
    if (allFilteredSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((c) => next.delete(c.id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        filtered.forEach((c) => next.add(c.id));
        return next;
      });
    }
  }

  function handleSort(key) {
    if (sortKey === key) setSortDir((d) => d * -1);
    else { setSortKey(key); setSortDir(1); }
  }

  async function batchListSelected() {
    const cards = selectedCards;
    if (cards.length === 0) { toast.error("Select cards first"); return; }
    setBusy(true);
    try {
      if (!useServer || (await flushSync()).pendingCount) throw new Error("Connect and finish syncing before creating drafts.");
      const itemIds = cards.map((c) => c.id);
      const result = await automationAPI.generateListings({ itemIds, platform: exportPlatform });
      const drafts = Array.isArray(result?.drafts) ? result.drafts : [];
      if (!drafts.length) { toast.info("No eligible copies. Check existing listings and group drafts."); return; }
      const [saved, refreshed] = await Promise.all([itemsAPI.list(), listingsAPI.list()]);
      hydrateCollections({ catalog: saved, listings: refreshed });
      toast.success(`${drafts.length} draft(s) created. Review them in Sales before publishing.`);
    } catch (error) {
      toast.error("Batch listing failed: " + error.message);
    } finally {
      setBusy(false);
    }
  }

  async function exportSelected() {
    const cards = selectedCards;
    if (cards.length === 0) { toast.error("Select cards first"); return; }

    if (useServer && exportPlatform === "ebay") {
      setReviewingEbay(!reviewingEbay);
      return;
    }
    if (useServer) {
      if (selectedListingIds.length === 0) {
        toast.error(`No exportable ${exportPlatformLabel} listings selected. Generate listings first.`);
        return;
      }

      setExporting(true);
      try {
        const result = await marketplacesAPI.export({
          marketplace: exportPlatform,
          listingIds: selectedListingIds,
        });
        const filename = result.filePath?.split("/").pop()
          || `cardvault_${exportPlatform}_${new Date().toISOString().slice(0, 10)}.csv`;
        downloadCsvBlob(result.content || "", filename);
        toast.success(`Exported ${result.itemCount || selectedListingIds.length} ${exportPlatformLabel} listing${selectedListingIds.length === 1 ? "" : "s"}`);
      } catch (error) {
        toast.error("Export failed: " + error.message);
      } finally {
        setExporting(false);
      }
      return;
    }

    const rows = cards.map((c) => ({
      title: [c.year, c.name, c.set, c.number ? "#" + c.number : ""].filter(Boolean).join(" "),
      price: c.suggestedListingPrice || "",
      shipping: "",
      condition: c.condition,
      format: "fixed",
    }));
    const csv = buildDealerExportCsv(rows);
    downloadCsvBlob(csv, "cardvault_dealer_" + new Date().toISOString().slice(0, 10) + ".csv");
    toast.success(cards.length + " cards exported to CSV");
  }

  async function submitSelectedHandoffs() {
    if (selectedCards.length === 0) { toast.error("Select cards first"); return; }
    if (selectedHandoffListingIds.length === 0) {
      toast.error(`No ${exportPlatformLabel} listings selected. Generate listings first.`);
      return;
    }

    setSubmittingHandoff(true);
    try {
      const result = await marketplacesAPI.submitHandoff({
        marketplace: exportPlatform,
        listingIds: selectedHandoffListingIds,
      });
      const submittedCount = result.handoff?.listingIds?.length || 0;
      toast.success(`Submitted ${submittedCount} ${exportPlatformLabel} handoff${submittedCount === 1 ? "" : "s"}`);
    } catch (error) {
      toast.error("Handoff submission failed: " + error.message);
    } finally {
      setSubmittingHandoff(false);
    }
  }

  function saveInlinePrice(id) {
    const price = parseFloat(editPrice);
    if (isNaN(price) || price < 0) { toast.error("Invalid price"); return; }
    setCatalog((prev) => prev.map((c) => c.id === id ? { ...c, suggestedListingPrice: price } : c));
    setEditingId(null);
    setEditPrice("");
  }

  // Styles
  const s = {
    page: { padding: 24, maxWidth: 1200, margin: "0 auto" },
    statsBar: { display: "flex", gap: 16, marginBottom: 20, flexWrap: "wrap" },
    stat: { background: "#1e1e3a", borderRadius: 8, padding: "12px 20px", flex: "1 1 140px", minWidth: 140 },
    statLabel: { fontSize: 11, color: "#9ca3af", textTransform: "uppercase", letterSpacing: 1 },
    statValue: { fontSize: 22, fontWeight: 700, color: "#c9a96e", marginTop: 4 },
    filterBar: { display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" },
    select: { background: "#2a2a4a", color: "#e5e7eb", border: "1px solid #3a3a5a", borderRadius: 6, padding: "6px 10px", fontSize: 13 },
    searchInput: { background: "#2a2a4a", color: "#e5e7eb", border: "1px solid #3a3a5a", borderRadius: 6, padding: "6px 12px", fontSize: 13, flex: "1 1 200px" },
    actions: { display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 },
    btn: { background: "#c9a96e", color: "#1a1a2e", border: "none", borderRadius: 6, padding: "8px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer" },
    btnOutline: { background: "transparent", color: "#c9a96e", border: "1px solid #c9a96e", borderRadius: 6, padding: "8px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer" },
    table: { width: "100%", borderCollapse: "collapse", fontSize: 13 },
    th: { textAlign: "left", padding: "8px 10px", borderBottom: "1px solid #2a2a4a", color: "#9ca3af", fontSize: 11, textTransform: "uppercase", cursor: "pointer", userSelect: "none" },
    td: { padding: "8px 10px", borderBottom: "1px solid #1e1e3a", color: "#e5e7eb" },
    checkbox: { accentColor: "#c9a96e" },
    aging: { color: "#ef4444", fontSize: 11, fontWeight: 600 },
    profit: { fontWeight: 600 },
    inlineInput: { background: "#2a2a4a", color: "#e5e7eb", border: "1px solid #c9a96e", borderRadius: 4, padding: "2px 6px", width: 70, fontSize: 13 },
  };

  return (
    <div style={s.page}>
      <h2 style={{ color: "#c9a96e", marginBottom: 16 }}>Dealer Mode</h2>

      {/* Stats Bar */}
      <div style={s.statsBar}>
        <div style={s.stat}>
          <div style={s.statLabel}>Inventory</div>
          <div style={s.statValue}>{stats.count}</div>
        </div>
        <div style={s.stat}>
          <div style={s.statLabel}>Total Value</div>
          <div style={s.statValue}>{fmtShort(stats.totalValue)}</div>
        </div>
        <div style={s.stat}>
          <div style={s.statLabel}>Total Cost</div>
          <div style={s.statValue}>{fmtShort(stats.totalCost)}</div>
        </div>
        <div style={s.stat}>
          <div style={s.statLabel}>Est. gain · priced with cost</div>
          <div style={{ ...s.statValue, color: stats.potentialProfit >= 0 ? "#5a9e6f" : "#ef4444" }}>{fmtShort(stats.potentialProfit)}</div>
        </div>
        <div style={s.stat}>
          <div style={s.statLabel}>Aging (60d+)</div>
          <div style={{ ...s.statValue, color: stats.aging > 0 ? "#ef4444" : "#5a9e6f" }}>{stats.aging}</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div style={s.filterBar}>
        <input style={s.searchInput} placeholder="Search name or set..." value={search} onChange={(e) => setSearch(e.target.value)} />
        <select style={s.select} value={filterType} onChange={(e) => setFilterType(e.target.value)}>
          <option value="all">All Types</option>
          {TYPES.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}
        </select>
        <select style={s.select} value={filterCond} onChange={(e) => setFilterCond(e.target.value)}>
          <option value="all">All Conditions</option>
          {CONDITIONS.map((c) => <option key={c.v} value={c.v}>{c.l}</option>)}
        </select>
        <select style={s.select} value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
          {STATUS_FILTERS.map((sf) => <option key={sf.v} value={sf.v}>{sf.l}</option>)}
        </select>
      </div>

      {/* Action Buttons */}
      <div style={s.actions}>
        <button style={s.btn} onClick={batchListSelected} disabled={selected.size === 0 || busy}>
          {busy ? "Preparing..." : `Create drafts (${selected.size})`}
        </button>
        {useServer && (
          <select style={s.select} value={exportPlatform} onChange={(e) => setExportPlatform(e.target.value)} disabled={exporting || submittingHandoff}>
            {DEALER_EXPORT_PLATFORMS.map((platform) => <option key={platform.v} value={platform.v}>{platform.l}</option>)}
          </select>
        )}
        <button style={s.btnOutline} onClick={exportSelected} disabled={selected.size === 0 || exporting || submittingHandoff}>
          {exporting ? "Exporting..." : useServer && exportPlatform === "ebay" ? reviewingEbay ? "Close eBay review" : "Review eBay CSV" : useServer ? `Export ${exportPlatformLabel} CSV` : "Export CSV"}
        </button>
        {useServer && isHandoffPlatform && (
          <button style={s.btnOutline} onClick={submitSelectedHandoffs} disabled={selected.size === 0 || exporting || submittingHandoff}>
            {submittingHandoff ? "Submitting..." : "Submit Handoff"}
          </button>
        )}
        <button style={s.btnOutline} onClick={selectAll}>
          {allFilteredSelected ? "Deselect All" : "Select All"} ({filtered.length})
        </button>
        <span style={{ color: "#6b7280", fontSize: 12, alignSelf: "center", marginLeft: "auto" }}>
          {useServer && isHandoffPlatform && selected.size > 0
            ? `${selectedHandoffListingIds.length}/${selected.size} handoff listings`
            : useServer && exportPlatform !== "ebay" && selected.size > 0
            ? `${selectedListingIds.length}/${selected.size} exportable`
            : `${filtered.length} of ${catalog.length} cards`}
        </span>
      </div>

      {useServer && exportPlatform === "ebay" && reviewingEbay && selected.size > 0 &&
        <EbayExport selectedIds={selected} />}
      {filtered.length > 100 && <div className="collection-pager">
        <button className="chip" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        Page {page + 1} of {Math.ceil(filtered.length / 100)}
        <button className="chip" disabled={(page + 1) * 100 >= filtered.length} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
      {/* Table */}
      <div style={{ overflowX: "auto" }}>
        <table style={s.table}>
          <thead>
            <tr>
              <th style={s.th}><input type="checkbox" style={s.checkbox} checked={allFilteredSelected} onChange={selectAll} /></th>
              {SORT_KEYS.map((sk) => (
                <th key={sk.v} style={s.th} onClick={() => handleSort(sk.v)}>
                  {sk.l} {sortKey === sk.v ? (sortDir === 1 ? " ▲" : " ▼") : ""}
                </th>
              ))}
              <th style={s.th}>Set</th>
              <th style={s.th}>Cond</th>
              <th style={s.th}>Status</th>
              <th style={s.th}>Price</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(page * 100, page * 100 + 100).map((card) => {
              const age = daysSince(card.createdAt);
              const value = quickPrice(card);
              const cost = knownCost(card);
              const profit = cost != null && cardEstimate(card) != null ? value - cost : null;
              const cond = condOf(card.condition);
              return (
                <tr key={card.id} style={{ background: selected.has(card.id) ? "#2a2a4a" : "transparent" }}>
                  <td style={s.td}><input type="checkbox" style={s.checkbox} checked={selected.has(card.id)} onChange={() => toggleSelect(card.id)} /></td>
                  <td style={s.td}>{card.name || "-"}</td>
                  <td style={{ ...s.td, ...s.profit, color: profit >= 0 ? "#5a9e6f" : "#ef4444" }}>{cardEstimate(card) != null ? fmtShort(value) : "—"}</td>
                  <td style={{ ...s.td, ...s.profit, color: profit >= 0 ? "#5a9e6f" : "#ef4444" }}>{profit != null ? fmtShort(profit) : "—"}</td>
                  <td style={s.td}>
                    <span style={age > 60 ? s.aging : {}}>{age}d</span>
                  </td>
                  <td style={s.td}>{cost != null ? fmtShort(cost) : "—"}</td>
                  <td style={s.td}>{card.set || "-"}</td>
                  <td style={s.td}><span style={{ color: cond.c }}>{cond.s}</span></td>
                  <td style={s.td}>{card.status || "inventory"}</td>
                  <td style={s.td}>
                    {editingId === card.id ? (
                      <span>
                        <input style={s.inlineInput} value={editPrice} onChange={(e) => setEditPrice(e.target.value)} onKeyDown={(e) => e.key === "Enter" && saveInlinePrice(card.id)} autoFocus />
                        <button style={{ ...s.btn, padding: "2px 8px", marginLeft: 4, fontSize: 11 }} onClick={() => saveInlinePrice(card.id)}>OK</button>
                      </span>
                    ) : (
                      <span style={{ cursor: "pointer" }} onClick={() => { setEditingId(card.id); setEditPrice(String(card.suggestedListingPrice || value || "")); }}>
                        {card.suggestedListingPrice > 0 ? fmtShort(card.suggestedListingPrice) : "Set price"}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && <p style={{ textAlign: "center", color: "#6b7280", padding: 40 }}>No cards match your filters.</p>}
      </div>
    </div>
  );
}

