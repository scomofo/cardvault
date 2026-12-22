import { useEffect, useState } from "react";
import { readTokenUsage, resetTokenUsage, subscribeTokenUsage } from "../lib/tokenUsage";
import "../styles/tokenUsage.css";

const total = (row) => row.input + row.output;
const format = (value) => value.toLocaleString();

export default function TokenUsage() {
  const [usage, setUsage] = useState(readTokenUsage);
  const [error, setError] = useState(false);
  useEffect(() => {
    const refresh = () => setUsage(readTokenUsage());
    const unsubscribe = subscribeTokenUsage(refresh);
    refresh();
    return unsubscribe;
  }, []);
  const requests = usage.identify.requests + usage.research.requests;
  return <details className="token-usage">
    <summary>OpenAI · {requests ? format(total(usage.identify) + total(usage.research)) + " tokens recorded" : "0 tokens recorded · Local matches use none"}</summary>
    {[["Photo IDs", usage.identify], ["Research", usage.research]].map(([name, row]) =>
      <div className="token-row" key={name}>
        <strong>{name} · {format(total(row))} tokens</strong>
        <span>{format(row.requests)} {row.requests === 1 ? "request" : "requests"} · {format(row.input)} in · {format(row.output)} out
          {row.requests > 0 && " · " + format(Math.round(total(row) / row.requests)) + " tokens per request"}</span>
      </div>)}
    <p>Only usage reported to this device since reset is counted, including errors with usage data. Local OCR and cached matches use zero tokens.</p>
    {error && <p role="alert">Could not reset usage. Check device storage.</p>}
    <button type="button" className="btn btn-ghost btn-sm" disabled={!requests} onClick={() => setError(!resetTokenUsage())}>Reset token counts</button>
  </details>;
}
