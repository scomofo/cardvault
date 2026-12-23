import { useMemo } from "react";
import { useOpenAiCosts } from "../../hooks/useOpenAiCosts";
import { batchPerformance } from "../../lib/batchPerformance";
import { formatCost } from "../../lib/batchCost";
import "../../styles/batchPerformance.css";

const percent = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 1, style: "percent" });
function timeLabel(ms) {
  if (ms == null) return "—";
  return ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";
}

function Metric({ label, value, children }) {
  return <div>
    <dt>{label}</dt>
    <dd>{value}</dd>
    <dd>{children}</dd>
  </div>;
}

export default function BatchPerformance({ entries, jobs }) {
  const { settings, costs } = useOpenAiCosts();
  const unitCad = costs.photo * settings.fx;
  const stats = useMemo(() => batchPerformance(entries, jobs, unitCad), [entries, jobs, unitCad]);
  if (!stats.photos) return null;
  return <section className="batch-performance card" aria-label="Batch performance">
    <header>
      <h2>Batch performance</h2>
      <span>{stats.completed} of {stats.photos} processed{stats.pending > 0 && " · " + stats.pending + " pending"}</span>
    </header>
    <dl>
      <Metric label="Local matches" value={stats.completed ? percent.format(stats.local / stats.completed) : "—"}>
        {stats.local} of {stats.completed} reads
      </Metric>
      <Metric label="Reviewed accuracy" value={stats.reviewed ? percent.format(stats.accuracy / 100) : "—"}>
        {stats.reviewed ? stats.correct + " of " + stats.reviewed + " unchanged" : "Confirm a match to start"}
      </Metric>
      <Metric label="Average ID time" value={timeLabel(stats.meanMs)}>
        {stats.timed ? stats.timed + (stats.timed === 1 ? " timed read" : " timed reads") : "No timed reads yet"}
      </Metric>
      <Metric label="Est. API savings" value={"C$" + formatCost(stats.savedCad)}>
        {stats.openAiSkipped} OpenAI {stats.openAiSkipped === 1 ? "call" : "calls"} avoided
      </Metric>
    </dl>
    <details>
      <summary>{stats.noCall} matched without a new API call · {stats.failed} failed</summary>
      <p>{stats.local} local matches and {stats.reused} reused results. Counts include the latest completed read per photo card still in this batch, including saved drafts. Pending retries replace earlier results.</p>
      <p>Accuracy compares the suggested name, set, year and number with your confirmed values. Both must be complete. Check the finish and condition separately.</p>
      <p>Time runs from loading the photos to a result or failure, including rate limits. It excludes time queued before the read and time you spend handling cards.</p>
      <p>Only local or reused results in OCR then OpenAI mode count toward savings. Each avoided call is valued at C${formatCost(unitCad)} using your current calculator settings. This estimate excludes price research and earlier attempts.</p>
    </details>
  </section>;
}
