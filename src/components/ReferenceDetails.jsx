import { referenceDetail } from "../lib/ocrMatch";

export function ReferenceLine({ row }) {
  const { artist, designYear, variant, note } = referenceDetail(row) || {};
  const text = [
    artist && "Art by " + artist,
    designYear && "Design year " + designYear,
    variant && "Variant " + variant,
    note && "Note — " + note,
  ].filter(Boolean).join(" · ");
  return text ? <p className="text-xs">{text}</p> : null;
}

export default function ReferenceDetails({ details, truncated }) {
  if (!Array.isArray(details) || !details.length) return null;
  return <div className="mt-8" role="group" aria-label="Checklist reference">
    <p><b>Checklist reference only</b> · Inspect your card before entering a variant.</p>
    {details.map((row, index) => <ReferenceLine key={index} row={row} />)}
    {truncated && <p>More versions are listed in the original checklist.</p>}
  </div>;
}
