import { useState, useEffect, useRef } from "react";
import { useToast } from "./Toast";
import { PLATFORMS } from "../lib/constants";
import { useFeeModels } from "../hooks/useFeeModels";
import { condOf, fmtShort, uid } from "../lib/utils";
import { listingLifecycle } from "../lib/scanPublish";
import { buildManualSaleFulfillment, hydrateManualSale } from "../lib/salesViewState";
import { toggleCardListing } from "../lib/cardDetailState";
import { useData } from "../lib/DataContext";
import { decisionsAPI, automationAPI, itemsAPI, salesAPI, listingsAPI } from "../lib/api";
import { calculateGrade, gradeToTerm, generateConditionReport } from "../lib/grading";
import CollectionEditor from "./CollectionEditor";
import CardValuation, { ExpensePreview } from "./CardValuation";
import { cardEstimate, knownCost, pricingIdentity } from "../lib/valuation";
import { normalizeDraftCondition, conditionLabel } from "../lib/batchDraft";
import { aiGradePredict } from "../lib/ai";
import { IconBack, IconTrash, IconCheck, IconSearch, IconPlus, IconZap, IconShield, IconCopy, Spinner, Skeleton } from "./Icons";
import { estimateDraftOutcome } from "../lib/sellingEstimate";


function DetailPhoto({ src, side, name }) {
  const [failedSrc, setFailedSrc] = useState(null);
  if (src && src !== failedSrc) {
    return <img src={src} alt={`${side} of ${name}`} className="img-preview"
      style={{ height: 200, maxWidth: "100%", objectFit: "contain", boxShadow: "var(--shadow-lg)" }}
      onError={() => setFailedSrc(src)} />;
  }
  return (
    <div className="flex items-center justify-center gap-8 text-dim text-sm"
      style={{ width: 145, height: 200, flexDirection: "column", border: "1px dashed var(--brd2)", borderRadius: "var(--radius)" }}>
      <IconCopy size={24} aria-hidden="true" />
      <span>{src ? `${side} photo unavailable` : `No ${side.toLowerCase()} photo`}</span>
    </div>
  );
}

