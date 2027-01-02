import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useData } from "../lib/DataContext";
import { itemsAPI, listingsAPI } from "../lib/api";
import { isDraftSaveRunning, subscribeDraftSave, listingPreparationIssue, proposedListingPrice, saveReviewedListingDrafts } from "../lib/sellerWorkflow";
import { loadData, saveData, loadString, saveString } from "../lib/storage";
import { CONDITIONS } from "../lib/constants";
import { fmtShort, uid } from "../lib/utils";
import { Spinner } from "./Icons";
import { useFeeModels } from "../hooks/useFeeModels";
import { matchScore } from "../lib/search/globalSearch";
import { inspectedCondition } from "../lib/listingContent";
import { knownCost } from "../lib/valuation";
import { estimateDraftOutcome } from "../lib/sellingEstimate";

export default function DraftPreparation({ cards, onNavigate, onWorkStarted }) {
  const { catalog, listings, orders, setCatalog, setListings, useServer, hydrateCollections } = useData();
  const { getFeeRate } = useFeeModels(useServer);
  const [restored] = useState(() => loadData("seller_preparation", {}));
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const [offset, setOffset] = useState(0);
  const filtered = useMemo(() => search ? cards.filter((card) => matchScore(card, search)) : cards, [cards, search]);
  const pageSize = 40;
  const start = Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / pageSize) * pageSize));
  const page = filtered.slice(start, start + pageSize);
  const [selected, setSelected] = useState(new Set(restored.selected || []));
  const [prices, setPrices] = useState(restored.prices || {});
  const [conditions, setConditions] = useState(restored.conditions || {});
  const [shipping, setShipping] = useState(() => loadString("seller_draft_shipping", "4.99"));
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(isDraftSaveRunning);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const ids = useRef(new Map(loadData("seller_draft_ids", [])));
  const saving = useRef(false);
  const mounted = useRef(true);
  const priceFor = (card) => prices[card.id] ?? proposedListingPrice(card);
  const reviewedCard = (card) => ({ ...card, condition: conditions[card.id] ?? inspectedCondition(card)?.value ?? "" });
  const selectedCards = cards.filter((card) => selected.has(card.id));
  const validCards = page.filter((card) => !listingPreparationIssue(reviewedCard(card), priceFor(card)));
  const invalid = selectedCards.some((card) => listingPreparationIssue(reviewedCard(card), priceFor(card)));
  const outcomeFor = (card) => estimateDraftOutcome({
    price: priceFor(card), buyerShipping: shipping, feeRate: getFeeRate("ebay"), costBasis: knownCost(card) ?? 0, costKnown: knownCost(card) !== null,
  });
  const selectedOutcomes = selectedCards.map(outcomeFor).filter(Boolean);
  const selectedWithCost = selectedOutcomes.filter((outcome) => outcome.hasCostBasis).length;
  const selectedProfit = selectedOutcomes.filter((outcome) => outcome.hasCostBasis)
    .reduce((total, outcome) => total + outcome.profitBeforePostage, 0);

  useEffect(() => {
    mounted.current = true;
    setBusy(isDraftSaveRunning());
    const unsubscribe = subscribeDraftSave(setBusy);
    return () => { mounted.current = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!saveData("seller_preparation", { selected: [...selected], prices, conditions })) setError("Your draft edits could not be saved on this device. Keep this screen open.");
  }, [selected, prices, conditions]);

  const edit = (fn) => {
    onWorkStarted();
    setReviewed(false);
    setError("");
    fn();
  };

  const save = async () => {
    if (saving.current || isDraftSaveRunning() || !reviewed || invalid || selectedCards.length === 0) return;
    saving.current = true;
    setBusy(true);
    setError("");
    onWorkStarted();
    try {
      const next = await saveReviewedListingDrafts({
        selections: selectedCards.map((card) => ({ cardId: card.id, price: priceFor(card), condition: reviewedCard(card).condition })),
        catalog, listings, orders, shipping, ids: ids.current, idFactory: uid, useServer, itemsAPI, listingsAPI,
        shouldContinue: () => mounted.current,
        persistIds: (entries) => { if (!saveData("seller_draft_ids", entries)) throw new Error("Cannot save retry information on this device. Free some storage before saving drafts."); },
        onSaved: (listing, card) => {
          if (!mounted.current) throw new Error("Return to Prepare cards to recover this draft.");
          // Update only the reviewed card. The rendered collection may also
          // contain pending sale previews that must never become generic edits.
          if (useServer) hydrateCollections({ catalog: [card], listings: [listing] }, { merge: true });
          else {
            setCatalog((prior) => prior.map((row) => row.id === card.id ? { ...row, condition: card.condition, conditionKnown: true } : row));
            setListings((prior) => [listing, ...prior.filter((row) => row.id !== listing.id)]);
          }
        },
      });
      if (!mounted.current) return;
      setResult(next);
      setSelected(new Set(next.failed.map((entry) => entry.cardId)));
      setReviewed(false);
      // Only persist a valid, successfully used preference.
      if (next.saved.length) saveString("seller_draft_shipping", shipping);
    } catch (failure) { if (mounted.current) setError(failure.message); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  };

  return (
    <section className="seller-preparation" aria-label="Prepare eBay drafts" aria-busy={busy}>
      {cards.length > 0 && <p>Prepare eBay Buy It Now drafts. Review the exact copy, condition and asking price. Saving a draft keeps it private.</p>}
      {result && <div className="seller-result" role="status">
        <strong>{result.saved.length} draft{result.saved.length === 1 ? "" : "s"} saved{!useServer && " on this device"}.</strong> {result.failed.length > 0 && `${result.failed.length} still need attention.`}
        {result.saved.length > 0 && <button className="btn btn-outline" onClick={() => onNavigate({ view: "sales", focus: { type: "listing", id: result.saved[0].id } })}>Review saved drafts</button>}
      </div>}
      {error && <p role="alert" className="text-red">{error}</p>}
      {cards.length === 0 ? <p>No cards waiting for a draft. Scan another batch or review your saved drafts.</p> : <>
        {cards.length > pageSize && <div className="seller-pager">
          <input className="inp" type="search" value={query} placeholder="Name, set, number or location" aria-label="Find a card to prepare"
            onChange={(e) => { setOffset(0); setQuery(e.target.value); setReviewed(false); }} />
          <span aria-live="polite">{filtered.length ? `${start + 1}–${start + page.length} of ${filtered.length}` : "No matches"}</span>
          <button className="btn btn-outline" disabled={!start} onClick={() => setOffset(start - pageSize)}>Previous</button>
          <button className="btn btn-outline" disabled={start + pageSize >= filtered.length} onClick={() => setOffset(start + pageSize)}>Next</button>
        </div>}
        <div className="seller-batch-controls">
          <label>Shipping per listing · CAD
            <input className="inp" type="number" min="0" step="0.01" value={shipping} disabled={busy} onChange={(event) => edit(() => setShipping(event.target.value))} />
          </label>
          <button className="btn btn-outline" disabled={busy || !validCards.length} onClick={() => edit(() => setSelected(new Set([...selected, ...validCards.map((card) => card.id)])))}>Select priced, inspected cards on this page</button>
          {selected.size > 0 && <button className="btn btn-ghost" disabled={busy} onClick={() => edit(() => setSelected(new Set()))}>Clear selection</button>}
        </div>
        <p className="seller-note">Shipping starts at your last saved amount. Check it for this batch. Price estimates are unverified.</p>
        {selectedWithCost > 0 && <div className="seller-profit-preview" role="status">
          <strong>{fmtShort(selectedProfit)} estimated profit before postage</strong>
          <span> across {selectedWithCost} selected card{selectedWithCost === 1 ? "" : "s"} with acquisition costs</span>
          {selectedWithCost < selectedOutcomes.length && <span> · {selectedOutcomes.length - selectedWithCost} missing acquisition cost</span>}
        </div>}
        <div className="seller-card-list" key={start + search}>
          {page.map((card) => {
            const issue = listingPreparationIssue(reviewedCard(card), priceFor(card));
            const failure = result?.failed.find((entry) => entry.cardId === card.id);
            const outcome = outcomeFor(card);
            return <div className="seller-prepare-row" key={card.id}>
              <label className="seller-card-select">
                <input type="checkbox" checked={selected.has(card.id)} disabled={busy} onChange={(event) => edit(() => setSelected((previous) => {
                  const next = new Set(previous);
                  if (event.target.checked) next.add(card.id); else next.delete(card.id);
                  return next;
                }))} />
                <span><strong>{card.name || "Unidentified card"}</strong><span className="seller-note">{[card.year, card.set, card.number && `#${card.number}`, card.parallel, card.storageLocation || card.binder].filter(Boolean).join(" · ")}</span></span>
              </label>
              <label className="seller-price">Asking price · CAD
                <input className="inp" aria-label={`Asking price for ${card.name || "unidentified card"}`} type="number" min="0.01" step="0.01" placeholder="Set price" value={priceFor(card)} disabled={busy} onChange={(event) => edit(() => setPrices((previous) => ({ ...previous, [card.id]: event.target.value })))} />
              </label>
              <label>Inspected condition
                <select className="inp" aria-label={`Condition for ${card.name || "unidentified card"}`} value={reviewedCard(card).condition || ""} disabled={busy} onChange={(event) => edit(() => setConditions((previous) => ({ ...previous, [card.id]: event.target.value })))}>
                  <option value="">Choose condition</option>
                  {CONDITIONS.map((condition) => <option key={condition.v} value={condition.v}>{condition.l}</option>)}
                </select>
              </label>
              <button className="btn btn-ghost" disabled={busy} onClick={() => onNavigate({ view: "cards", focus: { type: "card", id: card.id } })}>Review card</button>
              {outcome && <div className={`seller-row-profit ${outcome.hasCostBasis && outcome.profitBeforePostage < 0 ? "is-loss" : ""}`}>
                {outcome.hasCostBasis ? `${fmtShort(outcome.profitBeforePostage)} profit` : `${fmtShort(outcome.proceedsBeforePostage)} proceeds`} before postage
              </div>}
              {(issue || failure) && <div className="seller-row-issue">{issue || failure.error}</div>}
            </div>;
          })}
        </div>
        <div className="seller-save-bar">
          <label className="seller-card-select">
            <input type="checkbox" checked={reviewed} disabled={busy || !selectedCards.length || invalid} onChange={(event) => setReviewed(event.target.checked)} />
            <span>I checked all {selectedCards.length} selected cards across pages, their conditions, prices and shipping.</span>
          </label>
          <button className="btn btn-primary" disabled={busy || !reviewed || !selectedCards.length || invalid} onClick={save}>
            {busy && <Spinner size={16} />} {busy ? "Saving drafts…" : `Save ${selectedCards.length} draft${selectedCards.length === 1 ? "" : "s"}`}
          </button>
          <span className="seller-note">Drafts are reviewed and published from Sales.</span>
        </div>
      </>}
    </section>
  );
}
