import { useMemo } from "react";
import { IconCamera, IconChevron, IconUpload } from "./Icons";
import { summarizeCatalog } from "../lib/valuation";

const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });

function CardStack() {
  return <svg className="vault-stack" viewBox="0 0 198 174" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="foil" x2="1" y2="1"><stop stopColor="#72ddff" /><stop offset=".46" stopColor="#a197ff" /><stop offset="1" stopColor="#ffc9a7" /></linearGradient>
      <pattern id="stripe" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(36)">
        <path d="M0 0V7" stroke="#fff" strokeOpacity=".13" strokeWidth="2" />
      </pattern>
    </defs>
    {[-17, 0, 16].map((angle, i) => <g key={angle} transform={`translate(${19 + i * 32} 22) rotate(${angle} 43 60)`}>
      <rect width="88" height="126" rx="7" fill={["#2b4169", "#584384", "#18284a"][i]} stroke="url(#foil)" strokeWidth="2" />
      <rect x="5" y="5" width="78" height="116" rx="4" fill="url(#stripe)" stroke="url(#foil)" />
      <path d="M11 62L44 22L77 62L44 102Z" fill="#142141" stroke="url(#foil)" strokeWidth="2" />
      <path d="M44 33L49 55L68 62L49 68L44 91L39 68L20 62L39 55Z" fill="url(#foil)" />
      <path d="M12 13H34M54 113H76" stroke="url(#foil)" strokeWidth="3" />
    </g>)}
  </svg>;
}

export default function VaultOverview({ catalog, onNavigate }) {
  const summary = useMemo(() => summarizeCatalog(catalog), [catalog]);
  const empty = catalog.length === 0;
  return <section className="vault-overview">
    <div className="vault-overview-top">
      <div>
        <span className="vault-caption">{empty ? "Your collection" : "Estimated collection value · CAD"}</span>
        <h1>{empty ? "Start with a card" : summary.priced ? money.format(summary.value) : "Awaiting prices"}</h1>
        {empty
          ? <p>Photograph both sides or bring in a spreadsheet. Pick what to keep and what to sell later.</p>
          : <p>{summary.priced.toLocaleString()} of {summary.owned.toLocaleString()} owned cards priced
            {summary.comparable > 0 && <span className="vault-gain">Estimated gain / loss {money.format(summary.gain)} on {summary.comparable.toLocaleString()} with known cost</span>}
          </p>}
      </div>
      <CardStack />
    </div>
    <div className="seller-shortcuts">
      <button className="btn btn-primary" onClick={() => onNavigate({ view: "sell", focus: { type: "batch_capture" } })}><IconCamera size={18} /> Scan a batch</button>
      <button className="btn btn-outline" onClick={() => onNavigate("sell")}><IconUpload size={16} /> Add photos or resume batch</button>
      <button className="btn btn-ghost" onClick={() => onNavigate("cards")}>{empty ? "Import CSV or browse" : "Open collection"} <IconChevron size={16} /></button>
    </div>
  </section>;
}
