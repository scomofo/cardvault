import { useState } from "react";
import { dashboardAPI } from "../lib/api";
import { useData } from "../lib/DataContext";
import { fmtShort } from "../lib/utils";
import PriceChart from "./PriceChart";

export default function PortfolioHistory() {
  const { useServer, flushSync } = useData();
  const [history, setHistory] = useState(null);
  const [message, setMessage] = useState("");
  async function load() {
    setMessage("Checking saved values…");
    try {
      if (!useServer || (await flushSync()).pendingCount) throw new Error("Finish syncing your collection to save a daily value.");
      setHistory(await dashboardAPI.portfolio());
      setMessage("");
    } catch (error) { setMessage(error.message); }
  }
  return <details className="card collection-form" onToggle={(e) => { if (e.currentTarget.open) load(); }}>
    <summary>Portfolio history</summary>
    <p>Each day you use CardVault, the latest synced total in CAD replaces earlier observations for that UTC day. Changes include purchases and sales.</p>
    {message && <p role="status">{message}</p>}
    {history && <>
      <PriceChart data={history.filter((point) => point.priced > 0)} />
      {history.length === 1 && <p>Check back another day to see change over time.</p>}
      <div className="collection-scroll">{history.slice().reverse().map((point) => <div className="collection-row" key={point.date}>
        <span>{point.date}</span><span>{point.priced} of {point.owned} priced</span>
        <strong>{point.priced ? fmtShort(point.price) : "—"}</strong></div>)}</div>
      <button className="btn btn-ghost" onClick={load}>Refresh history</button>
    </>}
  </details>;
}
