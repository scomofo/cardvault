import { useState } from "react";
import Camera from "../Camera";
import TokenUsage from "../TokenUsage";
import SetLock from "../SetLock";
import AutoIdentify from "../AutoIdentify";
import ReferenceDetails from "../ReferenceDetails";
import CaptureStationSetup from "./CaptureStationSetup";
import {
  IconChevron,
  IconExternalLink,
  IconSearch,
  IconShield,
  IconZap,
  Spinner,
} from "../Icons";

export function ScanSuggestion({ result, onApply, onDismiss }) {
  if (!result) return null;
  if (result.loading) {
    return <p className="flex items-center gap-8 text-xs mb-12" role="status"><Spinner size={14} /> Identifying both photos…</p>;
  }
  if (result.failed) {
    return <p className="text-xs mb-12" role="alert">Couldn’t identify this pair. Try ID Only, retake a photo or enter the details yourself.</p>;
  }
  const { name, year, set, number, rarity, parallel, sport, team, manufacturer, evidence, confidence, variantStatus, uncertainties } = result.suggestion;
  const details = [year, set, number && `#${number}`, parallel, rarity].filter(Boolean).join(" · ");
  const context = [manufacturer, sport, team].filter(Boolean).join(" · ");
  return (
    <section className={`match-summary mb-12${confidence === "high" && variantStatus !== "unclear" ? "" : " check"}`} aria-label="Suggested card" aria-live="polite">
      <div className="flex items-center justify-between gap-8 flex-wrap">
        <strong>Suggested card</strong>
        <span className="badge badge-dim">{confidence} confidence</span>
      </div>
      <h3 className="mt-8">{name}</h3>
      {result.suggestion.local && <p>Local match from {result.suggestion.checklist || "your collection"} · No API call</p>}
      {result.suggestion.reused && <p>Reused identical photos · No extra API call</p>}
      {details && <p className="text-sm mt-4">{details}</p>}
      {context && <p className="text-xs text-dim mt-4">{context}</p>}
      {result.suggestion.local && <ReferenceDetails details={result.suggestion.referenceDetails} truncated={result.suggestion.referenceDetailsTruncated} />}
      <p className="text-xs mt-8">
        {variantStatus === "base" ? "Possible base card" : variantStatus === "variant" ? "Possible variant" : "Variant unclear"}. Check the number and finish against your card.
      </p>
      {evidence && <p className="text-xs mt-4">{evidence}</p>}
      {uncertainties?.length > 0 && <p className="text-xs mt-4" style={{ color: "var(--orange)" }}>{uncertainties.join(" · ")}</p>}
      <div className="flex gap-8 mt-12 flex-wrap">
        <button className="btn btn-primary" onClick={onApply}>Use suggestion</button>
        <button className="btn btn-outline" onClick={onDismiss}>Dismiss suggestion</button>
      </div>
      <p className="text-xxs text-dim mt-6">Review and edit before saving. Your manual changes are kept.</p>
    </section>
  );
}

export default function ScanCaptureStep({
  autoResult,
  canPrice,
  canIdentify,
  onNavigate,
  onApplySuggestion,
  onDismissSuggestion,
  backImg,
  card,
  cvAnalyzing,
  cvOnline,
  frontImg,
  onAnalyzeCv,
  onBackCapture,
  onBackRetake,
  onFrontCapture,
  onFrontRetake,
  onManualEntry,
  onNext,
  onRecognize,
  onVisualSearch,
  visualSearching,
  recognizing,
}) {
  const [captureBusy, setCaptureBusy] = useState(false);
  const captureSide = !frontImg ? "front" : !backImg ? "back" : null;
  const working = captureBusy || visualSearching || recognizing || cvAnalyzing;
  return (
    <section className="slide-up">
      <div className="card-hero mb-12">
        <h2 style={{ fontSize: 18, fontWeight: 800, marginBottom: 12 }}>
          Photograph Card
        </h2>
        <SetLock />
        <AutoIdentify onNavigate={onNavigate} />
        <TokenUsage />
        <Camera side={captureSide || "back"} continuous
          disabled={!captureSide || visualSearching || recognizing || cvAnalyzing}
          onCapture={captureSide === "front" ? onFrontCapture : onBackCapture}
          onBusyChange={setCaptureBusy} />
        {frontImg && !backImg && <p className="text-xs mt-8" role="status">Front captured. Flip the card, then press Space for the back.</p>}
        <div className="flex gap-10 mt-8" style={{ flexWrap: "wrap" }}>
          {frontImg && <Camera side="front" image={frontImg} onRetake={onFrontRetake} disabled={working} compact />}
          {backImg && <Camera side="back" image={backImg} onRetake={onBackRetake} disabled={working} compact />}
        </div>
      </div>

      <ScanSuggestion result={autoResult} onApply={onApplySuggestion} onDismiss={onDismissSuggestion} />
      <CaptureStationSetup />

      <p className="text-xs text-dim mb-8">
        {canPrice
          ? "Visual Search sends your photos to Anthropic for identification and pricing. ID Only skips pricing."
          : "Visual Search and optional AI pricing require Anthropic. You can enter your own price."}
      </p>
      <div className="flex gap-8">
        <button
          className="btn btn-primary btn-lg flex-1"
          disabled={!frontImg || working || !canPrice || autoResult?.loading || !!autoResult?.suggestion}
          onClick={onVisualSearch}
        >
          {visualSearching ? <Spinner size={16} /> : <IconSearch size={16} />}{" "}
          Visual Search
        </button>
        <button
          className="btn btn-outline btn-lg"
          disabled={working}
          onClick={frontImg ? onNext : onManualEntry}
        >
          {frontImg ? "Skip" : "Manual Entry"} <IconChevron size={14} />
        </button>
      </div>

      <div className="flex gap-8 mt-8">
        <button
          className="btn btn-ghost btn-sm flex-1"
          disabled={!frontImg || working || !canIdentify || autoResult?.loading || !!autoResult?.suggestion}
          onClick={onRecognize}
        >
          <IconZap size={12} /> ID Only
        </button>
        <button
          className="btn btn-ghost btn-sm flex-1"
          disabled={!frontImg || working}
          onClick={() => {
            const query = [card.name, card.set, card.number].filter(Boolean).join(" ");
            if (query) {
              window.open(
                `https://lens.google.com/search?p=${encodeURIComponent(query)}`,
                "_blank",
              );
            } else {
              window.open("https://lens.google.com", "_blank");
            }
          }}
        >
          <IconExternalLink size={12} /> Google Lens
        </button>
      </div>

      {cvOnline && frontImg && (
        <button
          className="btn btn-outline btn-full mt-8"
          disabled={working}
          onClick={onAnalyzeCv}
        >
          {cvAnalyzing ? <Spinner size={14} /> : <IconShield size={14} />} CV
          Centering Scan
        </button>
      )}

      {!cvOnline && (
        <div className="text-xxs text-dim mt-6" style={{ textAlign: "center" }}>
          CV service offline - start with:{" "}
          <code style={{ fontSize: 10 }}>
            cd cv-service && uvicorn main:app --port 8000
          </code>
        </div>
      )}
    </section>
  );
}
