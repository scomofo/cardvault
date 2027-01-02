import { conditionLabel } from "../../lib/batchDraft";
import { researchTerms } from "../../lib/stackPlan";

const routes = {
  keep: "Keep in collection", single: "Sell individually", held: "On hold", quantity: "Quantity listing", player: "Player lot", team: "Team lot",
  bulk: "Set aside for bulk", review: "Review first", unpriced: "Choose an asking price", costs: "Add shipping costs",
};

function Source({ source, children }) {
  return /^https:\/\//i.test(source?.url) ? <a target="_blank" rel="noreferrer" href={source.url}>{children}</a> : children;
}

function PriceNote({ research, edit, disabled }) {
  if (research.error) return <div><p className="batch-error">{research.error}</p>
    <button className="btn btn-ghost" disabled={disabled} onClick={() => edit({ research: null, researchFlag: true })}>Return to search preview</button>
  </div>;
  return <div className="stack-results">
    <strong>OpenAI research · Verify the sale and version</strong>
    <p>{research.summary.split(/(\[\d+\])/).map((text, i) => i % 2
      ? <Source source={research.sources[Number(text.slice(1, -1)) - 1]} key={i}>{text}</Source> : text)}</p>
    {research.sources.map((source, i) => <div key={i}><Source source={source}>[{i + 1}] {source.title || source.url}</Source></div>)}
  </div>;
}

export function PriceOptions({ info, edit }) {
  const { entry, comparable, research } = info;
  const terms = researchTerms(entry.card);
  return <div className="batch-toolbar stack-pricing">
    {entry.card.name && <a href={"https://www.ebay.ca/sch/i.html?LH_Sold=1&LH_Complete=1&_nkw=" + encodeURIComponent(terms)} target="_blank" rel="noreferrer">View sold listings on eBay Canada</a>}
    {entry.card.serialNumber && <span className="batch-help">Check numbered copies individually using the sold listings.</span>}
    {!research && !entry.card.serialNumber && entry.disposition !== "lot" && (comparable ? <label className="batch-check">
      <input type="checkbox" checked={!!info.eligible || !!entry.researchFlag} onChange={(event) => edit({ researchFlag: event.target.checked })} />
      Include in paid search preview
    </label> : <span className="batch-help">For price research, confirm the name, set, year, number, variant and condition.</span>)}
  </div>;
}

export default function StackRowAdvice({ info, disabled, edit }) {
  const { entry, route, reasons, copyCount, copies, reviewed, high, special, ownSale, proof, research } = info;
  return <section className="stack-advice">
    <div><strong>{entry.groupHold?.title || routes[route]}</strong>
      {reasons.length > 0 && <span>{reasons.join(" · ")}</span>}</div>
    {copyCount > 0 && <p>{copyCount} possible {copyCount === 1 ? "copy" : "copies"} · {copies.map((other) =>
      [other.location || "No location", other.status, other.parallel, other.condition && conditionLabel(other.condition)]
        .filter(Boolean).join(" / ")).join(" · ")}{copyCount > copies.length ? " …" : ""}</p>}
    {(high || special || copyCount > 0) && entry.identityConfirmed && entry.conditionConfirmed &&
      <label className="batch-check"><input type="checkbox" checked={reviewed} disabled={disabled}
        onChange={(event) => edit({ reviewStamp: event.target.checked ? proof : null })} />
        {copyCount > 0 ? "I verified this separate copy and its details" : "I checked the edition and value"}</label>}
    {ownSale && <p>Your last comparable sale · C${ownSale.amount.toFixed(2)}{ownSale.date && " · " + ownSale.date.slice(0, 10)}</p>}
    {research && <PriceNote research={research} edit={edit} disabled={disabled} />}
  </section>;
}
