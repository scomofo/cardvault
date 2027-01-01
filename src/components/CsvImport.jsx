import { useState, useRef } from "react";
import { useToast } from "./Toast";
import { useData } from "../lib/DataContext";
import { itemsAPI } from "../lib/api";
import { uid } from "../lib/utils";
import { importInventory } from "../lib/inventoryImport";
import { parseCardCsv } from "../lib/delimited";
import { IconUpload, Spinner } from "./Icons";

const CV_FIELDS = [
  { v: "", l: "— Skip —" },
  { v: "name", l: "Name *" },
  { v: "set", l: "Set" },
  { v: "year", l: "Year" },
  { v: "number", l: "Card #" },
  { v: "condition", l: "Condition" },
  { v: "costBasis", l: "Cost $" },
  { v: "type", l: "Type" },
  { v: "binder", l: "Binder" },
  { v: "storageLocation", l: "Storage location" },
  { v: "acquisitionDate", l: "Acquisition date" },
  { v: "acquisitionSource", l: "Acquisition source" },
  { v: "serialNumber", l: "Serial number" },
  { v: "grade", l: "Grade" },
  { v: "gradingCompany", l: "Grader" },
  { v: "certNumber", l: "Certification number" },
  { v: "notes", l: "Notes" },
  { v: "parallel", l: "Parallel" },
  { v: "rarity", l: "Rarity" },
  { v: "playerName", l: "Player" },
  { v: "sport", l: "Sport" },
  { v: "manufacturer", l: "Manufacturer" },
];

