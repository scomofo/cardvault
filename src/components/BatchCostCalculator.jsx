import { useState } from "react";
import { COST_LIMITS, DEFAULT_COSTS, formatCost, projectBatch, spendingWarning, validCostField } from "../lib/batchCost";

const format = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 4 }).format;
const exchangeRate = new Intl.NumberFormat("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format;
const batchFields = { cards: "Cards in batch", local: "Local matches (%)", searches: "Paid searches per 100", warning: "Warn at (CAD)" };
const photoFields = { image: "Image tokens per pair", text: "Prompt tokens", photoOutput: "ID output (max 400)" };
const researchFields = { researchInput: "Input incl. search results", researchOutput: "Research output (max 500)" };
const rateFields = {
  inputRate: "Input / 1M", outputRate: "Output / 1M", cachedRate: "Cache reads / 1M",
  writeRate: "Cache writes / 1M", searchRate: "Searches / 1,000", fx: "CAD per USD",
};

function CostTable({ costs, settings }) {
  return <table aria-label="Projected cost by batch size">
    <thead><tr><th scope="col">Cards</th><th scope="col">USD</th><th scope="col">CAD</th></tr></thead>
    <tbody>{[1, 100, 1000, 10000].map((size) => {
      const { usd, cad } = projectBatch(costs, settings, size);
      return <tr key={size} className={size === settings.cards ? "cost-current" : ""}>
        <th scope="row">{size === 1 ? "Per card" : format(size)}</th>
        <td>{formatCost(usd)}</td><td>{formatCost(cad)}</td>
      </tr>;
    })}</tbody>
  </table>;
}

function Projection({ costs, settings }) {
  const batch = projectBatch(costs, settings);
  const recorded = costs.recordedUsd * settings.fx;
  const warning = spendingWarning(settings.warning, recorded, batch.cad);
  return <div className="cost-results">
    <div>
      <div className="cost-total" aria-live="polite">
        <span>Projected for {format(settings.cards)} {settings.cards === 1 ? "card" : "cards"}</span>
        <strong>C${formatCost(batch.cad)}</strong>
        <span>US${formatCost(batch.usd)} · C${exchangeRate(settings.fx)} per US$1</span>
      </div>
      <div className="cost-row"><span>Photo IDs × {format(batch.ids)}</span><strong>C${formatCost(batch.ids * costs.photo * settings.fx)}</strong></div>
      <div className="cost-row"><span>Research × {format(batch.searches)}</span><strong>C${formatCost(batch.searches * costs.research * settings.fx)}</strong></div>
      <div className="cost-row"><span>Search fees included</span><span>C${formatCost(batch.fees * settings.fx)}</span></div>
    </div>
    <CostTable costs={costs} settings={settings} />
    <p className="cost-unit">Per OpenAI request · Photo ID <strong>C${formatCost(costs.photo * settings.fx)}</strong> · Sales research with search <strong>C${formatCost(costs.research * settings.fx)}</strong></p>
    {warning === "projected" && <p role="status" className="cost-warning">
      Estimated total since reset with this batch is C${formatCost(recorded + batch.cad)}. Your warning is set at C${formatCost(settings.warning)}.
    </p>}
  </div>;
}

export default function BatchCostCalculator({ model, selected }) {
  const { settings, costs, usage, update, unsaved } = model;
  const [editing, setEditing] = useState({});
  const [expanded, setExpanded] = useState(false);
  const invalid = Object.entries(editing).some(([key, value]) => value === "" || !validCostField(key, Number(value)));
  function clearEdit(key) {
    setEditing(({ [key]: _, ...rest }) => rest);
  }
  function change(key, value) {
    setEditing({ ...editing, [key]: value });
    if (value !== "" && validCostField(key, Number(value))) update({ [key]: Number(value) });
  }
  function fields(labels, disabled = false) {
    return <div className="cost-fields">{Object.entries(labels).map(([key, label]) => {
      const [min, max, whole] = COST_LIMITS[key];
      const value = editing[key] ?? settings[key];
      const error = value === "" || !validCostField(key, Number(value));
      return <label key={key}>
        <span>{label}</span>
        <input className="inp" type="number" value={value} min={min} max={max} step={whole ? 1 : "any"}
          required disabled={disabled} aria-invalid={error} onChange={(event) => change(key, event.target.value)}
          onBlur={() => { if (!error) clearEdit(key); }} />
        {error && <small>Enter {whole ? "a whole number" : "a value"} from {min} to {format(max)}.</small>}
      </label>;
    })}</div>;
  }
  const photoAverage = settings.averages && usage.identify.requests > 0;
  const researchAverage = settings.averages && usage.research.requests > 0;
  return <section className="cost-calculator" aria-label="Batch cost calculator">
    <div className="cost-row">
      <h3>Plan a batch</h3>
      {selected > 0 && <button type="button" className="btn btn-outline btn-sm" onClick={() => { clearEdit("cards"); update({ cards: selected }); }}>
        Use selected count ({format(selected)})
      </button>}
    </div>
    {fields(batchFields)}
    <p>Local OCR and reused matches are free. The estimate assumes one OpenAI photo ID for each remaining card. Count one paid search per unique version and condition.</p>
    {invalid ? <p role="alert">Check the highlighted fields. Spending warnings use the last valid values.</p> :
      <Projection costs={costs} settings={settings} />}
    <p>Warnings include spending since reset and never block requests. Set the warning to zero to turn it off.</p>
    <button type="button" className="btn btn-outline btn-sm cost-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "Hide" : "Edit"} token estimates &amp; rates</button>
    {expanded && <div className="cost-options">
      <label className="cost-check"><input type="checkbox" checked={settings.averages} disabled={invalid && !settings.averages}
        onChange={(event) => update({ averages: event.target.checked })} />Use recorded averages per request</label>
      <p>Averages include reported cache pricing. CardVault uses the manual estimates below until it has a sample for that activity.</p>
      <h4>Photo ID · {photoAverage ? "using recorded average, manual estimates paused" : "estimated tokens per request"}</h4>
      {fields(photoFields, photoAverage)}
      <p>High detail · front up to 640 px and back up to 960 px. Adjust image tokens for your photos.</p>
      <h4>Sales research · {researchAverage ? "using recorded average, manual estimates paused" : "estimated tokens per request"}</h4>
      {fields(researchFields, researchAverage)}
      <p>Each lookup includes one web search. Manual estimates use regular input pricing.</p>
      <h4>GPT-6 Luna · standard rates in USD</h4>
      {fields(rateFields)}
      <p>Default rates checked Dec 22, 2026. The exchange rate is a planning assumption. Rate changes also reprice recorded usage. <a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noreferrer">OpenAI pricing</a></p>
      <button className="btn btn-ghost btn-sm" type="button" onClick={() => {
        update(DEFAULT_COSTS);
        setEditing({});
      }}>Restore calculator defaults</button>
    </div>}
    {unsaved && <p role="alert">Could not save calculator settings on this device.</p>}
  </section>;
}
