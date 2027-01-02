import { useRef, useState } from "react";
import { useBatchDraft } from "../hooks/useBatchDraft";
import { CONDITIONS } from "../lib/constants";
import { conditionLabel } from "../lib/batchDraft";
import BatchPerformance from "./batch/BatchPerformance";
import BatchTimer from "./batch/BatchTimer";
import TokenUsage from "./TokenUsage";
import StackPlanPanel from "./batch/StackPlanPanel";
import SetLock from "./SetLock";
import StorageSequencePanel from "./batch/StorageSequencePanel";
import AutoIdentify from "./AutoIdentify";
import { needsIdentification } from "../lib/identificationQueue";
import BatchTransferPanel from "./batch/BatchTransferPanel";
import GroupDrafts from "./batch/GroupDrafts";
import BatchPublishPanel from "./batch/BatchPublishPanel";
import BatchCaptureMode from "./BatchCaptureMode";
import BatchDraftRow from "./batch/BatchDraftRow";
import BatchInventoryPicker from "./batch/BatchInventoryPicker";
import "../styles/batchSell.css";
import "../styles/stackPlan.css";

const FILTERS = [["all", "All"], ["exceptions", "Exceptions"], ["copies", "Possible copies"], ["pricing", "Pricing"], ["review", "Needs review"], ["match", "Check matches"], ["ready", "Ready"], ["lot", "Lot / low return"], ["keep", "Keep"], ["saved", "Saved"]];
export default function BatchSellView({ onNavigate, startCapture = false }) {
  const saveRef = useRef(null);
  const actions = useBatchDraft((id, rows) => saveRef.current?.(id, rows));
  const [capture, setCapture] = useState(startCapture), [paired, setPaired] = useState(false), [filter, setFilter] = useState("all");
  const [presetName, setPresetName] = useState(""), [condition, setCondition] = useState("");
  if (actions.loading || actions.data.loading) return <section className="batch-sell"><h1>Batch</h1><p role="status">Restoring your selling queue…</p></section>;
  if (!actions.session) return <section className="batch-sell"><h1>Batch</h1><p role="alert">{actions.error || "The batch could not be loaded. Your stored data has not been cleared."}</p><button className="btn btn-primary" onClick={actions.reload}>Retry loading</button></section>;
  const { entries, defaults, presets } = actions.session;
  const reason = filter.startsWith("issue:") ? filter.slice(6) : null;
  function reviewReason(label) {
    setFilter(label ? "issue:" + label : "all");
    requestAnimationFrame(() => document.getElementById(label ? "batch-reason" : "batch-timer")?.focus());
  }
  const disabled = Boolean(actions.busy || actions.error);
  const { recognition } = actions;
  const inFilter = (entry, key) => {
    if (key === "all") return true;
    if (key === "keep") return entry.disposition === "keep" && entry.stage !== "saved";
    const info = actions.plan.byId.get(entry.id);
    if (key.startsWith("issue:")) return info?.reasons.includes(key.slice(6));
    if (key === "exceptions") return !!info?.reasons.length;
    if (key === "copies") return !!info?.copyCount;
    if (key === "pricing") return info && (info.eligible || info.research || info.ownSale || info.route === "unpriced");
    if (key === "match") return !entry.identityConfirmed && info && ["review", "failed"].includes(entry.identification?.status);
    if (key === "lot" && info && (info.route === "held" || ["team", "player", "bulk"].includes(info.route))) return true;
    return actions.readiness(entry).bucket === key;
  };
  const visible = entries.filter((entry) => inFilter(entry, filter));
  const counts = Object.fromEntries(FILTERS.map(([key]) => [key, entries.filter((entry) => inFilter(entry, key)).length]));
  const latest = entries.find((entry) => entry.id === recognition.latest);
  const report = [
    recognition.pending ? recognition.pending + (recognition.waiting ? " queued · waiting for rate limit" : " identifying") : "",
    latest?.identification && (latest.card.name || "No match"),
    counts.match ? counts.match + " to check" : "",
  ].filter(Boolean).join(" · ");
  const ready = entries.filter((entry) => entry.selected && actions.readiness(entry).ready);
  const readyCount = ready.length;
  const keepCount = ready.filter((entry) => entry.disposition === "keep").length;
  const canGroup = entries.filter((row) => row.stage !== "saved" && row.selected && !row.groupHold && row.disposition === "sell").length;
  const selectedNew = entries.filter((row) => row.stage !== "saved" && row.selected && !row.groupHold && row.source === "photo").length;
  const unfinished = entries.filter((entry) => entry.stage !== "saved");
  const selectedPhotos = unfinished.filter((entry) => entry.selected && entry.source === "photo").length;
  const identifyCount = unfinished.filter((row) => row.selected && needsIdentification(row) && (actions.auto.provider !== "local" || row.backImgId) && !recognition.jobs[row.id]).length;
  const importFiles = (files) => { if (files.length) actions.importPhotos([...files], paired); };

  return <section className="batch-sell fade" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!disabled) importFiles(event.dataTransfer.files); }}>
    <header className="batch-heading"><div><h1>Batch</h1><p>Keep cards in your collection or prepare drafts for sale. You choose when to publish.</p></div><span className="badge badge-dim">{actions.data.useServer ? "Server connected" : "Offline / local drafts"}</span></header>
    <p className="batch-status" role="status">{actions.identifyProgress ? `Identifying ${actions.identifyProgress.done} of ${actions.identifyProgress.total}…` : (actions.busy || (actions.saving ? "Saving your changes…" : "Batch saved on this browser and device"))}</p>
    {actions.error && <div className="card batch-error" role="alert">{actions.error}<button className="btn btn-outline" onClick={actions.reload}>Reload saved batch</button></div>}
    {!actions.data.useServer && <p className="batch-warning">Drafts stay on this device until server sync. Reconnect and check the latest inventory before live publication.</p>}
    <BatchTimer key={actions.session.id} batchId={actions.session.id} rows={actions.plan.rows}
      reason={capture ? null : reason} onFilter={capture ? null : reviewReason} saveRef={saveRef} />
    {!capture && <>
      <div className="card batch-intake"><h2>Add your cards</h2><div className="batch-toolbar"><button className="btn btn-primary" disabled={disabled} onClick={() => setCapture(true)}>Photograph cards</button><button className="btn btn-outline" disabled={disabled} onClick={actions.addManual}>Add manual card</button><label className={`btn btn-outline batch-upload ${disabled ? "disabled" : ""}`}>Import photos<input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={(event) => { importFiles(event.target.files); event.target.value = ""; }} /></label><label className="batch-check"><input type="checkbox" checked={paired} disabled={disabled} onChange={(event) => setPaired(event.target.checked)} />Front/back pairs in selection order</label></div><p className="batch-help">Drag photos here too. Unpaired photos become separate fronts. Add their backs during review. Camera frames are saved after you add the card.</p></div>
      <BatchInventoryPicker actions={actions} disabled={disabled} />
    </>}
    {!capture && <BatchTransferPanel actions={actions} disabled={disabled} />}
    <div className="stack-settings">
      <SetLock samples={entries.filter((row) => row.backImgId && row.source === "photo").slice(-10).reverse()} />
      <StorageSequencePanel actions={actions} disabled={disabled} />
    </div>
    <AutoIdentify onNavigate={onNavigate} />
    {!capture && <BatchPerformance entries={entries} jobs={recognition.jobs} />}
    <TokenUsage warningOnly={capture} selected={actions.plan.selected.length}
      identifyCount={!capture && actions.auto.provider === "openai" ? identifyCount : 0} />
    {recognition.paused && <p className="batch-warning" role="alert">Identification paused. {recognition.paused} Use Identify selected to resume.</p>}
    {recognition.pending > 0 && <div className="batch-toolbar mb-12">
      <span className="batch-help" role="status">{report}. Keep Batch open until finished.</span>
      <button className="btn btn-ghost btn-sm" onClick={actions.stopIdentifying}>Stop current queue</button>
    </div>}
    {capture ? <BatchCaptureMode autoProvider={actions.auto.enabled ? actions.auto.provider : null} identificationSummary={report} queue={entries.filter((entry) => entry.stage !== "saved")} onAddToQueue={actions.capture} onDone={() => setCapture(false)} onCancel={() => setCapture(false)} /> : null}
    {!capture && <>
    <details className="card">
      <summary>Selling defaults and saved presets</summary>
      <fieldset disabled={disabled} className="batch-fields">
        <p className="batch-help">New cards inherit your estimates. Existing queue entries change only when you apply these defaults.</p>
        <div className="batch-form-grid">{[["buyerShipping", "Buyer shipping (CAD)"], ["shippingCost", "Estimated postage (CAD)"], ["packagingCost", "Packaging (CAD)"], ["minProceeds", "Minimum proceeds (CAD)"]].map(([key, label]) => <label key={key}>{label}<input className="inp" type="number" min="0" step="0.01" value={defaults[key]} onChange={(event) => actions.changeDefaults({ [key]: event.target.value })} /></label>)}<label>Storage location for new cards<input className="inp" value={defaults.storageLocation} onChange={(event) => actions.changeDefaults({ storageLocation: event.target.value })} placeholder="Box / divider" /></label></div>
        <div className="batch-toolbar"><button className="btn btn-outline" onClick={actions.applyDefaults} disabled={!unfinished.some((entry) => entry.selected)}>Apply defaults to selected</button><label>Saved preset<select className="inp" value="" onChange={(event) => { const preset = presets.find((item) => item.name === event.target.value); if (preset) actions.changeDefaults(preset.defaults); }}><option value="">Load a preset</option>{presets.map((preset) => <option key={preset.name}>{preset.name}</option>)}</select></label><label>Preset name<input className="inp" value={presetName} maxLength={80} onChange={(event) => setPresetName(event.target.value)} /></label><button className="btn btn-ghost" disabled={!presetName.trim()} onClick={() => actions.savePreset(presetName)}>Save preset</button></div>
      </fieldset>
    </details>
    <div className="batch-filters" aria-label="Filter selling queue">{FILTERS.map(([key, label]) => <button key={key} className={`chip ${filter === key ? "active" : ""}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} <strong>{counts[key]}</strong></button>)}</div>
    {unfinished.length > 0 && <div className="card batch-toolbar">
      <label className="batch-check"><input type="checkbox" disabled={disabled} checked={unfinished.every((entry) => entry.selected)} onChange={(event) => actions.selectAll(event.target.checked)} />Select all unfinished</label>
      <button className="btn btn-outline" disabled={disabled || !actions.auto.available || !identifyCount} onClick={() => actions.identifyOnly()}>Identify selected ({identifyCount})</button>
      {filter !== "all" && filter !== "saved" && <button className="btn btn-ghost" disabled={disabled || !visible.length} onClick={() => actions.selectOnly(new Set(visible.map((entry) => entry.id)))}>Select only visible ({visible.length})</button>}
      <label>Inspected photo-card condition<select className="inp" value={condition} disabled={disabled} onChange={(event) => setCondition(event.target.value)}><option value="">Choose condition</option>{CONDITIONS.map((item) => <option key={item.v} value={item.v}>{conditionLabel(item.v)}</option>)}</select></label>
      <button className="btn btn-outline" disabled={disabled || !condition || !selectedPhotos} onClick={() => actions.inspectSelected(condition)}>Apply inspected condition ({selectedPhotos})</button>
    </div>}
    {unfinished.length > 0 && <>
      <div className="card batch-toolbar">
        <strong>Selected cards</strong>
        <button className="btn btn-outline" disabled={disabled || !selectedNew} onClick={() => actions.disposition("keep")}>Keep selected ({selectedNew})</button>
        <button className="btn btn-outline" disabled={disabled || !selectedNew} onClick={() => actions.disposition("sell")}>Sell selected ({selectedNew})</button>
        <button className="btn btn-ghost" disabled={disabled || canGroup < 2} onClick={() => actions.holdSelected("lot")}>Make a lot ({canGroup})</button>
        <button className="btn btn-ghost" disabled={disabled || canGroup < 2} onClick={() => actions.holdSelected("quantity")}>Group matching copies ({canGroup})</button>
        <p className="batch-help">Actions include selected cards under other filters. Keep or sell applies to new cards only. Groups use selling cards.</p>
      </div>
      <StackPlanPanel key={actions.session.id} actions={actions} disabled={disabled} />
    </>}
    <GroupDrafts actions={actions} disabled={disabled} />
    {reason && <div className="card batch-toolbar" id="batch-reason" tabIndex={-1}>
      <strong>{reason} · {visible.length} left</strong>
      <button className="btn btn-outline" onClick={() => reviewReason(null)}>Show all cards</button>
      <p className="batch-help">Resolved cards leave this view. Actions still include selected cards under other filters.</p>
    </div>}
    {!entries.length && <div className="card batch-empty"><h2>Start with a stack</h2><p>Photograph cards, import images or choose cards you already own. Save keepers without a price.</p></div>}
    {visible.map((entry) => <BatchDraftRow key={entry.id} entry={entry} actions={actions} disabled={disabled} onNavigate={onNavigate} />)}
    {entries.length > 0 && <footer className="card batch-save-bar"><div><strong>{keepCount} to keep · {readyCount - keepCount} individual drafts</strong><p className="batch-help">{counts.review} need review · {counts.lot} grouped or low return · {counts.saved} saved</p><p className="batch-help">Estimated proceeds use {(actions.feeRate * 100).toFixed(2)}% fees on price + buyer shipping, less postage and packaging. Acquisition costs and other charges are excluded.</p></div><div className="batch-toolbar"><button className="btn btn-primary" disabled={disabled || actions.saving || !readyCount || Boolean(recognition.pending)} onClick={actions.saveSelected}>Save selected ({readyCount})</button>{counts.saved > 0 && <button className="btn btn-ghost" disabled={disabled} onClick={actions.clearFinished}>Clear finished from queue</button>}</div></footer>}
    <BatchPublishPanel listings={actions.data.listings} useServer={actions.data.useServer} onNavigate={onNavigate} onRefresh={actions.data.retrySync} />
    </>}
  </section>;
}
