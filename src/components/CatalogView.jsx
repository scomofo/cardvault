import { useState, useMemo, useEffect, useRef, useDeferredValue } from "react";
import { useToast } from "./Toast";
import { useData } from "../lib/DataContext";
import { condOf, fmtShort, download } from "../lib/utils";
import { imagesAPI, itemsAPI } from "../lib/api";
import { loadCardPhoto } from "../lib/collectionPhotos";
import { loadImage, deleteImage, loadString, saveString } from "../lib/storage";
import { cardEstimate, catalogStatus, catalogReturnFocusId, filterCatalog, summarizeCatalog } from "../lib/catalogState";
import { genCSV, genInsurancePDF } from "../lib/exports";
import { IconSearch, IconDownload, IconChevron, IconCamera, IconCopy, IconGrid, IconList, IconX } from "./Icons";
import CardDetail from "./CardDetail";
import CsvImport from "./CsvImport";

import { BulkMove } from "./CollectionEditor";
import { duplicateIds } from "../lib/collectionEditor";
import PortfolioHistory from "./PortfolioHistory";
import EbayExport from "./EbayExport";

const PAGE = 48;
const binderNames = new Intl.Collator(undefined, { numeric: true });
export default function CatalogView({ onNavigate, focus, onFocusConsumed }) {
  const toast = useToast();
  const { catalog, setCatalog, sales, setSales, listings, setListings, userName, useServer, hydrateCollections, flushSync } = useData();
  const [layout, setLayout] = useState(() => loadString("catalog_layout") === "grid" ? "grid" : "list");
  const [detailId, setDetailId] = useState(null);
  const [detailFrontImg, setDetailFrontImg] = useState(null);
  const [detailBackImg, setDetailBackImg] = useState(null);
  const [binderF, setBinderF] = useState("");
  const [statusF, setStatusF] = useState("all");
  const [sortBy, setSortBy] = useState("date_desc");
  const [catSearch, setCatSearch] = useState("");
  const [page, setPage] = useState(0);
  const [moving, setMoving] = useState(false);
  const [selected, select] = useState(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [copies, setCopies] = useState(false);
  const query = useDeferredValue(catSearch);
  const [thumbs, setThumbs] = useState({});
  const thumbAttempted = useRef(new Set());
  const photoApi = useServer ? imagesAPI : null;
  const cardButtons = useRef(new Map());
  const returnFocusOrigin = useRef(null);
  const detailIndex = useRef(0);
  const searchInput = useRef(null);
  const collectionHeading = useRef(null);

  const detail = useMemo(() => detailId ? catalog.find((c) => c.id === detailId) || null : null, [detailId, catalog]);

  // Action queue and global-search deep links open the card directly.
  useEffect(() => {
    if (!focus?.id) return;
    if (catalog.some((c) => c.id === focus.id)) {
      detailIndex.current = 0;
      setDetailId(focus.id);
    }
    onFocusConsumed?.();
  }, [focus, catalog, onFocusConsumed]);

  const binders = useMemo(() => [...new Set(catalog.map((c) => c.binder).filter(Boolean))]
    .sort(binderNames.compare), [catalog]);
  const duplicates = useMemo(() => copies ? duplicateIds(catalog) : null, [catalog, copies]);
  const filtered = useMemo(() => filterCatalog(duplicates ? catalog.filter((card) => duplicates.has(card.id)) : catalog, {
    binder: binderF, status: statusF, search: query, sort: sortBy,
  }), [catalog, duplicates, binderF, statusF, sortBy, query]);
  const last = Math.max(0, Math.ceil(filtered.length / PAGE) - 1);
  const current = Math.min(page, last);
  const visible = useMemo(() => filtered.slice(current * PAGE, current * PAGE + PAGE), [filtered, current]);
  useEffect(() => { setPage(0); }, [binderF, statusF, sortBy, query, copies]);
  const pageControls = last > 0 && <div className="collection-pager">
    <button type="button" className="btn btn-ghost btn-sm" disabled={!current} onClick={() => setPage(current - 1)}>Previous</button>
    <label>Page <input className="inp" type="number" key={current} min="1" max={last + 1} defaultValue={current + 1}
      onBlur={(e) => {
        const next = e.target.valueAsNumber - 1;
        if (Number.isInteger(next) && next >= 0 && next <= last) setPage(next);
        else e.target.value = current + 1;
      }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /> of {last + 1}</label>
    <button type="button" className="btn btn-ghost btn-sm" disabled={current >= last} onClick={() => setPage(current + 1)}>Next</button>
  </div>;
  const summary = useMemo(() => summarizeCatalog(catalog), [catalog]);
  const hasFilters = Boolean(copies || binderF || statusF !== "all" || catSearch.trim());

  useEffect(() => {
    if (!detailId && returnFocusOrigin.current) {
      const id = catalogReturnFocusId(filtered, returnFocusOrigin.current);
      const target = cardButtons.current.get(id) || searchInput.current || collectionHeading.current;
      target?.focus();
      returnFocusOrigin.current = null;
    }
  }, [detailId, filtered]);

  useEffect(() => {
    if (detailId) return;
    let active = true;
    const attempted = thumbAttempted.current;
    const keep = new Set(visible.map((row) => row.frontImgId).filter(Boolean));
    for (const id of attempted) if (!keep.has(id)) attempted.delete(id);
    setThumbs((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => keep.has(id))));
    const load = (id) => {
      if (!id || attempted.has(id)) return;
      attempted.add(id);
      loadCardPhoto(id, loadImage, photoApi)
        .then((img) => {
          if (!active) { attempted.delete(id); return; }
          if (!img) { attempted.delete(id); return; }
          setThumbs((previous) => ({ ...previous, [id]: img }));
        })
        .catch(() => attempted.delete(id));
    };
    // A large collection can contain thousands of full-size server photos.
    // Only fetch fronts as their rows approach the viewport.
    const observer = typeof IntersectionObserver === "undefined" ? null :
      new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!active || !entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          load(entry.target.dataset.photoId);
        }
      }, { rootMargin: "240px" });
    for (const card of visible) {
      if (!card.frontImgId) continue;
      const node = cardButtons.current.get(card.id);
      if (observer && node) observer.observe(node);
      else load(card.frontImgId);
    }
    return () => { active = false; attempted.clear(); observer?.disconnect(); };
  }, [visible, photoApi, detailId, layout]);

  const frontImgId = detail?.frontImgId;
  const backImgId = detail?.backImgId;
  useEffect(() => {
    setDetailFrontImg(null); setDetailBackImg(null);
    let cancelled = false;
    if (frontImgId) loadCardPhoto(frontImgId, loadImage, photoApi).then((img) => { if (!cancelled) setDetailFrontImg(img); }).catch(() => {});
    if (backImgId) loadCardPhoto(backImgId, loadImage, photoApi).then((img) => { if (!cancelled) setDetailBackImg(img); }).catch(() => {});
    return () => { cancelled = true; };
  }, [detailId, frontImgId, backImgId, photoApi]);

  const handleDetailBack = async (deleteId) => {
    if (deleteId) {
      const d = catalog.find((c) => c.id === deleteId);
      if (useServer) {
        try {
          if ((await flushSync()).pendingCount) throw new Error("Finish syncing before deleting this copy.");
          await itemsAPI.delete(deleteId);
          hydrateCollections({ catalog: catalog.filter((c) => c.id !== deleteId) });
          toast.info("Card deleted");
        } catch (error) { toast.error(error.message); return; }
      } else {
        setCatalog((previous) => previous.filter((c) => c.id !== deleteId));
        const status = await flushSync();
        if (status.storageError) toast.error("Unable to save the deletion. Check device storage.");
        else toast.info("Removed on this device. Reconnect to sync.");
      }
      // An offline deletion can still conflict on replay. Keep the local photos
      // until confirmed, and never remove a photo referenced by another card.
      if (useServer) {
        for (const image of [d?.frontImgId, d?.backImgId]) {
          if (image && !catalog.some((c) => c.id !== deleteId && [c.frontImgId, c.backImgId].includes(image))) {
            await deleteImage(image).catch(() => {});
          }
        }
      }
    }
    returnFocusOrigin.current = { id: detailId, index: detailIndex.current };
    setDetailId(null);
  };

  const resetFilters = () => {
    setCopies(false); setBinderF(""); setStatusF("all"); setCatSearch("");
    searchInput.current?.focus();
  };

  if (detail) {
    return (
      <CardDetail key={detail.id}
        detail={detail}
        detailFrontImg={detailFrontImg}
        detailBackImg={detailBackImg}
        catalog={catalog}
        setCatalog={setCatalog}
        sales={sales}
        setSales={setSales}
        listings={listings}
        setListings={setListings}
        onBack={handleDetailBack}
      />
    );
  }

  return (
    <div className="catalog-view fade">
      <div className="catalog-heading">
        <h1 className="page-title" ref={collectionHeading} tabIndex={-1}>Collection</h1>
        {catalog.length > 0 && onNavigate && (
          <button className="btn btn-primary btn-sm" onClick={() => onNavigate("scan")}>
            <IconCamera size={16} aria-hidden="true" /> Scan card
          </button>
        )}
      </div>

      {catalog.length === 0 ? (
        <div className="card catalog-empty">
          <IconCopy size={36} aria-hidden="true" />
          <h2>Your collection starts here</h2>
          <p>Scan a card or upload a photo to add your first card.</p>
          {onNavigate && <button className="btn btn-primary" onClick={() => onNavigate("scan")}>
            <IconCamera size={16} aria-hidden="true" /> Scan your first card
          </button>}
        </div>
      ) : (
        <>
          <section className="card-hero catalog-summary" aria-label="Collection overview">
            <div className="catalog-metric catalog-value">
              <span className="catalog-label">Estimated value · CAD</span>
              <strong>{summary.priced ? fmtShort(summary.value) : "—"}</strong>
              <span>{summary.priced} of {summary.owned} owned cards priced</span>
            </div>
            <div className="catalog-metric">
              <span className="catalog-label">Cards owned</span>
              <strong>{summary.owned}</strong>
              <span>{summary.listed} listed · {summary.sold} sold</span>
            </div>
            <div className="catalog-metric">
              <span className="catalog-label">Est. gain / loss</span>
              <strong className={summary.comparable ? summary.gain >= 0 ? "text-grn" : "text-red" : ""}>
                {summary.comparable ? `${summary.gain >= 0 ? "+" : "−"}${fmtShort(Math.abs(summary.gain))}` : "—"}
              </strong>
              <span>{summary.comparable} owned with value + cost</span>
            </div>
          </section>

          <PortfolioHistory />
          <div className="catalog-controls">
            <div className="catalog-search">
              <IconSearch size={18} aria-hidden="true" />
              <input ref={searchInput} className="inp" type="search" aria-label="Search collection"
                placeholder="Name, box, #, variant, certificate…" value={catSearch}
                onChange={(e) => setCatSearch(e.target.value)} />
              {catSearch && <button className="btn btn-ghost btn-icon" aria-label="Clear search"
                onClick={() => { setCatSearch(""); searchInput.current?.focus(); }}>
                <IconX size={16} aria-hidden="true" />
              </button>}
            </div>
            <div className="catalog-status chip-scroll" role="group" aria-label="Filter by card status">
              {[["all", "All cards", catalog.length], ["owned", "Owned", summary.owned], ["listed", "Listed", summary.listed], ["sold", "Sold", summary.sold]].map(([value, label, count]) => (
                <button key={value} className={`chip ${statusF === value ? "active" : ""}`}
                  aria-pressed={statusF === value} onClick={() => setStatusF(value)}>
                  {label} <span>{count}</span>
                </button>
              ))}
            </div>
            <div className="collection-actions">
              <button className="chip" onClick={() => onNavigate?.({ view: "tools", toolsTab: "sets" })}>Set checklists</button>
              <button className={`chip ${copies ? "active" : ""}`} aria-pressed={copies} onClick={() => setCopies(!copies)}>Duplicate copies</button>
              <button className={`chip ${moving ? "active" : ""}`} aria-pressed={moving} onClick={() => { setMoving(!moving); select(new Set()); }}>
                {moving ? "Cancel selection" : "Bulk edit / move"}
              </button>
              {moving && <button className="chip" onClick={() => select(new Set(visible.filter((row) =>
                catalogStatus(row) !== "sold").map((row) => row.id)))}>Select this page only</button>}
            </div>
            {moving && selected.size > 0 && <BulkMove selected={selected} onDone={() => { select(new Set()); setMoving(false); }} />}
            <div className="catalog-toolbar">
              <label className="fld">
                <span className="catalog-label">Binder</span>
                <select className="inp" value={binderF} onChange={(e) => setBinderF(e.target.value)}>
                  <option value="">All binders</option>
                  {binders.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
              <label className="fld">
                <span className="catalog-label">Sort by</span>
                <select className="inp" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                  <option value="date_desc">Newest first</option>
                  <option value="date_asc">Oldest first</option>
                  <option value="value_desc">Highest value</option>
                  <option value="value_asc">Lowest value</option>
                  <option value="name_asc">Name A–Z</option>
                </select>
              </label>
            </div>
          </div>

          <div className="catalog-results-heading">
            <p role="status" aria-live="polite" aria-atomic="true">
              {filtered.length} {filtered.length === 1 ? "card" : "cards"}{hasFilters ? ` of ${catalog.length}` : ""}
            </p>
            {hasFilters && <button className="btn btn-ghost btn-sm" onClick={resetFilters}>Clear filters</button>}
            <div className="catalog-layout" role="group" aria-label="Collection layout">
              {[["list", IconList], ["grid", IconGrid]].map(([value, Icon]) => (
                <button key={value} className={`btn btn-icon ${layout === value ? "selected" : ""}`}
                  aria-label={`${value === "list" ? "List" : "Grid"} view`} aria-pressed={layout === value}
                  onClick={() => { setLayout(value); saveString("catalog_layout", value); }}>
                  <Icon size={18} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>

          {pageControls}
          {filtered.length === 0 ? (
            <div className="card catalog-empty">
              <IconSearch size={30} aria-hidden="true" />
              <h2>No cards match your filters</h2>
              <p>Try another search, binder, or card status.</p>
              <button className="btn btn-outline" onClick={resetFilters}>Show all cards</button>
            </div>
          ) : (
            <ul className={`catalog-entries catalog-entries-${layout}`} aria-label="Collection cards">
              {visible.map((c, index) => {
                const co = condOf(c.condition);
                const value = cardEstimate(c);
                const status = catalogStatus(c);
                const thumb = c.frontImgId ? thumbs[c.frontImgId] : null;
                return (
                  <li key={c.id} className={moving ? "catalog-moving" : ""}>
                    {moving && status !== "sold" && <label className="collection-select">
                      <input type="checkbox" checked={selected.has(c.id)} aria-label={`Move ${c.name}`}
                        onChange={() => {
                          const next = new Set(selected);
                          if (next.has(c.id)) next.delete(c.id);
                          else if (next.size < 100) next.add(c.id);
                          else { toast.info("Move up to 100 cards at a time."); return; }
                          select(next);
                        }} /> Select
                    </label>}
                    <button className="catalog-entry" data-photo-id={c.frontImgId} ref={(node) => {
                      if (node) cardButtons.current.set(c.id, node);
                      else cardButtons.current.delete(c.id);
                    }} onClick={() => { detailIndex.current = current * PAGE + index; setDetailId(c.id); }}>
                      <span className={`catalog-photo ${thumb ? "" : "catalog-photo-empty"}`} aria-hidden="true">
                        {thumb ? <img src={thumb} alt="" loading="lazy" decoding="async"
                          onError={() => setThumbs((p) => ({ ...p, [c.frontImgId]: null }))} />
                          : <><IconCopy size={24} /><span>No photo</span></>}
                      </span>
                      <span className="catalog-card-info">
                        <strong className="catalog-card-name">{c.name || "Untitled card"}</strong>
                        <span className="catalog-card-meta">{[c.year, c.set, c.number != null && c.number !== "" && `#${c.number}`, c.parallel, c.serialNumber].filter(Boolean).join(" · ") || "No card details yet"}</span>
                        <span className="catalog-card-tags">
                          <span className="badge" style={{ background: `${co.c}15`, color: co.c }}>{c.grade ? [c.gradingCompany, c.grade].join(" ") : c.conditionKnown === 0 || c.conditionKnown === false || !c.condition ? "Uninspected" : co.s}</span>
                          <span className={`badge ${status === "sold" ? "badge-grn" : status === "listed" ? "badge-acc" : "badge-dim"}`}>
                            {status === "sold" ? "Sold" : status === "listed" ? "Listed" : "In collection"}
                          </span>
                          {(c.binder || c.storageLocation) && <span className="catalog-binder">{[c.binder, c.storageLocation].filter(Boolean).join(" · ")}</span>}
                        </span>
                      </span>
                      <span className="catalog-card-price">
                        <span>{value === null ? "Awaiting pricing" : "Est. value"}</span>
                        <strong>{value === null ? "—" : fmtShort(value)}</strong>
                      </span>
                      <IconChevron className="catalog-chevron" size={16} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {pageControls}
          <section className="card catalog-export" aria-label="Export collection">
            <div>
              <h2>Export collection</h2>
              <p>CSV includes all {catalog.length} cards. Insurance covers owned cards. Review individual eBay rows before export.</p>
            </div>
            <div className="catalog-export-actions">
              <button className="btn btn-ghost btn-sm" onClick={() => download(genCSV(catalog), "cardvault.csv")}><IconDownload size={14} aria-hidden="true" /> CSV</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setExportOpen(!exportOpen)} aria-expanded={exportOpen}><IconDownload size={14} aria-hidden="true" /> Review eBay CSV</button>
              <button className="btn btn-ghost btn-sm" onClick={() => {
                const w = window.open("", "_blank");
                if (w) { w.document.write(genInsurancePDF(catalog, userName)); w.document.close(); setTimeout(() => w.print(), 500); }
                else toast.error("Popup blocked");
              }}><IconDownload size={14} aria-hidden="true" /> Insurance</button>
            </div>
          </section>
          {exportOpen && <EbayExport />}
        </>
      )}
      <CsvImport />
    </div>
  );
}
