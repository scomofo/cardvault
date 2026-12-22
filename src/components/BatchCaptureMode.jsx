import { useState, useRef } from "react";
import { readSetLock } from "../lib/setLock";
import BatchPhoto from "./batch/BatchPhoto";
import Camera from "./Camera";
import CaptureStationSetup from "./scan/CaptureStationSetup";
import { IconCheck, Spinner } from "./Icons";

export default function BatchCaptureMode({ queue, onAddToQueue, onDone, onCancel, identificationSummary, autoProvider }) {
  const busyRef = useRef(false);
  const frontConsent = useRef(null);
  const frontSettings = useRef(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [error, setError] = useState("");
  const [front, setFront] = useState(null);
  const [back, setBack] = useState(null);
  // The store publishes the editable row before IndexedDB commits. Keep the
  // shutter count and strip at the last saved pair until enqueue resolves.
  const [savingFrom, setSavingFrom] = useState(null);
  const saving = savingFrom !== null;
  const savedCount = savingFrom ?? queue.length;
  const busy = saving || captureBusy;
  const lastLocation = queue[savedCount - 1]?.storageLocation;

  async function enqueue(backPhoto = back) {
    if (!front || busyRef.current) return false;
    busyRef.current = true;
    setSavingFrom(queue.length);
    setBack(backPhoto);
    setError("");
    try {
      const saved = await onAddToQueue({ front, back: backPhoto, setLock: frontSettings.current, allowAuto: !!autoProvider && frontConsent.current === autoProvider });
      if (saved === false) throw new Error("The scan was not saved. Your photos are still here; retry before leaving.");
      setFront(null);
      setBack(null);
      return true;
    } catch (err) {
      setError(err.message || "Unable to save this scan. Retry before leaving.");
      return false;
    } finally { busyRef.current = false; setSavingFrom(null); }
  }

  function capture(dataUrl) {
    if (busyRef.current) return false;
    if (front) return enqueue(dataUrl);
    frontConsent.current = autoProvider;
    frontSettings.current = readSetLock();
    setFront(dataUrl);
    setBack(null);
    setError("");
    return true;
  }

  async function leave(process) {
    if (busyRef.current || captureBusy) return;
    // Preserve even a front-only card before leaving the capture screen.
    if (front && !await enqueue()) return;
    if (process) onDone(); else onCancel();
  }

  return (
    <section className="slide-up" aria-busy={busy}>
      <div className="card-hero mb-12">
        <div className="flex justify-between items-center mb-10">
          <h2 style={{ fontSize: 18, fontWeight: 800, margin: 0 }}>Batch capture</h2>
          <span className="badge badge-acc">{savedCount} cards in batch</span>
        </div>
        <Camera side={front ? "back" : "front"} continuous onCapture={capture}
          onBusyChange={setCaptureBusy} disabled={saving || !!back}
          batchStatus={(handsFree) => <div className="capture-progress">
            <span role="status">
              <strong>{savedCount} in batch</strong>
              {saving ? "Saving pair…" : error ? "Save failed. Retry below." : handsFree ? null : front ? "Flip for the back" : queue.length ? "Ready for the next front" : "Start with the front"}
              {lastLocation && <small>Last saved to {lastLocation}</small>}
              {identificationSummary && <small>{identificationSummary}</small>}
            </span>
            <button className="btn btn-outline btn-sm" disabled={busy || (!queue.length && !front)}
              onClick={() => leave(true)}>Review batch</button>
          </div>} />
        {error && <p role="alert" className="text-xs text-red mt-8">{error}</p>}
        {front && (
          <div className="mt-8 text-center">
            <p className="text-xs mt-4" role="status">Flip the card and capture the back, or save the front only.</p>
            <div className="flex gap-8 justify-center mt-8">
              {!back && <button className="btn btn-ghost" disabled={busy} onClick={() => { setFront(null); setError(""); }}>Retake front</button>}
              <button className="btn btn-outline" disabled={busy} onClick={() => enqueue(back)}>{back ? "Retry saving photos" : "Save front only"}</button>
            </div>
          </div>
        )}
        {saving && <div role="status" className="text-xs mt-8"><Spinner size={12} /> Saving this scan…</div>}
        {front && <div className="flex gap-8 justify-center mt-8">
          <img src={front} alt="Unsaved card front" style={{ height: 70, borderRadius: 4 }} />
          {back && <img src={back} alt="Unsaved card back" style={{ height: 70, borderRadius: 4 }} />}
        </div>}
      </div>
      <CaptureStationSetup />
      <div className="flex gap-4 mb-12" style={{ overflowX: "auto" }}>
        {queue.slice(0, savedCount).map((item, index) => <BatchPhoto key={item.id} inlineImage={item.front} imageId={item.frontImgId} alt={"Saved card " + (index + 1)} />)}
      </div>
      <div className="flex gap-8">
        <button className="btn btn-primary btn-lg flex-1" disabled={busy || (!queue.length && !front)} onClick={() => leave(true)}><IconCheck size={14} /> Review {savedCount + (front ? 1 : 0)} {savedCount + (front ? 1 : 0) === 1 ? "card" : "cards"}</button>
        <button className="btn btn-ghost btn-lg" disabled={busy} onClick={() => leave(false)}>Save and pause</button>
      </div>
    </section>
  );
}
