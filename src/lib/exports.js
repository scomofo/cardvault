import { escapeHtml } from "./utils.js";
import { cardEstimate, knownCost, catalogStatus, valueSource } from "./valuation.js";
import { conditionLabel, normalizeDraftCondition } from "./batchDraft.js";
import { csvCell } from "./ebayCsv.js";
export { genEbayCSV } from "./ebayCsv.js";

function condition(card) {
  if (card.grade) return [card.gradingCompany, card.grade, card.certNumber].filter(Boolean).join(" ");
  return card.conditionKnown === 0 || card.conditionKnown === false ? "Not inspected" : conditionLabel(normalizeDraftCondition(card.condition));
}

export function genInsurancePDF(cards, owner = "") {
  const active = cards.filter((c) => catalogStatus(c) !== "sold");
  const priced = active.filter((card) => cardEstimate(card) !== null);
  const total = priced.reduce((s, c) => s + cardEstimate(c), 0);
  const date = new Date().toLocaleDateString("en-CA");

  const rows = active
    .map(
      (c, i) =>
        `<tr><td>${i + 1}</td><td><b>${escapeHtml(c.name)}</b><br><small>${[c.set, c.year, c.number && "#" + c.number, c.parallel, c.serialNumber]
          .filter(Boolean)
          .map(escapeHtml)
          .join(" \u00b7 ")}</small></td><td>${escapeHtml(condition(c))}</td><td style="text-align:right">${cardEstimate(c) == null ? "—" : "$" + cardEstimate(c).toFixed(2)}<br><small>${escapeHtml([valueSource(c), c.priceEstimate?.date, c.priceEstimate?.url].filter(Boolean).join(" · "))}</small></td></tr>`
    )
    .join("");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>CardVault Insurance Valuation</title>
<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:system-ui;padding:32px;color:#1a1a1a;max-width:800px;margin:auto}
h1{font-size:20px}h2{font-size:13px;color:#666;margin-bottom:16px;font-weight:400}
.hdr{border-bottom:2px solid #d4a017;padding-bottom:10px;margin-bottom:16px}
.meta{display:flex;justify-content:space-between;font-size:11px;color:#666;margin-bottom:12px}
table{width:100%;border-collapse:collapse;font-size:11px}
th{background:#f5f5f5;text-align:left;padding:6px;border-bottom:2px solid #ddd;font-size:10px;text-transform:uppercase}
td{padding:6px;border-bottom:1px solid #eee}td small{color:#888}
.total{text-align:right;font-size:15px;font-weight:bold;margin-top:14px;padding:10px;background:#f9f6ee;border:1px solid #d4a017;border-radius:6px}
.foot{margin-top:20px;font-size:9px;color:#888;border-top:1px solid #eee;padding-top:10px}
@media print{body{padding:16px}}</style></head>
<body><div class="hdr"><h1>Collection Insurance Valuation</h1><h2>CardVault Report</h2></div>
<div class="meta"><span><b>Owner:</b> ${escapeHtml(owner) || "[Name]"}</span><span><b>Date:</b> ${date}</span><span><b>Items:</b> ${active.length}</span><span><b>Currency:</b> CAD</span></div>
<table><thead><tr><th>#</th><th>Card</th><th>Condition</th><th style="text-align:right">Value (CAD)</th></tr></thead><tbody>${rows}</tbody></table>
<div class="total">Total: $${total.toFixed(2)} CAD</div>
<div class="foot"><p>Based on stored estimates for ${priced.length} of ${active.length} owned cards. Unpriced items are excluded. Dates refer to the evidence where recorded. Amounts in CAD.</p>
<p style="margin-top:6px;font-size:8px;color:#aaa">For insurance documentation. Not a professional appraisal.</p></div></body></html>`;
}

export function genCSV(catalog) {
  const header = "Name,Set,Year,Card #,Condition,Value,Cost,Status,Binder,Storage location,Parallel,Serial number,Grading company,Grade,Cert number,Source,Date,Link,Acquisition date,Acquisition source,Type,Player name,Manufacturer,Sport,Rarity";
  const rows = catalog.map((c) => [c.name, c.set, c.year, c.number, condition(c), cardEstimate(c),
    knownCost(c), catalogStatus(c), c.binder, c.storageLocation, c.parallel, c.serialNumber,
    c.gradingCompany, c.grade, c.certNumber, valueSource(c), c.priceEstimate?.date, c.priceEstimate?.url,
    c.acquisitionDate, c.acquisitionSource, c.type, c.playerName, c.manufacturer, c.sport, c.rarity].map(csvCell).join(","));
  return [header, ...rows].join("\r\n");
}

export function genSalesCSV(sales) {
  const header = "Date,Card,Platform,Sale CAD,Cost CAD,Net CAD";
  const rows = sales.map((s) => [
    csvCell(new Date(s.date).toLocaleDateString("en-CA")), csvCell(s.cardName), csvCell(s.platform),
    ...[s.salePrice, s.costBasis, s.netProfit].map((value) => value == null || value === "" || !Number.isFinite(Number(value))
      ? "" : Number(value).toFixed(2)),
  ].join(","));
  return header + "\n" + rows.join("\n");
}
