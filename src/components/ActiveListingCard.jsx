import { useEffect, useState } from "react";
import { knownCost } from "../lib/valuation";
import DraftReview from "./DraftReview";
import { PLATFORMS, PLATFORM_FEES } from "../lib/constants";
import { isStubChannel, listingLifecycle } from "../lib/scanPublish";
import { fmtShort } from "../lib/utils";
import { IconCheck, IconX, Spinner } from "./Icons";
import ProfitWarning from "./ProfitWarning";

export default function ActiveListingCard({ listing: l, catalog, busyListingId, sellingId, sellPrice, setSellPrice, sellTracking, setSellTracking, repricingId, repriceVal, setRepriceVal, onPublish, onSync, onCrosspost, onSell, onStartSell, onReprice, onStartReprice, onEndListing, onCancelSell, onCancelReprice, getFeeRate = (platform) => PLATFORM_FEES[platform] || 0, timeLeft, highlighted = false }) {
  const tl = l.format === "auction" ? timeLeft(l.auctionEndDate) : null;
  const isUrgent = tl && !tl.includes("d") && !tl.includes("Ended") && parseInt(tl) < 60;
  const isSelling = sellingId === l.id;
  const isRepricing = repricingId === l.id;
  const feeRate = getFeeRate(l.platform);
  const basis = knownCost(catalog.find((c) => c.id === l.cardId) || {});
  const previewNet = sellPrice && basis != null ? (parseFloat(sellPrice) - (basis) - Math.round(parseFloat(sellPrice) * feeRate * 100) / 100 - (l.shipping || 0)) : null;
  // A stub publish (marketplace wasn't connected) must not lock the Publish
  // button — the user needs to re-publish for real after connecting.
  const isStubPublish = isStubChannel(l, { marketplace: l.platform, listingId: l.id });
  const lifecycle = listingLifecycle(l);
  const [reviewOpen, setReviewOpen] = useState(false);
  const supportsReview = l.platform === "ebay" && l.format !== "auction" && lifecycle === "draft";
  useEffect(() => {
    if (highlighted && supportsReview) setReviewOpen(true);
    if (!supportsReview) setReviewOpen(false);
  }, [highlighted, supportsReview]);
  const isPublished = !isStubPublish && ["live", "sold", "ended", "handoff"].includes(lifecycle);
  const publish = () => {
    const needsReview = ["needs_review", "publishing"].includes(lifecycle);
    if (needsReview && !window.confirm("Check eBay Seller Hub first. Have you confirmed this listing was NOT published? Retrying without checking can create a duplicate.")) return;
    onPublish(l.id, l.platform || "ebay", needsReview ? { confirmNotPublished: true } : {});
  };
  const lastSyncAt = l.lastSyncAt || l.last_sync_at;
  const lastSyncLabel = lastSyncAt && !Number.isNaN(new Date(lastSyncAt).getTime())
    ? `Synced ${new Date(lastSyncAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
    : null;

  return (
              <div key={l.id} id={`sf-rec-${l.id}`} className="card mb-8" style={{ borderColor: highlighted ? "var(--acc-solid)" : isSelling ? "var(--grn-brd)" : isUrgent ? "var(--red-brd)" : tl === "Ended" ? "var(--acc-brd)" : undefined }}>
                <div className="flex justify-between" style={{ alignItems: "start" }}>
                  <div>
                    <strong className="text-sm">{l.cardName}</strong>
                    <div className="text-xxs text-dim">{l.set} {l.number && `#${l.number}`}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="gold fw-800" style={{ fontSize: 18 }}>{fmtShort(l.currentBid || l.startPrice)}</div>
                    <div className="text-xxs text-dim">{PLATFORMS.find((p) => p.v === l.platform)?.l || l.platform}</div>
                  </div>
                </div>

                <div className="flex gap-6 items-center mt-8">
                  <span className={`badge ${l.format === "auction" ? "badge-acc" : "badge-grn"}`}>
                    {l.format === "auction" ? "Auction" : "BIN"}
                  </span>
                  {tl && (
                    <span className={`text-xxs fw-700 ${isUrgent ? "text-red" : tl === "Ended" ? "text-acc" : "text-dim"}`}>
                      {tl === "Ended" ? "Auction ended" : `Ends in ${tl}`}
                    </span>
                  )}
                  <span className="badge badge-dim">{({ live: "Live", draft: "Draft — not published", needs_review: "Needs review", publishing: "Publication in progress", handoff: "Partner handoff" })[lifecycle] || lifecycle}</span>
                  {lastSyncLabel && (
                    <span className="text-xxs text-dim">{lastSyncLabel}</span>
                  )}
                  {l.priceChanges?.length > 0 && (
                    <span className="text-xxs text-dim">{l.priceChanges.length} reprice{l.priceChanges.length > 1 ? "s" : ""}</span>
                  )}
                  <div className="flex-1" />
                  {!isSelling && !isRepricing && !reviewOpen && (
                    <>
                      <button className="btn btn-ghost btn-sm" disabled={busyListingId === l.id || isPublished} onClick={supportsReview ? () => setReviewOpen(true) : publish}>
                        {busyListingId === l.id ? <Spinner size={12} /> : isPublished ? "Published / handed off" : supportsReview ? "Review & publish" : ["needs_review", "publishing"].includes(lifecycle) ? "Review and retry" : "Publish"}
                      </button>
                      <button className="btn btn-ghost btn-sm" disabled={busyListingId === l.id} onClick={() => onSync(l.id, l.platform || "ebay")}>
                        Sync
                      </button>
                      <button className="btn btn-ghost btn-sm" disabled={busyListingId === l.id} onClick={() => onCrosspost(l.id)}>
                        Crosspost
                      </button>
                      {lifecycle === "draft" ? <button className="btn btn-primary btn-sm" onClick={() => onStartSell(l.id)}>
                        <IconCheck size={12} /> Sold
                      </button> : <span className="text-xs text-dim">Sync sales or end the listing before recording a separate sale.</span>}
                      <button className="btn btn-ghost btn-sm" onClick={() => onStartReprice(l.id)}>
                        Reprice
                      </button>
                      <button className="btn btn-ghost btn-sm" style={{ color: "var(--red)" }} onClick={() => onEndListing(l.id)}><IconX size={12} /></button>
                    </>
                  )}
                </div>

                {reviewOpen && supportsReview && <DraftReview listing={l} card={catalog.find((card) => card.id === l.cardId)} onClose={() => setReviewOpen(false)} />}

                {/* Inline sale confirmation */}
                {isSelling && (
                  <div className="fade mt-10" style={{ padding: 12, background: "var(--grn-bg)", borderRadius: "var(--radius)", border: "1px solid var(--grn-brd)" }}>
                    <div className="lbl" style={{ color: "var(--grn)" }}>Confirm Sale</div>
                    <div className="form-grid mt-6">
                      <label className="fld">
                        <span className="text-xxs text-dim">Sale Price (CAD)</span>
                        <input className="inp fw-800" type="number" step="0.01" value={sellPrice} onChange={(e) => setSellPrice(e.target.value)} autoFocus style={{ fontSize: 18 }} />
                      </label>
                      <label className="fld">
                        <span className="text-xxs text-dim">Tracking # (optional)</span>
                        <input className="inp" placeholder="CP123456789CA" maxLength={120} value={sellTracking} onChange={(e) => setSellTracking(e.target.value)} />
                      </label>
                    </div>
                    {sellPrice && basis == null && <p className="text-xs text-dim">Add acquisition cost to calculate profit.</p>}
                    {previewNet != null && (
                      <div className="flex justify-between items-center mt-8 text-xs">
                        <span className="text-dim">
                          Fees: {fmtShort(parseFloat(sellPrice) * feeRate)} ({(feeRate * 100).toFixed(1)}%)
                          {" "}&middot; Ship: {fmtShort(l.shipping || 0)}
                        </span>
                        <span className="fw-800" style={{ fontSize: 15, color: previewNet >= 0 ? "var(--grn)" : "var(--red)" }}>
                          Net: {previewNet >= 0 ? "+" : ""}{fmtShort(previewNet)}
                        </span>
                      </div>
                    )}
                    {previewNet != null && previewNet < 0 && <ProfitWarning price={parseFloat(sellPrice)} costBasis={basis} feeRate={feeRate} shipping={l.shipping || 0} />}
                    <div className="flex gap-8 mt-8">
                      <button className="btn btn-success btn-sm flex-1" disabled={busyListingId === l.id} onClick={() => onSell(l.id, sellPrice, sellTracking)}>
                        {busyListingId === l.id ? <Spinner size={12} /> : <IconCheck size={12} />} Confirm Sale
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={onCancelSell}>Cancel</button>
                    </div>
                  </div>
                )}

                {/* Inline reprice */}
                {isRepricing && (
                  <div className="fade mt-10" style={{ padding: 12, background: "var(--acc-bg)", borderRadius: "var(--radius)", border: "1px solid var(--acc-brd)" }}>
                    <div className="lbl">Reprice</div>
                    <div className="flex gap-8 items-center mt-6">
                      <span className="text-xxs text-dim" style={{ textDecoration: "line-through" }}>{fmtShort(l.startPrice)}</span>
                      <span className="text-xs">&rarr;</span>
                      <input className="inp fw-700" type="number" step="0.01" value={repriceVal} onChange={(e) => setRepriceVal(e.target.value)} autoFocus style={{ maxWidth: 120 }} />
                      <button className="btn btn-primary btn-sm" onClick={() => onReprice(l.id)}>Update</button>
                      <ProfitWarning price={parseFloat(repriceVal)} costBasis={basis} feeRate={feeRate} shipping={l.shipping || 0} />
                      <button className="btn btn-ghost btn-sm" onClick={onCancelReprice}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
  );
}
