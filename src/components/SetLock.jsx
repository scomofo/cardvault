import { useEffect, useRef, useState } from "react";
import { checklistSets, loadImage } from "../lib/storage";
import { numberRegion, readSetLock, savedRegion, saveSetLock } from "../lib/setLock";
import "../styles/setLock.css";

function point(event) {
  const box = event.currentTarget.getBoundingClientRect();
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
}

function NumberArea({ src, region, onChange, onError }) {
  const start = useRef(null);
  const [preview, setPreview] = useState(null);
  function draw(event, done) {
    const from = start.current;
    if (from?.id !== event.pointerId) return;
    const to = point(event);
    const box = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
    if (!done) { setPreview(box); return; }
    start.current = null;
    setPreview(null);
    if (numberRegion(box)) onChange(box);
    else onError("Drag a small box around just the card number.");
  }
  const box = preview || region;
  return (
    <div className="number-area" role="group" aria-label="Draw number area"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { ...point(event), id: event.pointerId };
      }}
      onPointerMove={(event) => draw(event, false)} onPointerUp={(event) => draw(event, true)}
      onLostPointerCapture={() => { start.current = null; setPreview(null); }}>
      <img src={src} alt="Sample card back" draggable={false} onError={() => onError("Choose a readable sample photo.")} />
      {box && <span style={{
        left: box.x * 100 + "%", top: box.y * 100 + "%",
        width: box.width * 100 + "%", height: box.height * 100 + "%",
      }} />}
    </div>
  );
}

function LockEditor({ active, samples, onSaved }) {
  const recent = samples.filter((row) => row.backImgId).slice(0, 8);
  const [draft, setDraft] = useState(active || { set: "", year: "", region: null });
  const [options, setOptions] = useState([]);
  const [error, setError] = useState("");
  const [file, setFile] = useState(null);
  const [back, setBack] = useState(recent[0]?.backImgId || "");
  const [src, setSrc] = useState(null);

  useEffect(() => {
    let current = true;
    checklistSets().then((rows) => { if (current) setOptions(rows); })
      .catch(() => { if (current) setError("Could not load checklists. Enter the set and year below."); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (file) {
      const url = URL.createObjectURL(file);
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    }
    let current = true;
    setSrc(null);
    if (back) loadImage(back).then((image) => {
      if (!current) return;
      if (image?.startsWith("data:image/")) setSrc(image);
      else setError("This back is unavailable. Choose another sample.");
    }).catch(() => { if (current) setError("Could not read this back."); });
    return () => { current = false; };
  }, [file, back]);

  function choose(set, year) {
    setDraft({ set, year, region: savedRegion(set, year) });
    setError("");
  }
  function changeRegion(region) {
    setDraft({ ...draft, region });
    setError("");
  }
  function save(next) {
    try { onSaved(saveSetLock(next)); }
    catch (failure) { setError(failure.message); }
  }

  return <div className="set-lock-editor">
    <p>Use one set for new scans until you unlock it. Earlier photos keep their original settings.</p>
    {!!options.length && <label>Checklist set
      <select className="inp" value={options.findIndex(({ set, year }) => set === draft.set && year === draft.year)}
        onChange={(event) => {
          const option = options[Number(event.target.value)];
          choose(option?.set || "", option?.year || "");
        }}>
        <option value={-1}>Enter a set manually</option>
        {options.map(({ set, year }, index) => <option key={index} value={index}>{year} · {set}</option>)}
      </select>
    </label>}
    <div className="set-lock-fields">
      <label>Set name<input className="inp" value={draft.set} maxLength={120} placeholder="Upper Deck"
        onChange={(event) => choose(event.target.value, draft.year)} /></label>
      <label>Issue year<input className="inp" value={draft.year} maxLength={9} placeholder="2024-25"
        onChange={(event) => choose(draft.set, event.target.value)} /></label>
    </div>
    <strong>Number area · optional</strong>
    <p>Use a back with the same framing as the stack. Drag around the printed card number, leaving out serial numbers and stats. Only the box is saved with the set.</p>
    {!!recent.length && <label>Recent back
      <select className="inp" value={file ? "" : back} onChange={(event) => {
        setBack(event.target.value); setFile(null); setError("");
      }}>
        <option value="">Choose a recent card</option>
        {recent.map((row, index) => <option key={row.id} value={row.backImgId}>
          {index === 0 ? "Latest" : "Earlier " + index}{row.card?.name ? " · " + row.card.name : ""}
        </option>)}
      </select>
    </label>}
    <label className="btn btn-outline btn-sm set-lock-upload">Upload sample back
      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
        const image = event.target.files?.[0];
        event.target.value = "";
        if (image) { setFile(image); setError(""); }
      }} />
    </label>
    {src && <NumberArea src={src} region={draft.region} onChange={changeRegion} onError={setError} />}
    {draft.region && <div className="flex items-center gap-8 flex-wrap">
      <span>Number area selected</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => changeRegion(null)}>Clear number area</button>
    </div>}
    <p>Local matches need a matching checklist or inventory record and the printed player name. Always check the finish and variant.</p>
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-8 flex-wrap">
      <button type="button" className="btn btn-primary" onClick={() => save(draft)}>{active ? "Save changes" : "Lock set"}</button>
      {active && <button type="button" className="btn btn-outline" onClick={() => save(null)}>Unlock set</button>}
    </div>
  </div>;
}

export default function SetLock({ samples = [] }) {
  const [active, setActive] = useState(readSetLock);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function reload(event) {
      if (!event.key || event.key === "cv8_setLock") { setActive(readSetLock()); setOpen(false); }
    }
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, []);
  return <details className="card set-lock" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Set lock · {active ? [active.year, active.set, active.region && "Number area saved"].filter(Boolean).join(" · ") : "Off"}</summary>
    {open && <LockEditor active={active} samples={samples} onSaved={(lock) => { setActive(lock); setOpen(false); }} />}
  </details>;
}
