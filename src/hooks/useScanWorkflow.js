import { gradingIssue } from "../lib/intakeReview";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useToast } from "../components/Toast";
import { useData } from "../lib/DataContext";
import { EMPTY_CARD, EMPTY_LISTING } from "../lib/constants";
import { checkLockedSuggestion } from "../lib/ocrMatch";
import { readSetLock } from "../lib/setLock";
import { identifyFromPhotos } from "../lib/identifyFromPhotos";
import { aiPrice, aiVisualSearch } from "../lib/ai";
import { useAutoIdentify } from "./useAutoIdentify";
import { applyScanIdentity, createScanIdentifier } from "./scanIdentification";
import { identificationAPI, imagesAPI, itemsAPI, listingsAPI, marketplacesAPI } from "../lib/api";
import { analyzeCentering, checkCvHealth } from "../lib/cvApi";
import { getPublishTarget, saveScanDraft } from "../lib/scanPublish";
import { buildDraftContent } from "../lib/listingContent";
import { findLikelyDuplicate } from "../lib/duplicateDetection";
import { catalogCardToItemPatch, describeCatalogCard } from "../lib/identificationDisplay";
import { computeDHash } from "../lib/phash";
import { saveImage, compressImage } from "../lib/storage";
import { fmtShort, uid } from "../lib/utils";

const MIN_CAPTURE_SHORT_EDGE = 600;
const CV_DETECTION_THRESHOLD = 0.6;

function readImageDimensions(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = dataUrl;
  });
}

function buildSavedCard({ id, card, frontImgId, backImgId, frontImgPhash, gradingData, cvResult, priceEst, priceHistory }) {
  const costBasisKnown = String(card.costBasis ?? "").trim() !== "" && Number.isFinite(Number(card.costBasis));
  return {
    ...card, id, costBasis: Number(card.costBasis) || 0, costBasisKnown,
    conditionKnown: Boolean(card.condition),
    frontImgId, backImgId, frontImgPhash: frontImgPhash || null,
    priceEstimate: { ...priceEst, costBasisKnown }, priceHistory,
    binder: card.binder || "", status: card.status || "inventory", listedOn: card.listedOn || [],
    ...(gradingData ? {
      centering: gradingData.centering, corners: gradingData.corners,
      edges: gradingData.edges, surface: gradingData.surface,
      projected_grade: gradingData.projected_grade, vault_status: gradingData.vault_status,
      condition_report: gradingData.condition_report,
    } : {}),
    ...(cvResult?.centering ? {
      cv_centering_lr: cvResult.centering.lr, cv_centering_tb: cvResult.centering.tb,
      cv_centering_score: cvResult.centering.score, cv_processed: 1,
    } : {}),
    createdAt: new Date().toISOString(),
  };
}

function buildListingRecord({ card, entry, listing }) {
  return {
    id: uid(), cardId: entry.id, cardName: card.name, set: card.set, number: card.number,
    cardSet: card.set, cardNumber: card.number,
    listingTitle: listing.title, listingDescription: listing.description,
    platform: listing.platform, format: "fixed", startPrice: parseFloat(listing.price),
    buyNowPrice: null, auctionEndDate: null, shipping: parseFloat(listing.shipping) || 0,
    currentBid: null, status: "draft", publishStatus: "draft", notes: "", createdAt: new Date().toISOString(),
  };
}

