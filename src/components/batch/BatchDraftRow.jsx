import { samePrintKey } from "../../lib/stackPlan";
import { draftPreview, conditionLabel } from "../../lib/batchDraft";
import { CONDITIONS, TYPES } from "../../lib/constants";
import { fmtShort } from "../../lib/utils";
import BatchPhoto from "./BatchPhoto";
import ReferenceDetails from "../ReferenceDetails";
import StackRowAdvice, { PriceOptions } from "./StackRowAdvice";

function MatchReview({ entry, actions, disabled, confirm }) {
  const job = actions.recognition.jobs[entry.id];
  if (job) return <p className="batch-status" role="status">{job === "queued" ? "Queued for identification" : "Reading photos…"}</p>;
  const match = entry.identification;
  if (!match || entry.identityConfirmed) return null;
  const good = match.status === "suggested", failed = match.status === "failed";
  const candidate = match.suggestion;
  const details = candidate && [candidate.name, candidate.year, candidate.set, candidate.number && "#" + candidate.number,
    candidate.parallel || (match.variantStatus === "base" && "Base"), candidate.rarity].filter(Boolean).join(" · ");
  return <section className={"match-summary" + (good ? "" : " check")} aria-label="Identification result">
    <div className="match-header">
      <strong>{good ? "Suggested match" : failed ? "Couldn’t identify" : "Check this match"}</strong>
      {good && <button className="btn btn-outline btn-sm" disabled={disabled} onClick={confirm}>Confirm identity</button>}
      {failed && <>
        <button className="btn btn-outline btn-sm" disabled={disabled || !actions.auto.available} onClick={() => actions.identifyOnly(entry.id)}>Try again</button>
        {entry.backImgId && <button className="btn btn-ghost btn-sm" disabled={disabled || !actions.auto.available} onClick={() => actions.retryWithCurrentSet(entry.id)}>Retry with current set settings</button>}
      </>}
    </div>
    {match.provider === "local" && <p>Local match from {match.checklist || "your collection"} · No API call</p>}
    {match.reused && <p>Reused identical photos · No extra API call</p>}
    {!good && details && <p>{details}</p>}
    {match.provider === "local" && <ReferenceDetails details={match.referenceDetails} truncated={match.referenceDetailsTruncated} />}
    {match.evidence && <p>{match.evidence}</p>}
    {match.reasons?.length > 0 && <p>{match.reasons.join(" ")}</p>}
  </section>;
}

