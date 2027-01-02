import { useState } from "react";
import { heldGroups, groupCsv, researchTerms } from "../../lib/stackPlan";
import { approvalKey } from "../../lib/priceChecks";
import { PaidSearchEstimate } from "../TokenUsage";
import { GroupEditor } from "./GroupDrafts";
import BatchPhoto from "./BatchPhoto";

const labels = { lot: "Lot", quantity: "Quantity listing", player: "Player lot", team: "Team lot", bulk: "Bulk" };
function download(group, entries) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff", groupCsv(group, entries)], { type: "text/csv;charset=utf-8" }));
  link.download = "CardVault-" + group.kind + "-" + group.id.slice(0, 8) + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Groups({ actions, disabled }) {
  const { plan, session } = actions;
  const holds = heldGroups(session.entries);
  if (!plan.groups.length && !holds.length) return null;
  return <details className="stack-section" open={holds.length > 0}>
    <summary>Lots and quantity listings · {plan.groups.length} suggested · {holds.length} held</summary>
    <p className="batch-help">Suggestions cover the whole batch. Holding a group keeps every copy out of individual drafts. Review the group and save one draft to reserve all copies. You can also export a packing list or release the hold.</p>
    {[...holds, ...plan.groups].map((group) => <div className="stack-group" key={group.id || group.members[0]}>
      <div><strong>{labels[group.kind]} · {group.title}</strong>
        <span>{group.members.length} {group.members.length === 1 ? "card" : "cards"}{group.id ? " on hold" : ""}</span></div>
      <ul>{group.members.map((id) => {
        const { entry } = plan.byId.get(id);
        return <li key={id}>{[entry.storageLocation, entry.card.year, entry.card.set, entry.card.name,
          entry.card.number && "#" + entry.card.number, entry.card.parallel].filter(Boolean).join(" · ")}</li>;
      })}</ul>
      {group.id && <GroupEditor key={group.id + group.members.join(",")} actions={actions} disabled={disabled} group={group} />}
      <div className="batch-toolbar">
        {group.id ? <>
          <button className="btn btn-outline" onClick={() => download(group, session.entries)}>Export packing list</button>
          <button className="btn btn-ghost" disabled={disabled} onClick={() => actions.release(group.id)}>Release group</button>
        </> : <button className="btn btn-outline" disabled={disabled} onClick={() => actions.hold(group)}>Hold {group.members.length} for {labels[group.kind].toLowerCase()}</button>}
      </div>
    </div>)}
  </details>;
}

function BaseChecks({ actions, disabled }) {
  const [checks, setChecks] = useState(new Map());
  const [open, setOpen] = useState(false);
  const eligible = actions.plan.rows.filter((info) => info.allowQuick);
  const count = eligible.filter(({ entry, proof }) => checks.get(entry.id) === proof).length;
  if (!eligible.length) return null;
  return <details className="stack-section" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Check base cards together · {eligible.length}</summary>
    <p className="batch-help">Check the name, set, number and finish on each copy. Leave any variant unchecked for a closer look. Condition is a separate step.</p>
    {open && <div className="stack-base-list">{eligible.map(({ entry, proof }) => {
      const { card, id } = entry;
      return <label key={id}>
        <input type="checkbox" disabled={disabled} checked={checks.get(id) === proof} onChange={(event) => {
          const next = new Map(checks);
          if (event.target.checked) next.set(id, proof);
          else next.delete(id);
          setChecks(next);
        }} />
        <BatchPhoto imageId={entry.frontImgId} alt="Front" /><BatchPhoto imageId={entry.backImgId} alt="Back" />
        <span><strong>{card.name}</strong>{card.year} · {card.set} · #{card.number}<small>{entry.storageLocation}</small></span>
      </label>;
    })}</div>}
    <button className="btn btn-outline" disabled={disabled || !count} onClick={async () => {
      if (await actions.confirmBases(checks) !== false) setChecks(new Map());
    }}>Confirm {count} checked as base</button>
  </details>;
}

