import { useMemo, useState, useEffect } from "react";
import { useData } from "../lib/DataContext";
import { fmtShort, download } from "../lib/utils";
import { listChecklists, readChecklist } from "../lib/storage";
import { collectionSets } from "../lib/sets";
import { csvCell } from "../lib/ebayCsv";

function ChecklistRows({ group }) {
  const [limit, show] = useState(40);
  const [mode, setMode] = useState("missing");
  const [query, setQuery] = useState("");
  const rows = mode === "missing" ? group.missing : group.duplicates;
  const filtered = rows.filter((entry) => {
    const row = Array.isArray(entry) ? entry[0] : entry;
    return [row.name, row.number, row.variant || row.parallel].join(" ").toLowerCase().includes(query.toLowerCase());
  });
  function missingCsv() {
    const lines = group.missing.map((row) => [row.year, row.set, row.name, row.number, row.variant].map(csvCell).join(","));
    download(["Year,Set,Name,Card #,Variant", ...lines].join("\r\n"), "missing-cards.csv");
  }
  return <details>
    <summary>{group.references.size ? `${group.missing.length} missing · ` : ""}{group.duplicates.length} repeated prints</summary>
    <div className="collection-actions">
      {["missing", "duplicates"].map((value) => <button key={value} className={`chip ${mode === value ? "active" : ""}`}
        onClick={() => { setMode(value); show(40); }}>{value === "missing" ? "Missing cards" : "Duplicates"}</button>)}
      {group.missing.length > 0 && <button className="chip" onClick={missingCsv}>Download missing CSV</button>}
    </div>
    {rows.length > 0 && <input className="inp" type="search" aria-label="Search checklist" placeholder="Search name, number or variant"
      value={query} onChange={(e) => { setQuery(e.target.value); show(40); }} />}
    {!filtered.length && <p>{mode === "missing" && !group.references.size ? "No matching checklist selected." : "No cards in this list."}</p>}
    <div className="collection-scroll">
      {filtered.slice(0, limit).map((entry, index) => {
        const copies = Array.isArray(entry) ? entry : [];
        const card = copies.length ? copies[0] : entry;
        return <div key={index} className="collection-row">
          <span>#{card.number} · {card.name} · {card.variant || card.parallel || "Base"}</span>
          {copies.length > 0 && <span>{copies.length} copies · {copies.slice(0, 8).map((copy) =>
            copy.storageLocation || copy.binder || "No location").join(", ")}</span>}
        </div>;
      })}
      {filtered.length > limit && <button className="chip" onClick={() => show(limit + 40)}>Show more</button>}
    </div>
  </details>;
}

export default function SetsView() {
  const { catalog } = useData();
  const [files, setFiles] = useState([]);
  const [source, choose] = useState("");
  const [reference, setReference] = useState([]);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [limit, show] = useState(20);
  useEffect(() => {
    let active = true;
    listChecklists().then((rows) => {
      if (!active) return;
      setFiles(rows);
      if (rows.length === 1) choose(rows[0].name);
    }).catch(() => setMessage("Checklists are unavailable on this device."));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    setReference([]);
    if (!source) return;
    let active = true;
    setMessage("Reading checklist…");
    readChecklist(source).then((rows) => {
      if (active) { setReference(rows); setMessage(""); }
    }).catch(() => { if (active) setMessage("Unable to read this checklist."); });
    return () => { active = false; };
  }, [source]);
  const groups = useMemo(() => collectionSets(catalog, reference), [catalog, reference]);
  const visible = groups.filter((row) => [row.year, row.set].join(" ").toLowerCase().includes(query.toLowerCase()));
  return <section>
    <div className="card collection-form">
      <h2>Set completion</h2>
      <p>Compare owned cards with a reference file imported in Settings. Each year, set, name, number and variant counts once. A blank variant means base. Sold cards are excluded.</p>
      <div className="collection-fields">
        <label>Checklist on this device<select className="inp" value={source} onChange={(e) => { choose(e.target.value); show(20); setMessage(""); }}>
          <option value="">Collection only</option>
          {files.map((file) => <option key={file.name} value={file.name}>{file.name} · {file.count}</option>)}
        </select></label>
        <label>Search sets<input type="search" className="inp" value={query} onChange={(e) => { setQuery(e.target.value); show(20); }} /></label>
      </div>
      {message && <p role="status">{message}</p>}
      {!visible.length && <p>No sets to show. Add a year and set to your cards or choose a checklist.</p>}
    </div>
    {visible.slice(0, limit).map((group) => <article className="card collection-form" key={group.key}>
      <div className="collection-row"><h3>{group.year} {group.set}</h3>
        <strong className="gold">{group.priced ? fmtShort(group.value) + " CAD" : "Unpriced"}</strong>
      </div>
      <p>{group.owned} owned · {group.prints.size} distinct prints · {group.priced} priced</p>
      {group.percent != null ? <>
        <strong>{group.matched} of {group.references.size} matched · {Math.floor(group.percent)}%</strong>
        <progress style={{ width: "100%", accentColor: "var(--acc2)" }} aria-label="Set completion" max={group.references.size} value={group.matched} />
      </> : <p>Choose a matching checklist to measure progress.</p>}
      <ChecklistRows group={group} />
    </article>)}
    {visible.length > limit && <button className="btn btn-ghost" onClick={() => show(limit + 20)}>Show more sets</button>}
  </section>;
}