export default function BatchDraftRow({ entry, actions, disabled, onNavigate }) {
  const status = actions.readiness(entry), preview = draftPreview(entry);
  const saved = entry.stage === "saved";
  const keep = entry.disposition === "keep";
  const selling = !keep && !entry.groupHold;
  const savedCard = keep || entry.savedGroup;
  const savedLabel = keep ? "In collection" : entry.savedGroup ? "Group saved" : "Draft saved";
  const info = actions.plan.byId.get(entry.id);
  const reference = entry.identification;
  const net = info ? info.net : status.proceeds;
  const edit = (updates) => actions.patch(entry.id, updates);
  return (
    <article className={`card batch-row batch-row-${status.bucket}`}>
      <div className="batch-row-heading">
        <label className="batch-select">
          <input type="checkbox" checked={entry.selected} disabled={disabled || saved} onChange={(event) => edit({ selected: event.target.checked })} aria-label={`Select ${entry.card.name || "unnamed card"}`} />
          <BatchPhoto optional={keep} imageId={entry.frontImgId} alt={entry.card.name || "Front photo"} />
          {entry.backImgId && entry.source === "photo" && <BatchPhoto imageId={entry.backImgId} alt="Back photo" />}
        </label>
        <div className="batch-row-name"><strong>{entry.card.name || "Card needs identification"}</strong><span>{[entry.card.year, entry.card.set, entry.card.number && "#" + String(entry.card.number).replace(/^#\s*/, ""), entry.card.parallel].filter(Boolean).join(" · ") || "Add card details below"}</span>{entry.storageLocation && <span className="stack-location">{entry.storageLocation}</span>}</div>
        <div className="batch-row-total"><span className="badge badge-dim">{saved ? savedLabel : status.bucket === "lot" ? "Lot / low return" : status.ready ? (keep ? "Ready to keep" : "Ready for draft") : "Needs review"}</span>{selling && <><strong>{net == null ? "—" : fmtShort(net)}</strong><small>Estimated proceeds</small></>}</div>
      </div>
      {!saved && entry.source === "photo" && !entry.groupHold && <div className="batch-toolbar batch-purpose" role="group" aria-label="Save destination">
        <button type="button" className="chip" disabled={disabled} aria-pressed={keep} onClick={() => edit({ disposition: "keep" })}>Keep in collection</button>
        <button type="button" className="chip" disabled={disabled} aria-pressed={!keep && entry.disposition !== "lot"} onClick={() => edit({ disposition: "sell" })}>Prepare for sale</button>
      </div>}
      {!saved && <MatchReview entry={entry} actions={actions} disabled={disabled} confirm={() => edit({ identityConfirmed: true })} />}
      {entry.identityConfirmed && reference?.provider === "local" && reference.referenceDetails?.length > 0 &&
        reference.suggestion && samePrintKey(reference.suggestion) === samePrintKey(entry.card) && (
          <ReferenceDetails details={reference.referenceDetails} truncated={reference.referenceDetailsTruncated} />
      )}
      {info && <StackRowAdvice info={info} disabled={disabled} edit={edit} />}
      {entry.error && <p className="batch-error" role="alert">{entry.error}</p>}
      {!saved && status.issues.length > 0 && <p className="batch-help">{status.issues.join(" · ")}</p>}
      {saved ? <div className="batch-toolbar"><span className="batch-help">{keep ? "Saved in Collection without a listing." : entry.savedGroup ? "See Group drafts for the current reservation." : "Check Sales for the current marketplace status."}</span>
        {onNavigate && <button className="btn btn-outline" onClick={() => onNavigate(savedCard ? { view: "cards", focus: { type: "card", id: entry.itemId } } : { view: "sales", focus: { type: "listing", id: entry.listingId } })}>{savedCard ? "Open card" : "Open draft"}</button>}
      </div> : (
        <details>
          <summary>{selling ? "Review details, photos and listing preview" : "Review card details and photos"}</summary>
          <fieldset disabled={disabled} className="batch-fields">
            <div className="batch-photos">
              {["front", "back"].map((side) => <div key={side}>
                <BatchPhoto optional={keep} imageId={entry[`${side}ImgId`]} alt={`${side} of ${entry.card.name || "card"}`} />
                {entry.source === "photo" && <label className="btn btn-outline batch-upload">Add / replace {side}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) actions.replacePhoto(entry, side, file); }} /></label>}
              </div>)}
            </div>
            {entry.source === "inventory" && <p className="batch-help">Existing inventory card: identity, photos, condition and cost are preserved. To correct these, edit the card in Collection, then remove and reselect it here.</p>}
            <div className="batch-form-grid">
              {[["name", "Card / player name"], ["set", "Set"], ["year", "Year"], ["number", "Card number"], ["parallel", "Parallel / variant"], ["rarity", "Rarity"], ["manufacturer", "Manufacturer"], ["sport", "Sport"], ["team", "Team"], ["serialNumber", "Serial number"], ["grade", "Assigned grade"], ["gradingCompany", "Grading company"], ["certNumber", "Certificate number"]].map(([field, label]) => <label key={field}>{label}<input className="inp" value={entry.card[field] || ""} readOnly={entry.source === "inventory"} onChange={(event) => actions.updateCard(entry, field, event.target.value)} /></label>)}
              <label>Acquisition cost (CAD)<input className="inp" type="number" min="0" step="0.01" placeholder="Unknown"
                value={entry.card.costBasisKnown === 0 || entry.card.costBasisKnown === false ? "" : (entry.card.costBasis ?? "")} readOnly={entry.source === "inventory"}
                onChange={(event) => edit({ card: { ...entry.card, costBasis: event.target.value, costBasisKnown: event.target.value !== "" } })} /></label>
              <label>Binder<input className="inp" value={entry.card.binder || ""} readOnly={entry.source === "inventory"} onChange={(event) => edit({ card: { ...entry.card, binder: event.target.value } })} /></label>
              <label>Storage location<input className="inp" value={entry.storageLocation || ""} readOnly={entry.source === "inventory"} onChange={(event) => edit({ storageLocation: event.target.value })} placeholder="Box 2 · Divider B · 017" /></label>
              <label>Card type<select className="inp" value={entry.card.type || ""} disabled={entry.source === "inventory"} onChange={(event) => actions.updateCard(entry, "type", event.target.value)}>
                <option value="">Choose type</option>{TYPES.map((type) => <option key={type.v} value={type.v}>{type.l}</option>)}
              </select></label>
              <label>Inspected condition<select className="inp" value={entry.card.condition} disabled={entry.source === "inventory"} onChange={(event) => actions.updateCard(entry, "condition", event.target.value)}><option value="">Choose condition</option>{CONDITIONS.map((condition) => <option key={condition.v} value={condition.v}>{conditionLabel(condition.v)}</option>)}</select></label>
            </div>
            <div className="batch-toolbar">
              <label className="batch-check"><input type="checkbox" checked={entry.identityConfirmed} onChange={(event) => edit({ identityConfirmed: event.target.checked })} />Exact identity and variant reviewed</label>
              <label className="batch-check"><input type="checkbox" checked={entry.conditionConfirmed} disabled={!entry.card.condition} onChange={(event) => edit({ conditionConfirmed: event.target.checked })} />I inspected this condition</label>
              {entry.source === "photo" && entry.frontImgId && <>
                {!entry.identityConfirmed && !entry.identification?.suggestion && <button className="btn btn-outline" disabled={!actions.auto.available || (actions.auto.provider === "local" && !entry.backImgId) || !!actions.recognition.jobs[entry.id]} onClick={() => actions.identifyOnly(entry.id)}>Identify photo</button>}
                {actions.auto.anthropicAvailable && (!entry.setLock || entry.identityConfirmed) && <button className="btn btn-outline" disabled={!!actions.recognition.pending} onClick={() => actions.identify(entry.id)}>Identify &amp; price with Anthropic (paid)</button>}
              </>}
            </div>
            {entry.confidenceLabel && !entry.identification && <p className="batch-help">AI match label: {entry.confidenceLabel}. This is not a calibrated probability or authentication.</p>}
            {keep && <p className="batch-help">No price or shipping required. Unconfirmed condition stays unknown.</p>}
            {selling && <>
            <div className="batch-form-grid">
              {[["price", "Selling price (CAD)"], ["buyerShipping", "Buyer pays shipping (CAD)"], ["shippingCost", "Estimated postage (CAD)"], ["packagingCost", "Packaging (CAD)"], ["minProceeds", "Minimum proceeds (CAD)"]].map(([field, label]) => <label key={field}>{label}<input className="inp" type="number" min="0" step="0.01" value={entry[field]} onChange={(event) => edit({ [field]: event.target.value, allowLowReturn: false })} /></label>)}
            </div>
            <PriceOptions info={info} edit={edit} />
            {entry.card.priceEstimate?.evidence === "ai_estimate_unverified" && <p className="batch-help">AI price estimate — unverified, not confirmed sold data. {entry.card.priceEstimate.results?.length || 0} source references retained.</p>}
            {entry.priceConflict && <p className="batch-help">Excluded pricing for {entry.priceConflict.name}. The suggested card did not match.</p>}
            {entry.card.priceEstimate?.results?.length > 0 && <details><summary>Pricing source references</summary>{entry.card.priceEstimate.results.map((source, index) => <p className="batch-help" key={index}>{source.title || source.source || "Source"} — {source.price ?? "unknown price"} {source.currency || "currency not verified"} · {source.date || "date not verified"}</p>)}</details>}
            <label>Listing title ({preview.title.length}/80)<input className="inp" value={preview.title} maxLength={80} onChange={(event) => edit({ titleOverride: event.target.value })} /></label>
            <label>Listing description<textarea className="inp" rows={6} value={preview.description} maxLength={10000} onChange={(event) => edit({ descriptionOverride: event.target.value })} /></label>
            <div className="batch-toolbar"><button className="btn btn-ghost" onClick={() => edit({ titleOverride: null, descriptionOverride: null })}>Reset listing text from details</button><label className="batch-check"><input type="checkbox" checked={entry.disposition === "lot"} onChange={(event) => edit({ disposition: event.target.checked ? "lot" : "sell" })} />Hold for a lot instead</label></div>
            {status.belowFloor && <label className="batch-check batch-warning"><input type="checkbox" checked={entry.allowLowReturn} onChange={(event) => edit({ allowLowReturn: event.target.checked })} />Proceeds are below my minimum. Keep as an individual draft anyway.</label>}
            </>}
            <div className="batch-toolbar">{selling && <span className="batch-help">Draft only · eBay Canada · Fixed price · Quantity 1</span>}<button className="btn btn-ghost" onClick={() => { if (window.confirm("Remove this card from the batch? Existing inventory and saved listings will not be deleted.")) actions.remove(entry.id); }}>Remove from batch</button></div>
          </fieldset>
        </details>
      )}
    </article>
  );
}