function PriceChecks({ actions, disabled }) {
  const [approved, setApproved] = useState("");
  const { plan: { searches, totalSearches, rows }, checkingPrice } = actions;
  const key = approvalKey(searches);
  const blocked = disabled || !actions.auto.openaiAvailable || !!actions.recognition.pending || !searches.length;
  const results = rows.filter((info) => info.research).length;
  return <details className="stack-section">
    <summary>Price research · {totalSearches} eligible {totalSearches === 1 ? "search" : "searches"} · {results} cards checked</summary>
    <p className="batch-help">Past sales appear on matching cards for free. Select a card and confirm the exact version and condition first. Unpriced special editions and high-value cards qualify when you have no matching sale. In each card’s details, include or exclude it from the preview.</p>
    <p className="batch-help">OpenAI receives card details as text. Each approved request allows one web search. Preview the estimated cost before approving. <a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noreferrer">Check current rates</a></p>
    {!actions.auto.openaiAvailable && <p className="batch-help">Connect an OpenAI key in Settings for optional paid searches.</p>}
    {checkingPrice ? <div className="batch-toolbar"><span role="status">Searching {checkingPrice.number} of {checkingPrice.total}</span>
      <button className="btn btn-outline" onClick={actions.stopResearch}>Stop searches</button></div> :
      approved === key && searches.length ? <div className="stack-approval">
        <strong>{searches.length} of {totalSearches} selected searches</strong>
        <PaidSearchEstimate count={searches.length} />
        <ol>{searches.map(({ key, card, ids }) => <li key={key}>{researchTerms(card)}{ids.length > 1 ? " · " + ids.length + " copies" : ""}</li>)}</ol>
        <p className="batch-help">Includes selected cards in other filters. Matching copies share a search. Results never set your asking price. No automatic retries.</p>
        <div className="batch-toolbar">
          <button className="btn btn-primary" disabled={blocked} onClick={() => {
            setApproved("");
            actions.checkPrices(approved);
          }}>Run {searches.length} paid {searches.length === 1 ? "search" : "searches"}</button>
          <button className="btn btn-ghost" onClick={() => setApproved("")}>Cancel</button>
        </div>
      </div> :
      <button className="btn btn-outline" disabled={blocked} onClick={() => setApproved(key)}>Preview paid searches ({searches.length})</button>}
  </details>;
}

export default function StackPlanPanel({ actions, disabled }) {
  const { rows, settings, rules } = actions.plan;
  return <section className="card stack-plan" aria-label="Selling plan">
    <header><h2>Selling plan</h2><span>{rows.filter((info) => info.route === "single").length} singles · {rows.filter((info) => info.route === "unpriced").length} unpriced · {rows.filter((info) => info.reasons.length).length} exceptions</span></header>
    <details className="stack-section">
      <summary>Suggest singles from C${rules.floor.toFixed(2)} in proceeds</summary>
      <p className="batch-help">These are selling targets. Below the target, CardVault suggests player lots first, then team lots, then bulk. Each card’s minimum proceeds still controls draft creation.</p>
      <div className="batch-form-grid">{[["floor", "Target take-home per single (CAD)"], ["high", "Review card values from (CAD)"], ["searches", "Paid searches per approval (1–10)"]].map(([key, label]) =>
        <label key={key}>{label}<input type="number" className="inp" min={key === "floor" ? 0 : key === "high" ? 0.01 : 1} step={key === "searches" ? 1 : 0.01} max={key === "searches" ? 10 : 1000000}
          value={settings[key]} disabled={disabled} onChange={(event) => actions.changeRules({ [key]: event.target.value })}
          onBlur={() => { if (!settings[key] || +settings[key] !== rules[key]) actions.changeRules({ [key]: String(rules[key]) }); }} /></label>)}</div>
    </details>
    <BaseChecks actions={actions} disabled={disabled} />
    <Groups actions={actions} disabled={disabled} />
    <PriceChecks actions={actions} disabled={disabled} />
  </section>;
}
