import { useState, useEffect } from "react";
import { useToast } from "../Toast";
import { listChecklists, writeChecklist } from "../../lib/storage";
import { parseChecklist } from "../../lib/checklistImport";
import { codeKey } from "../../lib/ocrMatch";
import { ReferenceLine } from "../ReferenceDetails";

const sample = "Name,Set,Year,Card Number,Type,Artist,Design Year,Variant,Note\r\nExample Player,Example Set,2024,007,sports,Example Artist,1987,Blue,Horizontal\r\n";
const byNumber = (cards) => {
  const groups = new Map();
  for (const card of cards) {
    const key = codeKey(card.number);
    if (!key) throw new Error("Invalid printed number. Check the preview and try again.");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(card);
  }
  return groups;
};

export default function ReferenceChecklists() {
  const toast = useToast();
  const [lists, setLists] = useState([]);
  const [file, setFile] = useState(null);
  const [version, setVersion] = useState(0);
  const [set, setSet] = useState("");
  const [year, setYear] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    listChecklists().then(setLists).catch(() => setError("Could not read checklists on this device."));
  }, []);
  const replacing = lists.some((entry) => entry.name === file?.name);
  async function run(work) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (err) { setError(err.message || "Could not update reference lists on this device."); }
    finally { setBusy(false); }
  }
  function reset() { setPreview(null); setError(""); }
  function read() {
    return run(async () => {
      if (file.size > 12 * 1024 * 1024) throw new Error("Split this file into checklists of 12 MB or less.");
      setPreview(parseChecklist(await file.text(), { set: set.trim(), year: year.trim() }));
    });
  }
  function save() {
    return run(async () => {
      await writeChecklist(file.name, byNumber(preview.cards));
      setPreview(null);
      setFile(null);
      setVersion((value) => value + 1);
      setSet("");
      setYear("");
      setLists(await listChecklists());
      toast.success("Checklist saved on this device");
    });
  }
  function remove(name) {
    if (!window.confirm("Remove " + name + " from local matches? Your cards and saved drafts will stay as they are.")) return;
    return run(async () => { await writeChecklist(name, null); setLists(await listChecklists()); });
  }
  return <section className="card mb-12 reference-lists" aria-label="Reference checklists">
    <h2 className="lbl">Reference checklists</h2>
    <p>Match the text on a card back against downloaded checklists before using API credits. Files stay on this device, separate from your inventory and backup.</p>
    {lists.map((entry) => <div className="match-header" key={entry.name}>
      <span>{entry.name} · {entry.count.toLocaleString()} reference cards</span>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(entry.name)} aria-label={"Remove " + entry.name}>Remove</button>
    </div>)}
    <details>
      <summary>Import a checklist</summary>
      <p>Choose a UTF-8 CSV, TSV or JSON array with a name, set, year and card number. Save Excel sheets as CSV. Limit each file to 50,000 rows and 12 MB.</p>
      <p>Use Year for the issue year. Optional reference columns include Artist, Design Year, Variant and Note. For variants, use just one column named Variant, Parallel or Finish. Check the finish on each card yourself.</p>
      <a className="btn btn-ghost btn-sm" href={"data:text/csv;charset=utf-8," + encodeURIComponent(sample)} download="CardVault-checklist.csv">Download sample CSV</a>
      <fieldset disabled={busy} className="mt-8">
        <label>Checklist file<input key={version} className="inp" type="file" accept=".csv,.tsv,.json"
          onChange={(event) => { setFile(event.target.files[0] || null); reset(); }} /></label>
        {file && <>
          <p>For a single-set checklist, fill in any missing set and year below.</p>
          <label>Default set<input className="inp" value={set} maxLength={120} onChange={(event) => { setSet(event.target.value); reset(); }} /></label>
          <label>Default year or season<input className="inp" placeholder="2024 or 2024-25" value={year} maxLength={12} onChange={(event) => { setYear(event.target.value); reset(); }} /></label>
          {preview ? <>
            <p role="status">{preview.cards.length.toLocaleString()} usable · {preview.duplicates} duplicates · {preview.skipped} skipped</p>
            <ul>{preview.cards.slice(0, 3).map((card, index) => <li key={index}>
              {card.name} · {card.year} {card.set} · #{card.number}
              <ReferenceLine row={card} />
            </li>)}</ul>
            {replacing && <p>This replaces the reference file with the same name on this device.</p>}
            <button className="btn btn-primary" disabled={!preview.cards.length} onClick={save}>{replacing ? "Replace checklist" : "Save checklist"}</button>
          </> : <button className="btn btn-outline" onClick={read}>Preview checklist</button>}
        </>}
      </fieldset>
    </details>
    {busy && <p role="status">Processing checklist…</p>}
    {error && <p role="alert" className="text-red">{error}</p>}
  </section>;
}