export function useScanWorkflow(onNavigate) {
  const toast = useToast();
  const { catalog, setCatalog, setListings, useServer, hydrateCollections, flushSync } = useData();
  const [step, setStep] = useState(0);
  const { enabled, provider, available, anthropicAvailable } = useAutoIdentify();
  const autoProvider = enabled ? provider : null;
  const [referenceMatch, setReferenceMatch] = useState(null);
  const [autoResult, setAutoResult] = useState(null);
  const [identified, setIdentified] = useState(false);
  const pairLock = useRef(null);
  const referenceCards = useRef(catalog);
  referenceCards.current = catalog;
  const [identifier] = useState(() => createScanIdentifier(
    (front, back, options) => identifyFromPhotos(front, back, { ...options, setLock: pairLock.current }, referenceCards.current), setAutoResult,
  ));
  const editedFields = useRef(new Set());
  const manualRequest = useRef(null);
  const [frontImg, setFrontImg] = useState(null);
  const [backImg, setBackImg] = useState(null);
  const [card, setCard] = useState({ ...EMPTY_CARD, condition: "" });
  const [searchQ, setSearchQ] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [status, setStatus] = useState("");
  const [priceEst, setPriceEst] = useState({ low: "", mid: "", high: "" });
  const [priceHistory, setPriceHistory] = useState([]);
  const [listing, setListing] = useState({ ...EMPTY_LISTING });
  const [showGrading, setShowGrading] = useState(false);
  const [gradingData, setGradingData] = useState(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(null);
  const [cvOnline, setCvOnline] = useState(false);
  const scanItemRef = useRef(null);
  const savingRef = useRef(false);
  const listingSubmissionRef = useRef(false);
  const listingDraftRef = useRef(null);
  const frontCaptureRef = useRef(0);
  const backCaptureRef = useRef(0);
  const [cvAnalyzing, setCvAnalyzing] = useState(false);
  const [cvResult, setCvResult] = useState(null);
  const [showCvOverlay, setShowCvOverlay] = useState(true);
  const [visualSearching, setVisualSearching] = useState(false);
  const [visualSearchResult, setVisualSearchResult] = useState(null);
  const [identificationResult, setIdentificationResult] = useState(null);
  const [matchConfidence, setMatchConfidence] = useState(null);

  useLayoutEffect(() => {
    identifier.configure(autoProvider, step === 0);
    if (manualRequest.current) {
      manualRequest.current.abort();
      manualRequest.current = null;
      setRecognizing(false);
      setStatus("");
    }
  }, [identifier, autoProvider, step]);
  useLayoutEffect(() => () => {
    identifier.reset();
    manualRequest.current?.abort();
  }, [identifier]);
  useLayoutEffect(() => {
    manualRequest.current?.abort();
    manualRequest.current = null;
    setRecognizing(false);
    setIdentified(false);
  }, [provider, enabled, available]);

  useEffect(() => { checkCvHealth().then(setCvOnline); }, []);
  const publishTarget = getPublishTarget(listing.platform, { useServer });

  async function processCapturedImage(dataUrl, side, isCurrent) {
    if (!dataUrl) return null;
    const { width, height } = await readImageDimensions(dataUrl);
    if (!isCurrent() || !width || !height) return null;
    const shortEdge = Math.min(width, height);
    if (shortEdge && shortEdge < MIN_CAPTURE_SHORT_EDGE) {
      toast.error(`${side} photo is low-res (${shortEdge}px) — move closer or use a better camera`);
    }
    if (!cvOnline) return dataUrl;
    try {
      const analysis = await analyzeCentering(dataUrl);
      if (!isCurrent()) return null;
      if (!analysis || !analysis.card_detected) {
        toast.error(`Couldn't detect card edges in ${side} photo — try a darker background`);
        return dataUrl;
      }
      if (Number(analysis.detection_confidence || 0) < CV_DETECTION_THRESHOLD) {
        toast.error(`${side} card detection low (${Math.round((analysis.detection_confidence || 0) * 100)}%) — consider retaking`);
      }
      if (side === "front" && analysis.centering) setCvResult(analysis);
      if (analysis.warped_image && Number(analysis.warp_quality || 0) >= 0.5) return analysis.warped_image;
      return dataUrl;
    } catch { return dataUrl; }
  }

  function changePhoto(side, dataUrl) {
    if (dataUrl && !(side === "front" ? backImg : frontImg)) pairLock.current = readSetLock();
    manualRequest.current?.abort();
    manualRequest.current = null;
    // A retake invalidates generated details and pricing, including a
    // previously accepted suggestion. Preserve the user's own edits.
    const edits = new Set(editedFields.current);
    setCard((previous) => applyScanIdentity(previous, {}, edits));
    setResults([]); setPriceHistory([]); setPriceEst({ low: "", mid: "", high: "" });
    setVisualSearchResult(null);
    setReferenceMatch(null);
    setIdentified(false);
    setRecognizing(false);
    setVisualSearching(false);
    setSearching(false);
    setMatchConfidence(null);
    setStatus("");
    return identifier.begin(side, dataUrl ? autoProvider : null);
  }

  async function captureFrontImg(dataUrl) {
    frontCaptureRef.current += 1;
    const captureId = frontCaptureRef.current;
    const finish = changePhoto("front", dataUrl);
    setCvAnalyzing(false); setCvResult(null); setDuplicateWarning(null);
    setFrontImg(dataUrl);
    if (!dataUrl) return;
    const processed = await processCapturedImage(dataUrl, "front", () => captureId === frontCaptureRef.current);
    if (captureId !== frontCaptureRef.current) return;
    if (processed && processed !== dataUrl) setFrontImg(processed);
    const phash = await computeDHash(processed || dataUrl);
    if (captureId !== frontCaptureRef.current) return;
    setDuplicateWarning(findLikelyDuplicate(catalog, phash));
    void finish(processed);
  }

  function dismissDuplicateWarning() {
    setDuplicateWarning((warning) => warning ? { ...warning, dismissed: true } : null);
  }
  function dismissIdentificationResult() {
    setIdentificationResult((result) => result ? { ...result, dismissed: true } : null);
  }

  async function applyIdentificationCorrection(candidate) {
    const result = identificationResult;
    if (!result?.itemId || !candidate?.card?.id) return;
    try {
      await identificationAPI.correct({
        identificationResultId: result.id, correctedCatalogCardId: candidate.card.id, reason: "scan_correction_picker",
      });
    } catch { /* learning is non-critical; still fix the item locally */ }
    const patch = catalogCardToItemPatch(candidate.card);
    setCatalog((previous) => previous.map((item) => item.id === result.itemId ? { ...item, ...patch } : item));
    if (scanItemRef.current === result.itemId) {
      Object.keys(patch).forEach((field) => editedFields.current.add(field));
      setCard((previous) => ({ ...previous, ...patch }));
    }
    toast.success(`Corrected to ${describeCatalogCard(candidate.card)?.label || "selected card"}`);
    dismissIdentificationResult();
  }

  async function captureBackImg(dataUrl) {
    backCaptureRef.current += 1;
    const captureId = backCaptureRef.current;
    const finish = changePhoto("back", dataUrl);
    setBackImg(dataUrl);
    if (!dataUrl) return;
    const processed = await processCapturedImage(dataUrl, "back", () => captureId === backCaptureRef.current);
    if (captureId !== backCaptureRef.current) return;
    if (processed && processed !== dataUrl) setBackImg(processed);
    void finish(processed);
  }

  function editCard(field, value) {
    editedFields.current.add(field);
    setCard((previous) => ({ ...previous, [field]: value }));
  }

  function applyIdentity(response, fillOnly) {
    const edits = new Set(editedFields.current);
    const next = applyScanIdentity(card, response, edits, fillOnly);
    setCard((previous) => applyScanIdentity(previous, response, edits, fillOnly));
    setSearchQ([next.name, next.set, next.number && `#${next.number}`].filter(Boolean).join(" "));
    // Keep checklist context out of inventory, pricing and listing payloads.
    setReferenceMatch(response.local && response.referenceDetails?.length ? response : null);
    setMatchConfidence(response.confidence || null);
    setIdentified(true);
  }

  function applySuggestion() {
    if (!enabled || !autoResult?.suggestion) return;
    applyIdentity(autoResult.suggestion, false);
    setAutoResult(null);
    setStep(2);
  }

  async function doCvAnalyze() {
    if (!frontImg) return;
    const capture = frontCaptureRef.current;
    setCvAnalyzing(true);
    setStatus("CV analyzing…");
    const result = await analyzeCentering(frontImg);
    if (capture !== frontCaptureRef.current) return;
    if (result?.card_detected) {
      setCvResult(result);
      setStatus(`CV: ${result.centering.lr} L/R, ${result.centering.tb} T/B (${result.processing_ms}ms)`);
    } else {
      setStatus(result?.error || "CV: Card not detected");
      toast.error("Card edges not found - try a darker background");
    }
    setCvAnalyzing(false);
  }

  async function doVisualSearch() {
    if (!frontImg || !anthropicAvailable || visualSearching || autoResult?.loading) return;
    const front = frontCaptureRef.current, back = backCaptureRef.current;
    setAutoResult(null);
    setVisualSearching(true);
    setStatus("Visual search… identifying + pricing from photo");
    const response = await aiVisualSearch(frontImg, backImg);
    if (front !== frontCaptureRef.current || back !== backCaptureRef.current) return;
    if (response?.name) {
      try { checkLockedSuggestion(response, pairLock.current); }
      catch (error) { setStatus(error.message); setVisualSearching(false); return; }
      setVisualSearchResult(response);
      applyIdentity(response, true);
      if (response.results?.length > 0) setResults(response.results);
      if (response.priceEstimate) setPriceEst({ ...response.priceEstimate, evidence: "ai_estimate_unverified", results: response.results || [] });
      if (response.priceHistory?.length > 0) setPriceHistory(response.priceHistory);
      setStatus(`✓ ${response.name} - ${response.results?.length || 0} source results; AI estimate, verify before listing (${response.confidence})`);
      setStep(1);
    } else {
      setStatus("Visual search failed - try AI Identify or search manually");
      toast.error("Couldn't identify card from photo");
    }
    setVisualSearching(false);
  }

  async function doSearch() {
    if (!anthropicAvailable || !searchQ.trim() || searching || recognizing) return;
    const front = frontCaptureRef.current, back = backCaptureRef.current;
    setSearching(true); setResults([]); setStatus("Searching…");
    const data = await aiPrice(searchQ);
    if (front !== frontCaptureRef.current || back !== backCaptureRef.current) return;
    if (data) {
      try { checkLockedSuggestion(data.cardInfo || {}, pairLock.current); }
      catch (error) { setStatus(error.message); setSearching(false); return; }
      setResults(data.results || []);
      setPriceEst({ ...(data.priceEstimate || {}), evidence: "ai_estimate_unverified", results: data.results || [] });
      setPriceHistory(data.priceHistory || []);
      if (data.cardInfo) {
        const edits = new Set(editedFields.current);
        setCard((previous) => applyScanIdentity(previous, { ...data.cardInfo, name: data.cardName }, edits, true));
      }
      setStatus(`${(data.results || []).length} source results — AI estimate, verify before listing`);
    } else { setStatus("Search failed"); toast.error("Price search failed"); }
    setSearching(false);
  }

  async function doRecognize() {
    if (!frontImg || !available || identified || recognizing || manualRequest.current || autoResult?.loading || autoResult?.suggestion) return;
    const request = new AbortController();
    manualRequest.current = request;
    setRecognizing(true); setStatus("Identifying…");
    try {
      const response = await identifyFromPhotos(frontImg, backImg, { provider, signal: request.signal, setLock: pairLock.current }, catalog);
      if (request.signal.aborted) return;
      applyIdentity(response, true);
      setStatus(`✓ ${response.name} (${response.confidence})`);
    } catch (error) {
      if (request.signal.aborted) return;
      setMatchConfidence(null);
      setStatus("Couldn’t identify the card. Enter details manually.");
      toast.error(error.message || "Card recognition failed");
    } finally {
      if (manualRequest.current === request) {
        manualRequest.current = null;
        setRecognizing(false);
      }
    }
    setStep(1);
  }

  async function saveCard() {
    if (savingRef.current) return null;
    if (!card.name.trim()) { toast.error("Add the card name before saving."); return null; }
    const issue = gradingIssue(card);
    if (issue) { toast.error(issue); return null; }
    if (card.costBasis !== "" && (!Number.isFinite(Number(card.costBasis)) || Number(card.costBasis) < 0 || Number(card.costBasis) > 1000000)) {
      toast.error("Enter a non-negative cost or leave it blank for unknown.");
      return null;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const id = scanItemRef.current || uid();
      scanItemRef.current = id;
      let frontImgId = null, backImgId = null, frontImgPhash = null;
      if (frontImg) {
        frontImgId = `img_${id}_front`;
        const compressedFront = await compressImage(frontImg);
        await saveImage(frontImgId, compressedFront);
        if (useServer) await imagesAPI.upload(frontImgId, compressedFront);
        frontImgPhash = await computeDHash(frontImg);
        if (frontImgPhash && !duplicateWarning) {
          const duplicate = findLikelyDuplicate(catalog, frontImgPhash);
          if (duplicate && duplicate.card.id !== id) toast.error(`Possible duplicate of ${duplicate.card.name || "existing card"} — saved anyway, review your collection`);
        }
      }
      if (backImg) {
        backImgId = `img_${id}_back`;
        const compressedBack = await compressImage(backImg);
        await saveImage(backImgId, compressedBack);
        if (useServer) await imagesAPI.upload(backImgId, compressedBack);
      }
      let entry = buildSavedCard({ id, card, frontImgId, backImgId, frontImgPhash, gradingData, cvResult, priceEst, priceHistory });
      if (useServer) {
        entry = { ...entry, ...await itemsAPI.create(entry) };
        hydrateCollections({ catalog: [entry] }, { merge: true });
      } else {
        setCatalog((previous) => [entry, ...previous.filter((item) => item.id !== id)]);
        if ((await flushSync()).storageError) throw new Error("Could not store this scan. Free space and retry.");
      }
      toast.success(`Saved: ${card.name || "Card"}`);

      // The item exists before identification; learning cannot delay the save.
      const runIdentification = async () => {
        try {
          const idResult = await identificationAPI.identify({ itemId: id, visualSearchResult });
          if (idResult?.result?.id) {
            if (scanItemRef.current === id) {
              setIdentificationResult({ ...idResult.result, itemId: id, candidates: (idResult.candidates || []).slice(0, 6) });
            }
            const verification = idResult.result.finalCatalogCard?.ebayVerification;
            if (verification) {
              const range = verification.priceRange;
              const priceBlurb = range ? ` — active ${range.currency || ""} ${range.low}-${range.high} (median ${range.mid}, n=${range.sampleSize})` : "";
              if (verification.hits === 0) toast.error("eBay verifier: no matches — review before listing");
              else if (verification.hits >= 3) toast.success(`eBay verifier: ${verification.hits} matches${priceBlurb}`);
              else if (range) toast.info(`eBay verifier: ${verification.hits} match${priceBlurb}`);
            }
            if (idResult.result.confidence >= 0.8) {
              await identificationAPI.confirm({ itemId: id, identificationResultId: idResult.result.id, acceptedBy: "auto" });
            }
          }
        } catch { /* Identification is non-critical. */ }
      };
      if (useServer) runIdentification();
      return entry;
    } catch (error) {
      toast.error(`Save failed: ${error.message}`);
      return null;
    } finally { savingRef.current = false; setSaving(false); }
  }

  function reset() {
    identifier.reset();
    manualRequest.current?.abort();
    manualRequest.current = null;
    setIdentified(false); setRecognizing(false); setSearching(false);
    setAutoResult(null);
    setReferenceMatch(null);
    editedFields.current.clear();
    frontCaptureRef.current += 1;
    backCaptureRef.current += 1;
    setStep(0); setFrontImg(null); setBackImg(null); setCard({ ...EMPTY_CARD, condition: "" });
    setSearchQ(""); setResults([]); setPriceEst({ low: "", mid: "", high: "" });
    setPriceHistory([]); setListing({ ...EMPTY_LISTING }); setStatus("");
    setShowGrading(false); setGradingData(null); setCvResult(null); setCvAnalyzing(false);
    setVisualSearching(false); setVisualSearchResult(null); setIdentificationResult(null); setDuplicateWarning(null);
    setMatchConfidence(null);
    scanItemRef.current = null;
    listingDraftRef.current = null;
  }

  async function copyListing() {
    try {
      await navigator.clipboard.writeText(`${listing.title}\n${fmtShort(listing.price)} CAD + ${fmtShort(listing.shipping)} shipping\n\n${listing.description}`);
      toast.success("Copied");
    } catch { toast.error("Copy failed"); }
  }

  function prepareListing() {
    if (!card.name.trim()) { toast.error("Add the card name before creating a draft."); return; }
    const issue = gradingIssue(card);
    if (issue) { toast.error(issue); return; }
    const content = buildDraftContent(card);
    setListing((previous) => ({
      ...previous, title: content.listingTitle, description: content.listingDescription,
      price: priceEst.mid || "",
    }));
    setStep(3);
  }

  async function saveAndList() {
    if (listingSubmissionRef.current) return;
    if (!listing.title?.trim() || !listing.description?.trim()) {
      toast.error("Add a title and description before saving the draft.");
      return;
    }
    if (!Number.isFinite(Number(listing.shipping)) || Number(listing.shipping) < 0 || String(listing.shipping).trim() === "") {
      toast.error("Enter what the buyer pays for shipping. Use zero for free shipping.");
      return;
    }
    if (!Number.isFinite(Number(listing.price)) || Number(listing.price) < 0.01) {
      toast.error("Enter a positive listing price. Your scan has not been cleared.");
      return;
    }
    listingSubmissionRef.current = true;
    try {
      const entry = await saveCard();
      if (!entry) return;
      const listingRecord = buildListingRecord({ card, entry, listing });
      if (listingDraftRef.current) listingRecord.id = listingDraftRef.current;
      listingDraftRef.current = listingRecord.id;
      setPublishing(true);
      if (useServer) {
        const summary = await saveScanDraft({
          listing: listingRecord, listingsAPI, marketplacesAPI, navigate: onNavigate,
          hydrate: (record) => hydrateCollections({ listings: [record] }, { merge: true }),
        });
        (toast[summary.type] || toast.info)(summary.message);
      } else {
        setListings((previous) => [listingRecord, ...previous.filter((item) => item.id !== listingRecord.id)]);
        if ((await flushSync()).storageError) throw new Error("Could not store this draft. Free space and retry.");
        toast.info("Draft saved on this device. Reconnect and open Sales to review.");
      }
      reset();
    } catch (error) {
      toast.error(`Could not finish saving the draft. ${error.message} Your scan is still open for retry.`);
    } finally { listingSubmissionRef.current = false; setPublishing(false); }
  }

  return {
    actions: {
      copyListing, doCvAnalyze, doRecognize, doSearch, doVisualSearch, prepareListing, reset,
      saveAndList, saveCard, captureFrontImg, captureBackImg, applyIdentificationCorrection,
      dismissDuplicateWarning, dismissIdentificationResult,
      editCard, applySuggestion, dismissSuggestion: () => setAutoResult(null),
      setGradingData, setListing, setSearchQ,
      setShowCvOverlay, setShowGrading, setStep,
      confirmIdentification: async (itemId, resultId) => {
        try {
          await identificationAPI.confirm({ itemId, identificationResultId: resultId, acceptedBy: "user" });
          toast.success("Identification confirmed for learning");
        } catch { /* non-critical */ }
      },
      correctIdentification: async (resultId, correctedCardId, reason) => {
        try {
          await identificationAPI.correct({ identificationResultId: resultId, correctedCatalogCardId: correctedCardId, reason });
          toast.success("Correction recorded for learning");
        } catch { /* non-critical */ }
      },
    },
    state: {
      backImg, card, cvAnalyzing, cvOnline, cvResult, duplicateWarning, frontImg,
      gradingData, listing, priceEst, priceHistory, publishing, publishTarget,
      recognizing, results, saving, searchQ, searching, showCvOverlay,
      showGrading, status, step, visualSearching, identificationResult,
      matchConfidence, autoResult, referenceMatch, identified, available: available && (provider !== "local" || !!backImg), anthropicAvailable,
    },
  };
}