export default function CardDetail({ detail, detailFrontImg, detailBackImg, catalog, setCatalog, listings, setListings, onBack }) {
  const toast = useToast();
  const { getFeeRate } = useFeeModels();
  const { useServer, queueManualSale, hydrateCollections, flushSync } = useData() || {};
  const [editing, setEditing] = useState(false);
  const reserved = detail.listingStatus === "group_draft";
  const [gradePred, setGradePred] = useState(null);
  const [predicting, setPredicting] = useState(false);
  const [salePrice, setSalePrice] = useState("");
  const [salePlatform, setSalePlatform] = useState("ebay");
  const [saleFees, setSaleFees] = useState("");
  const [saleShipping, setSaleShipping] = useState("");
  const [showQuickList, setShowQuickList] = useState(false);
  const [quickListPlatform, setQuickListPlatform] = useState("ebay");
  const [quickListPrice, setQuickListPrice] = useState("");
  const [buyerShipping, setBuyerShipping] = useState("4.99");
  const [quickListFormat] = useState("fixed");
  const [decisions, setDecisions] = useState([]);
  const [decisionLoading, setDecisionLoading] = useState(false);
  const [autoIdPricing, setAutoIdPricing] = useState(false);
  const [autoIdResult, setAutoIdResult] = useState(null);
  const [autoGrading, setAutoGrading] = useState(null);
  const [autoDuplicates, setAutoDuplicates] = useState(null);
  const isListed = detail?.status === "listed" || (detail?.listedOn || []).length > 0;
  const saleAttempt = useRef(null);
  const saleInFlight = useRef(false);
  const [savingSale, setSavingSale] = useState(false);
  const requiresSync = listings?.some((row) => row.cardId === detail?.id &&
    ["live", "publishing", "needs_review", "handoff"].includes(listingLifecycle(row)));
  const activeListing = listings?.find((l) => l.cardId === detail?.id && l.status === "active");

  const listedOnJoined = (detail?.listedOn || []).join("|");

  useEffect(() => {
    let cancelled = false;
    if (!detail?.id) {
      setDecisions([]);
      return undefined;
    }

    setDecisionLoading(true);
    decisionsAPI
      .evaluate({ subjectType: "inventory_item", subjectId: detail.id, persist: false })
      .then((result) => {
        if (!cancelled) setDecisions(Array.isArray(result) ? result : []);
      })
      .catch(() => {
        if (!cancelled) setDecisions([]);
      })
      .finally(() => {
        if (!cancelled) setDecisionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detail?.id, detail?.status, listedOnJoined]);
  const toggleListed = (id, platform) => {
    setCatalog((p) => p.map((c) => c.id === id ? toggleCardListing(c, platform) : c));
  };

  const markSold = async (id) => {
    if (reserved || requiresSync || saleInFlight.current) return;
    const card = catalog.find((entry) => entry.id === id);
    if (!card || card.status === "sold") return;
    if (!salePrice || [salePrice, saleFees, saleShipping].some((value) => !Number.isFinite(Number(value)) || Number(value) < 0)) {
      toast.error("Enter a valid sale price and non-negative costs");
      return;
    }
    const listing = activeListing || { id: null, cardId: id, cardName: card.name, platform: salePlatform };
    const attempt = buildManualSaleFulfillment({
      previousAttempt: saleAttempt.current,
      idFactory: uid,
      listing: { ...listing, shipping: saleShipping === "" ? listing.shipping : Number(saleShipping) },
      card,
      feeRate: activeListing ? getFeeRate(listing.platform) : 0,
      fees: saleFees === "" ? undefined : Number(saleFees),
      salePrice,
    });
    saleAttempt.current = attempt;
    saleInFlight.current = true;
    setSavingSale(true);
    try {
      if (useServer) {
        await flushSync();
        const saved = await salesAPI.recordManual(attempt);
        hydrateManualSale(hydrateCollections, saved);
      } else {
        await queueManualSale(attempt);
      }
      saleAttempt.current = null;
      setSalePrice(""); setSaleFees(""); setSaleShipping("");
      if (useServer) toast.success(`Sold: ${card.name}. Order queued for shipping.`);
      else toast.info("Sale and order saved on this device. Reconnect to sync before shipping.");
    } catch (error) {
      toast.error(`Sale could not be confirmed. ${error.message}`);
    } finally {
      saleInFlight.current = false;
      setSavingSale(false);
    }
  };

  const quickListAttempt = useRef(null);
  const quickList = async (id) => {
    if (quickListAttempt.current?.busy) return;
    if (buyerShipping === "" || !Number.isFinite(Number(buyerShipping)) || +buyerShipping < 0) {
      toast.error("Enter the shipping charge to the buyer, including zero for free shipping.");
      return;
    }
    if (!Number.isFinite(Number(quickListPrice)) || Number(quickListPrice) <= 0) { toast.error("Enter a positive price"); return; }
    const card = catalog.find((entry) => entry.id === id);
    if (!card) return;
    if (!quickListAttempt.current) quickListAttempt.current = { id: uid(), busy: false };
    quickListAttempt.current.busy = true;
    const listing = {
      id: quickListAttempt.current.id, cardId: id, cardName: card.name, set: card.set, number: card.number,
      platform: quickListPlatform, format: quickListFormat, startPrice: Number(quickListPrice),
      buyNowPrice: null, auctionEndDate: null, shipping: Number(buyerShipping), currentBid: null,
      status: "draft", publishStatus: "draft", notes: "", createdAt: new Date().toISOString(),
    };
    try {
      if (useServer) {
        if ((await flushSync()).pendingCount) throw new Error("Finish syncing before creating a draft.");
        const saved = await listingsAPI.create(listing);
        hydrateCollections({ listings: [saved] }, { merge: true });
      } else setListings((previous) => [listing, ...previous.filter((entry) => entry.id !== listing.id)]);
      setShowQuickList(false);
      setQuickListPrice("");
      quickListAttempt.current = null;
      toast.info(`Draft saved for ${card.name}. Open Sales to review and publish.`);
    } catch (error) {
      quickListAttempt.current.busy = false;
      toast.error(`Draft save failed: ${error.message}. Your price is retained for retry.`);
    }
  };

  const doDelete = async () => {
    if (!window.confirm("Delete this card?")) return;
    await onBack(detail.id);
  };


  const runAutoIdentifyPrice = async (id) => {
    setAutoIdPricing(true);
    setAutoIdResult(null);
    try {
      if ((await flushSync()).pendingCount) throw new Error("Finish syncing first.");
      const result = await automationAPI.identifyAndPrice(id, {});
      hydrateCollections({ catalog: [await itemsAPI.get(id)] }, { merge: true });
      setAutoIdResult(result);
      if (result.pricing?.outcome === "unavailable") toast.info("Identification complete. No new matching price data.");
      else toast.success("Identification complete. Check the price references.");
    } catch (e) {
      toast.error("Auto ID failed: " + e.message);
    } finally {
      setAutoIdPricing(false);
    }
  };

  const runAutoGrading = async (id) => {
    try {
      const result = await automationAPI.grading({ itemId: id });
      setAutoGrading(result);
    } catch (e) {
      toast.error("Grading analysis failed: " + e.message);
    }
  };

  const runAutoDuplicates = async (id) => {
    try {
      const result = await automationAPI.duplicates({ itemId: id });
      setAutoDuplicates(result);
    } catch (e) {
      toast.error("Duplicate check failed: " + e.message);
    }
  };

  const doPredictGrade = async () => {
    if (!detailFrontImg) return;
    setPredicting(true); setGradePred(null);
    const r = await aiGradePredict(detailFrontImg);
    if (r) setGradePred(r); else toast.error("Grade prediction failed");
    setPredicting(false);
  };

  if (editing) return <CollectionEditor card={detail} images={{ front: detailFrontImg, back: detailBackImg }}
    close={() => { setEditing(false); setAutoIdResult(null); }} />;
  const quickListFeeRate = getFeeRate(quickListPlatform);
  const preview = buyerShipping === "" ? null : estimateDraftOutcome({ price: quickListPrice,
    buyerShipping, costBasis: knownCost(detail), costKnown: knownCost(detail) != null, feeRate: quickListFeeRate });

  return (
      <div className="slide-up">
        <button className="btn btn-ghost btn-sm mb-10" onClick={() => onBack(null)}>
          <IconBack size={14} /> Back
        </button>

        <button className="btn btn-primary btn-sm mb-10" onClick={() => setEditing(true)}>Edit card</button>
        {reserved && <p className="card">Reserved in a group draft. Release in Batch before selling separately.</p>}

        <div className="flex flex-wrap gap-10 justify-center mb-10">
          <DetailPhoto key={`${detail.id}-front`} src={detailFrontImg} side="Front" name={detail.name} />
          {(detail.backImgId || detailBackImg) &&
            <DetailPhoto key={`${detail.id}-back`} src={detailBackImg} side="Back" name={detail.name} />}
        </div>

        <h2 className="gold text-center" style={{ fontSize: 24, fontWeight: 900, margin: "8px 0" }}>{detail.name}</h2>
        <div className="text-center text-sm text-dim mb-12">{[detail.set, detail.year, detail.number && `#${detail.number}`, detail.parallel, detail.serialNumber, detail.gradingCompany, detail.grade, detail.certNumber].filter(Boolean).join(" \u00b7 ")}</div>

        <p className="text-center text-sm mb-12">{[detail.binder, detail.storageLocation].filter(Boolean).join(" · ")}</p>
        <div className="card-hero mb-10">
          <div className="stat-grid">
            <div className="stat-item">
              <div className="lbl">Condition</div>
              <span style={{ color: condOf(detail.condition).c, fontWeight: 700, fontSize: 15 }}>{detail.grade || (detail.conditionKnown === false || detail.conditionKnown === 0 ? "Uninspected" : conditionLabel(normalizeDraftCondition(detail.condition)))}</span>
            </div>
            <div className="stat-item">
              <div className="lbl">Value</div>
              <span className="gold stat-value">{cardEstimate(detail) == null ? "—" : fmtShort(cardEstimate(detail))}</span>
            </div>
            <div className="stat-item">
              <div className="lbl">Status</div>
              <span className={`badge ${detail.status === "sold" ? "badge-grn" : detail.status === "listed" ? "badge-acc" : "badge-dim"}`}>
                {detail.status || "inventory"}{detail.listedOn?.length > 0 && ` (${detail.listedOn.join(", ")})`}
              </span>
            </div>
            <div className="stat-item">
              <div className="lbl">Cost</div>
              <span style={{ fontSize: 15 }}>{knownCost(detail) != null ? fmtShort(knownCost(detail)) : "\u2014"}</span>
            </div>
          </div>
        </div>

        <CardValuation key={pricingIdentity(detail)} card={detail} catalog={catalog} remote={autoIdResult} />
        <ExpensePreview key={JSON.stringify([detail.id, knownCost(detail), cardEstimate(detail)])} card={detail} getFeeRate={getFeeRate} />

        <div className="card mb-10">
          <div className="flex justify-between items-center">
            <div className="lbl" style={{ margin: 0 }}>Decision Engine</div>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setDecisionLoading(true);
                decisionsAPI.evaluate({ subjectType: "inventory_item", subjectId: detail.id, persist: false })
                  .then((result) => setDecisions(Array.isArray(result) ? result : []))
                  .catch(() => toast.error("Decision refresh failed"))
                  .finally(() => setDecisionLoading(false));
              }}
            >
              <IconZap size={12} /> Refresh
            </button>
          </div>
          {decisionLoading ? (
            <div className="mt-8"><Skeleton h={52} /></div>
          ) : decisions.length === 0 ? (
            <div className="text-xs text-dim mt-8">No recommendations yet.</div>
          ) : (
            <div className="mt-8">
              {decisions
                .filter((decision) => !(isListed && decision.decisionType === "listing_readiness"))
                .slice(0, 4)
                .map((decision) => (
                <div key={`${decision.decisionType}-${decision.recommendation}`} className="card mb-6" style={{ padding: 10 }}>
                  <div className="flex justify-between items-center gap-8">
                    <strong className="text-xs" style={{ textTransform: "capitalize" }}>
                      {decision.recommendation.replace(/_/g, " ")}
                    </strong>
                    <span className="badge badge-acc">{Math.round((decision.confidence || 0) * 100)}%</span>
                  </div>
                  <div className="text-xxs text-dim mt-4">{decision.explanation}</div>
                  {decision.suggestedAction?.type && (
                    <div className="text-xxs fw-700 mt-4" style={{ color: "var(--acc)" }}>
                      Next: {decision.suggestedAction.type.replace(/_/g, " ")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card mb-10">
          <div className="flex justify-between items-center">
            <div className="lbl" style={{ margin: 0 }}>Listed On</div>
            {detail.status !== "sold" && !reserved && !isListed && !listings.some((row) => row.cardId === detail.id && row.status !== "ended") && (
              <button className="btn btn-primary btn-sm" onClick={() => { setShowQuickList(!showQuickList); setQuickListPrice(cardEstimate(detail) ? String(cardEstimate(detail)) : ""); }}>
                <IconPlus size={12} /> Create draft
              </button>
            )}
          </div>
          <div className="chip-row mt-6">
            {PLATFORMS.map((p) => (
              <button key={p.v} onClick={() => toggleListed(detail.id, p.v)}
                disabled={reserved || detail.status === "sold"} aria-pressed={(detail.listedOn || []).includes(p.v)}
                className={`chip ${(detail.listedOn || []).includes(p.v) ? "active" : ""}`}>
                {p.l}{(detail.listedOn || []).includes(p.v) ? " \u2713" : ""}
              </button>
            ))}
          </div>

          {/* Create draft form */}
          {showQuickList && !reserved && detail.status !== "sold" && (
            <div className="fade mt-10" style={{ padding: 12, background: "var(--acc-bg)", borderRadius: "var(--radius)", border: "1px solid var(--acc-brd)" }}>
              <div className="form-grid mt-4">
                <label className="fld">
                  <span className="text-xxs text-dim">Platform</span>
                  <select className="inp" value={quickListPlatform} onChange={(e) => setQuickListPlatform(e.target.value)}>
                    {PLATFORMS.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
                  </select>
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Price (CAD)</span>
                  <input className="inp fw-700" type="number" step="0.01" value={quickListPrice} onChange={(e) => setQuickListPrice(e.target.value)} autoFocus />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Buyer shipping (CAD)</span>
                  <input className="inp" type="number" min="0" step=".01" value={buyerShipping} onChange={(e) => setBuyerShipping(e.target.value)} />
                </label>
              </div>
              {preview && <p className="text-xxs text-dim mt-6">
                {fmtShort(preview.proceedsBeforePostage)} after {(quickListFeeRate * 100).toFixed(1)}% fees, before postage and other expenses.
                {" "}Use the net proceeds calculator above for the full estimate.
              </p>}
              <div className="flex gap-8 mt-8">
                <button className="btn btn-primary btn-sm flex-1" onClick={() => quickList(detail.id)}>
                  <IconCheck size={12} /> Create Listing
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setShowQuickList(false)}>Cancel</button>
              </div>
            </div>
          )}
        </div>

        {detail.frontImgId && (
          <div className="card mb-10">
            <div className="lbl">AI Grade Predictor</div>
            <button className="btn btn-primary btn-sm mt-6" onClick={doPredictGrade} disabled={predicting}>
              {predicting ? <Spinner size={14} /> : <IconShield size={14} />} Predict PSA Grade
            </button>
            {gradePred && (() => {
              const scores = {
                centering: parseFloat(gradePred.centering?.score) || 0,
                corners: parseFloat(gradePred.corners?.score) || 0,
                edges: parseFloat(gradePred.edges?.score) || 0,
                surface: parseFloat(gradePred.surface?.score) || 0,
              };
              const calc = calculateGrade(scores);
              const term = calc ? gradeToTerm(calc.final) : null;
              return (
                <div className="fade mt-10">
                  <div className="flex items-center gap-10 flex-wrap">
                    <span className="gold" style={{ fontSize: 32, fontWeight: 900 }}>PSA {gradePred.predictedGrade}</span>
                    <span className={`badge ${gradePred.confidence === "high" ? "badge-grn" : "badge-acc"}`}>{gradePred.confidence}</span>
                  </div>

                  {calc && (
                    <div className="glass mt-10" style={{ padding: 14, borderRadius: "var(--radius)" }}>
                      <div className="lbl mb-8">Calculated Grades</div>
                      <div className="form-grid-3">
                        {[["Floor", calc.floor], ["Weighted", calc.weighted], ["Final", calc.final]].map(([label, val]) => (
                          <div key={label} className="stat-item">
                            <div className="text-xxs text-dim">{label}</div>
                            <div style={{ fontSize: label === "Final" ? 22 : 20, fontWeight: label === "Final" ? 900 : 800, color: gradeToTerm(val).color }}>{val}</div>
                          </div>
                        ))}
                      </div>
                      {term && (
                        <div className="text-center mt-8">
                          <span className="fw-700" style={{ fontSize: 14, color: term.color }}>{term.term}</span>
                          <span className="text-xxs text-dim" style={{ marginLeft: 8 }}>{term.action}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="form-grid mt-10">
                    {["centering", "corners", "edges", "surface"].map((k) => gradePred[k] && (
                      <div key={k} className="card" style={{ padding: 10 }}>
                        <div className="flex justify-between items-center">
                          <span className="text-xs fw-700" style={{ textTransform: "capitalize" }}>{k}</span>
                          <span className="fw-800" style={{ fontSize: 16, color: gradeToTerm(parseFloat(gradePred[k].score) || 0).color }}>{gradePred[k].score}</span>
                        </div>
                        <div className="text-xxs text-dim mt-4">{gradePred[k].notes}</div>
                        <div className="text-xxs text-dim mt-4">Weight: {k === "corners" || k === "surface" ? "30%" : "20%"}</div>
                      </div>
                    ))}
                  </div>
                  {gradePred.recommendation && <div className="text-sm text-acc fw-600 mt-10">{gradePred.recommendation}</div>}
                  {calc && (
                    <button className="btn btn-outline btn-sm btn-full mt-10" onClick={async () => {
                      const report = generateConditionReport(scores);
                      try { await navigator.clipboard.writeText(report); toast.success("Condition report copied"); }
                      catch { toast.error("Copy failed"); }
                    }}><IconCopy size={12} /> Copy eBay Condition Report</button>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        <div className="card mb-10">
          <div className="lbl">Automation</div>
          <div className="form-grid-3 mt-6">
            <button className="btn btn-outline btn-sm" onClick={() => runAutoIdentifyPrice(detail.id)} disabled={autoIdPricing || reserved || !useServer || isListed || detail.status === "sold"}>
              {autoIdPricing ? <Spinner size={12} /> : <IconZap size={12} />} ID + Price
            </button>
            <button className="btn btn-outline btn-sm" onClick={() => runAutoGrading(detail.id)}>
              <IconShield size={12} /> Grading ROI
            </button>
            <button className="btn btn-outline btn-sm" onClick={() => runAutoDuplicates(detail.id)}>
              <IconSearch size={12} /> Duplicates
            </button>
          </div>
          {autoIdResult && (
            <div className="fade mt-8">
              <div className="text-xs fw-700">ID Result: <span style={{ color: "var(--acc)" }}>{autoIdResult.identification?.recommendation?.replace(/_/g, " ") || "complete"}</span></div>
              {autoIdResult.pricing?.suggestedPrice > 0 && (
                <div className="text-xs mt-4">Suggested: <span className="gold fw-700">{fmtShort(autoIdResult.pricing.suggestedPrice)}</span> ({autoIdResult.pricing.pricingConfidence + " confidence"})</div>
              )}
            </div>
          )}
          {autoGrading && (
            <div className="fade mt-8">
              {Array.isArray(autoGrading) && autoGrading.length > 0 ? (
                <div className="text-xs">
                  <span className="fw-700">{autoGrading[0].recommendation?.replace(/_/g, " ")}</span>
                  {autoGrading[0].estimatedRoi != null && <span className="text-dim"> — ROI: {Number(autoGrading[0].estimatedRoi).toFixed(0)}%</span>}
                </div>
              ) : (
                <div className="text-xs text-dim">No grading recommendation</div>
              )}
            </div>
          )}
          {autoDuplicates && (
            <div className="fade mt-8">
              {Array.isArray(autoDuplicates) && autoDuplicates.length > 0 ? (
                <div className="text-xs">{autoDuplicates.length} duplicate group(s) found — <span className="text-acc fw-700">{autoDuplicates[0].suggestedAction?.replace(/_/g, " ")}</span></div>
              ) : (
                <div className="text-xs text-dim">No duplicates found</div>
              )}
            </div>
          )}
        </div>

        {reserved ? null : detail.status !== "sold" && requiresSync ? (
          <p className="card text-xs">Sync the order in Sales or end the live listing before recording a separate sale.</p>
        ) : detail.status !== "sold" ? (
          <div className="card mb-10">
            <div className="lbl">Mark as Sold</div>
            <div className="form-grid mt-6">
              <input className="inp" type="number" step="0.01" placeholder="Sale price CAD" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} />
              <select className="inp" disabled={!!activeListing} value={activeListing?.platform ?? salePlatform} onChange={(e) => setSalePlatform(e.target.value)}>
                {PLATFORMS.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
              </select>
              <input className="inp" type="number" step="0.01" placeholder="Fees $" value={saleFees} onChange={(e) => setSaleFees(e.target.value)} />
              <input className="inp" type="number" step="0.01" placeholder="Shipping $" value={saleShipping} onChange={(e) => setSaleShipping(e.target.value)} />
            </div>
            <button className="btn btn-success btn-sm mt-8" disabled={savingSale} onClick={() => markSold(detail.id)}>
              <IconCheck size={14} /> Mark Sold
            </button>
          </div>
        ) : (
          <div className="card mb-10" style={{ borderColor: "var(--grn-brd)" }}>
            <span className="badge badge-grn" style={{ fontSize: 14, padding: "6px 14px" }}>
              <IconCheck size={14} /> SOLD{detail.soldPlatform ? ` on ${detail.soldPlatform}` : ""}{detail.soldPrice ? ` for ${fmtShort(detail.soldPrice)} CAD` : ""}
            </span>
          </div>
        )}

        {!reserved && !isListed && detail.status !== "sold" && !listings.some((row) => row.cardId === detail.id && row.status !== "ended") &&
          <button className="btn btn-danger btn-sm" onClick={doDelete}><IconTrash size={14} /> Delete Card</button>}
      </div>
  );
}
