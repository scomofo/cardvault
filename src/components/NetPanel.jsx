import { estimateDraftOutcome } from "../lib/sellingEstimate";
import { fmtShort } from "../lib/utils";

/**
 * Buyer shipping adds to the payout. Seller postage is unknown until shipment.
 * Includes cost basis profit/loss when available and a floor price warning.
 */
export default function NetPanel({ price, shipping = 0, feeRate = 0, costBasis = null, floorPrice = 0 }) {
  const p = parseFloat(price) || 0;
  if (p <= 0) return null;

  const ship = parseFloat(shipping) || 0;
  const outcome = estimateDraftOutcome({ price: p, buyerShipping: ship, feeRate, costBasis, costKnown: costBasis != null });
  if (!outcome) return null;
  const { proceedsBeforePostage: net, profitBeforePostage: profit, hasCostBasis: hasCost } = outcome;
  const feeAmt = Math.round((p + ship - net) * 100) / 100;
  const belowFloor = floorPrice > 0 && p < floorPrice;
  const lossMoney = hasCost && profit !== null && profit < 0;

  return (
    <div
      className="glass mt-8"
      style={{
        padding: "10px 14px",
        borderRadius: "var(--radius)",
        fontSize: 12,
        borderColor: belowFloor ? "var(--red-brd)" : undefined,
      }}
    >
      <div className="flex justify-between mb-4">
        <span className="text-dim">List price</span>
        <span className="fw-600">{fmtShort(p)}</span>
      </div>
      {feeAmt > 0 && (
        <div className="flex justify-between mb-4">
          <span className="text-dim">Platform fee ({Math.round(feeRate * 100)}%)</span>
          <span style={{ color: "var(--red)" }}>-{fmtShort(feeAmt)}</span>
        </div>
      )}
      {ship > 0 && (
        <div className="flex justify-between mb-4">
          <span className="text-dim">Buyer shipping</span>
          <span className="fw-600">+{fmtShort(ship)}</span>
        </div>
      )}
      <div
        className="flex justify-between"
        style={{ borderTop: "1px solid var(--brd)", paddingTop: 6 }}
      >
        <span className="fw-700">Est. payout before postage</span>
        <span className="fw-800" style={{ color: net >= 0 ? "var(--grn)" : "var(--red)" }}>
          {fmtShort(Math.max(net, 0))}
        </span>
      </div>
      {profit !== null && (
        <div className="flex justify-between mt-4">
          <span className="text-dim">Est. profit before postage</span>
          <span className="fw-700" style={{ color: lossMoney ? "var(--red)" : "var(--grn)" }}>
            {profit >= 0 ? "+" : ""}{fmtShort(profit)}
          </span>
        </div>
      )}
      {!hasCost && <p className="text-dim mt-4">Profit unavailable until you enter an acquisition cost.</p>}
      {belowFloor && (
        <div className="fw-700 mt-6" style={{ color: "var(--red)", fontSize: 11 }}>
          Below floor price ({fmtShort(floorPrice)}) — confirm before listing
        </div>
      )}
    </div>
  );
}