const AUTO_DETECT = {
  name: /^(card\s*)?name$|^player$/i,
  set: /^(card\s*)?set$|^edition$|^series$/i,
  year: /^year$|^season$/i,
  number: /^(card\s*)?#?num(ber)?$|^card\s*#$/i,
  condition: /^cond(ition)?$/i,
  gradingCompany: /^(grading company|grader)$/i,
  grade: /^grade$/i,
  certNumber: /^(cert(ification)?( number)?|cert #)$/i,
  serialNumber: /^serial( number)?$/i,
  storageLocation: /^(storage( location)?|location)$/i,
  acquisitionDate: /^(acquisition date|purchase date|acquired)$/i,
  acquisitionSource: /^(acquisition source|acquired from)$/i,
  costBasis: /^cost(\s*basis)?$|^(purchase|buy)\s*price$|^paid$/i,
  type: /^type$|^category$/i,
  binder: /^binder$/i,
  notes: /^notes?$|^comments?$|^remarks?$/i,
  parallel: /^parallel$|^variant$|^variety$/i,
  playerName: /^player(\s*name)?$/i,
  sport: /^sport$/i,
  manufacturer: /^(manufacturer|brand|mfg)$/i,
};

function autoDetect(header) {
  const h = header.trim();
  for (const [field, rx] of Object.entries(AUTO_DETECT)) {
    if (rx.test(h)) return field;
  }
  return "";
}

function buildItem(row, headers, mapping) {
  const item = { id: uid(), status: "inventory", condition: "", conditionKnown: false, costBasisKnown: false, type: "sports", listedOn: [] };
  headers.forEach((h, i) => {
    const field = mapping[h];
    if (!field) return;
    const val = (row[i] || "").trim();
    if (!val) return;
    if (field === "costBasis") {
      const cleaned = val.replace(/[$,]/g, "").trim();
      const amount = cleaned ? Number(cleaned) : NaN;
      item.costBasisKnown = Number.isFinite(amount) && amount >= 0;
      if (item.costBasisKnown) item.costBasis = amount;
    } else {
      item[field] = val;
      if (field === "condition") item.conditionKnown = true;
    }
  });
  return item;
}

export default function CsvImport() {
  const toast = useToast();
  const { setCatalog, hydrateCollections, useServer, flushSync } = useData();
  const [attempt, setAttempt] = useState(null);
  const fileRef = useRef(null);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState({});
  const [importing, setImporting] = useState(false);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => {
      const { headers, rows } = parseCardCsv(text, /\.tsv$/i.test(file.name) ? "\t" : ",");
      if (!headers.length) { toast.error("Could not parse CSV — check file format"); return; }
      const detectedMapping = {};
      for (const h of headers) detectedMapping[h] = autoDetect(h);
      setParsed({ headers, rows });
      setMapping(detectedMapping);
    });
    e.target.value = "";
  };

  const doImport = async () => {
    if (!parsed || importing) return;
    const job = attempt || {
      items: parsed.rows.map((row) => buildItem(row, parsed.headers, mapping)).filter((i) => i.name),
      offset: 0,
    };
    if (!job.items.length) { toast.error("No rows with a Name value found"); return; }
    setImporting(true);
    try {
      if (useServer) {
        await importInventory(job, itemsAPI, (catalog) => hydrateCollections({ catalog }, { merge: true }));
      } else {
        if (attempt) throw new Error("Reconnect before retrying the server import.");
        const stamped = job.items.map((i) => ({ ...i, createdAt: new Date().toISOString() }));
        setCatalog((p) => [...stamped, ...p]);
        if ((await flushSync()).storageError) {
          toast.error("Device storage is full. Keep this page open and back up your cards.");
          setParsed(null);
          return;
        }
      }
      toast.success(`Imported ${job.items.length} ${job.items.length === 1 ? "card" : "cards"}${useServer ? "" : " on this device"}`);
      setParsed(null);
      setMapping({});
      setAttempt(null);
    } catch (err) {
      setAttempt({ ...job });
      toast.error(`Import paused. ${job.offset} of ${job.items.length} confirmed. ${err.message}`);
    } finally { setImporting(false); }
  };

  const cancel = () => { setParsed(null); setMapping({}); setAttempt(null); };

  if (!parsed) {
    return (
      <button
        className="btn btn-outline btn-sm"
        onClick={() => fileRef.current?.click()}
      >
        <IconUpload size={12} /> Import CSV
        <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv" style={{ display: "none" }} onChange={onFile} />
      </button>
    );
  }

  const previewRows = parsed.rows.slice(0, 3);
  const nameCol = Object.entries(mapping).find(([, v]) => v === "name")?.[0];

  return (
    <div className="card fade mb-12">
      <div className="lbl mb-6">CSV Import — Column Mapping</div>
      <div className="text-xxs text-dim mb-10">
        {parsed.rows.length} rows detected. Map each column below. Rows without a Name will be skipped.
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
          <thead>
            <tr>
              {parsed.headers.map((h) => (
                <th key={h} style={{ padding: "4px 8px", borderBottom: "1px solid var(--brd)", textAlign: "left" }}>
                  <div className="text-xxs text-dim mb-4">{h}</div>
                  <select
                    className="inp"
                    style={{ fontSize: 11, padding: "2px 4px" }}
                    disabled={importing || !!attempt}
                    value={mapping[h] || ""}
                    onChange={(e) => setMapping((p) => ({ ...p, [h]: e.target.value }))}
                  >
                    {CV_FIELDS.map(({ v, l }) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {previewRows.map((row, ri) => (
              <tr key={ri} style={{ opacity: 0.7 }}>
                {parsed.headers.map((h, ci) => (
                  <td key={ci} style={{ padding: "3px 8px", borderBottom: "1px solid var(--brd)", fontSize: 11, maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {row[ci] || ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!nameCol && (
        <div className="text-xs mt-8" style={{ color: "var(--orange)" }}>
          Map a column to "Name *" to enable import.
        </div>
      )}

      <div className="flex gap-8 mt-12">
        <button
          className="btn btn-primary btn-sm"
          onClick={doImport}
          disabled={importing || !nameCol}
        >
          {importing ? <Spinner size={12} /> : <IconUpload size={12} />}
          {attempt ? `Resume import (${attempt.offset} confirmed)` : `Import ${parsed.rows.length} ${parsed.rows.length === 1 ? "row" : "rows"}`}
        </button>
        <button className="btn btn-ghost btn-sm" disabled={importing} onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}
