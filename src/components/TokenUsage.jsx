import { useState } from "react";
import { resetTokenUsage } from "../lib/tokenUsage";
import { formatCost, spendingWarning } from "../lib/batchCost";
import { useOpenAiCosts } from "../hooks/useOpenAiCosts";
import BatchCostCalculator from "./BatchCostCalculator";
import "../styles/tokenUsage.css";

const total = (row) => row.input + row.output;
const format = (value) => value.toLocaleString("en-CA");
const amounts = (usd, fx) => "US$" + formatCost(usd) + " · C$" + formatCost(usd * fx);

export function PaidSearchEstimate({ count }) {
  const { settings, costs } = useOpenAiCosts();
  const usd = count * costs.research;
  const warning = spendingWarning(settings.warning, costs.recordedUsd * settings.fx, usd * settings.fx);
  return <>
    <p>US${formatCost(count * costs.fee)} in search fees plus tokens · Estimated total {amounts(usd, settings.fx)}</p>
    {warning && <p role="status" className="cost-warning">Estimated spending since reset {warning === "recorded" ? "has reached" : "would reach"} your C${formatCost(settings.warning)} warning.</p>}
  </>;
}

function RecordedUsage({ model }) {
  const { usage, settings, costs } = model;
  const [error, setError] = useState(false);
  const rows = [["Photo IDs", usage.identify, costs.identifyUsd], ["Research", usage.research, costs.researchUsd]];
  return <section className="cost-recorded" aria-label="Recorded usage">
    <div className="cost-row">
      <h3>Recorded on this device</h3>
      <strong>Est. {amounts(costs.recordedUsd, settings.fx)}</strong>
    </div>
    {rows.map(([name, row, usd]) =>
      <div className="token-row" key={name}>
        <div className="cost-row"><strong>{name} · {format(total(row))} tokens</strong><span>{amounts(usd, settings.fx)}</span></div>
        <span>{format(row.requests)} {row.requests === 1 ? "request" : "requests"} · {format(row.input)} in · {format(row.output)} out
          {row.requests > 0 && " · " + format(Math.round(total(row) / row.requests)) + " tokens per request"}
          {!!row.cached && " · " + format(row.cached) + " cached"}
          {!!row.cacheWrites && " · " + format(row.cacheWrites) + " cache writes"}</span>
      </div>)}
    {usage.research.requests > 0 && <p>Web searches · {format(usage.research.searches ?? 0)} reported
      {costs.assumedSearches > 0 && " + " + format(costs.assumedSearches) + " assumed (one per request without a search count)"}</p>}
    <p>Only responses with usage since reset count, including errors. Missing cache details use regular input pricing. Check your OpenAI bill for actual charges.</p>
    {error && <p role="alert">Could not reset usage. Check device storage.</p>}
    <button type="button" className="btn btn-ghost btn-sm" disabled={!usage.identify.requests && !usage.research.requests}
      onClick={() => setError(!resetTokenUsage())}>Reset token counts</button>
  </section>;
}

export default function TokenUsage({ selected = 0, identifyCount = 0, warningOnly = false }) {
  const model = useOpenAiCosts();
  const { usage, costs, settings } = model;
  const recorded = costs.recordedUsd * settings.fx;
  // For the actual selection, show the cost if every eligible photo needs AI.
  // A hypothetical local match rate should never hide this warning.
  const selection = identifyCount * costs.photo * settings.fx;
  const warning = spendingWarning(settings.warning, recorded, selection);
  return <>
    {!warningOnly && <details className="token-usage">
      <summary><strong>OpenAI · Batch cost calculator</strong>
        <span>{format(total(usage.identify) + total(usage.research))} tokens recorded · Est. C${formatCost(recorded)}</span>
      </summary>
      <BatchCostCalculator model={model} selected={selected} />
      <RecordedUsage model={model} />
    </details>}
    {warning && <p className="cost-warning" role="status">{warning === "recorded"
      ? "Estimated OpenAI spending since reset has reached your C$" + formatCost(settings.warning) + " warning."
      : "If all " + format(identifyCount) + " selected photo IDs need OpenAI, estimated spending since reset would reach C$" +
        formatCost(recorded + selection) + " (warning at C$" + formatCost(settings.warning) + ")."}</p>}
  </>;
}
