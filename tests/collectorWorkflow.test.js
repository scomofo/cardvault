import test from "node:test";
import assert from "node:assert/strict";
import { duplicateIds, editModel, editPatch, reviewedValue, bulkLocationPatch } from "../src/lib/collectionEditor.js";
import { filterCatalog, summarizeCatalog } from "../src/lib/catalogState.js";
import { pricingIdentity, netProceeds, knownCost, cardEstimate } from "../src/lib/valuation.js";
import { collectionSets } from "../src/lib/sets.js";
import { exportFingerprint, genEbayCSV } from "../src/lib/ebayCsv.js";
import { soldSnapshot } from "../src/server/services/pricing/sportscardspro.js";

const card = { id: "001", year: "2024", set: "Hockey", number: "007", name: "Example", parallel: "Blue",
  status: "inventory", type: "sports", condition: "excellent", conditionKnown: true,
  frontImgId: "front", backImgId: "back", costBasisKnown: false, costBasis: 0, priceEstimate: { mid: 50 } };

test("location edits preserve identity while version corrections clear a stale valuation", () => {
  const values = editModel(card);
  assert.equal(editModel({ ...card, conditionKnown: null }).condition, "", "legacy defaults need an inspection");
  const edit = editPatch(card, { ...values, binder: "A", storageLocation: "Box 11 Divider B" });
  assert.deepEqual(edit, { binder: "A", storageLocation: "Box 11 Divider B" });
  assert.equal(filterCatalog([{ ...card, ...edit }], { search: "divider 11 #007" }).length, 1);
  const changed = editPatch(card, { ...values, parallel: "Green", costBasis: "0", serialNumber: "01/25" },
    { backImgId: "replacement" });
  assert.equal(changed.priceEstimate, null);
  assert.equal(changed.costBasisKnown, true);
  assert.equal(changed.backImgId, "replacement");
  assert.equal(changed.serialNumber, "01/25");
  assert.equal(changed.id, undefined);
  assert.throws(() => editPatch(card, { ...values, grade: "10" }), /grading company/);
  assert.deepEqual(bulkLocationPatch({ binder: "", storageLocation: "Box 1", costBasis: "0" }),
    { storageLocation: "Box 1", costBasisKnown: true, costBasis: 0 });
});

test("valuation keeps unknown cost separate from a gift, skips simulated and active references", () => {
  assert.equal(knownCost(card), null);
  assert.equal(knownCost({ costBasis: 0, priceEstimate: { mid: 50, costBasisKnown: false } }), null);
  const totals = summarizeCatalog([card, { ...card, costBasisKnown: true },
    { ...card, saleStatus: "sold" }, { ...card, priceEstimate: { mid: 222, source: "ebay-browse-active" } },
    { ...card, priceEstimate: { mid: 123, source: "sportscardspro-simulated" } }]);
  assert.deepEqual(totals, { owned: 4, listed: 0, sold: 1, priced: 2, value: 100, gain: 50, comparable: 1 });
  assert.equal(cardEstimate({ priceEstimate: { mid: 10, currency: "USD" } }), null);
});

test("sold pricing requires exact CAD, year, print, grade and serial with linked evidence", () => {
  const graded = { ...card, serialNumber: "15/25", grade: "9", gradingCompany: "PSA" };
  const valid = { ...graded, status: "sold", compDate: "2020-01-03", compPriceCents: 5500, currency: "CAD", url: "https://example.com/sale" };
  const incorrect = [{ grade: "10" }, { gradingCompany: "SGC" }, { serialNumber: "16/25" }, { parallel: "Red" },
    { year: "2025" }, { number: "7" }, { currency: "USD" }, { status: "active" }, { compDate: null }];
  const comps = incorrect.map((row, index) => ({ ...valid, url: "https://example.com/" + index, ...row }));
  assert.equal(soldSnapshot(graded, { comps }), null);
  assert.equal(soldSnapshot(graded, { comps: [...comps, valid, valid] }).sampleSize, 1);
  assert.equal(pricingIdentity({ ...card, conditionKnown: false }), "");
  const form = { price: "9.35", evidence: "reviewed_sale", date: "2020-01-03", source: valid.url };
  assert.throws(() => reviewedValue(card, form), /confirm/);
  const result = reviewedValue(card, { ...form, confirmed: true });
  assert.equal(result.priceHistory[0].match, pricingIdentity(card));
  assert.equal(result.priceEstimate.mid, 9.35);
  assert.throws(() => reviewedValue({ ...card, ...result }, { ...form, confirmed: true }), /already/);
});

test("net proceeds include fee on tax, exclude pass-through tax, and count every entered expense", () => {
  const input = { price: 100, buyerShipping: 4, feePercent: 10, tax: 6, flatFee: .40,
    postage: 6, packaging: 1.5, grading: 8, other: 1, cost: 32 };
  assert.deepEqual(netProceeds(input), { fees: 11.4, net: 76.1, profit: 44.1 });
  assert.equal(netProceeds({ ...input, cost: "" }).profit, null);
  assert.equal(netProceeds({ ...input, postage: "" }), null);
});

test("checklist progress uses its own denominator and separates years, copies, variants and sold cards", () => {
  const rows = [card, { ...card, id: "002" }, { ...card, year: "2023", id: "003" },
    { ...card, parallel: "Red", status: "sold", id: "004" }];
  const refs = [{ ...card, variant: "Blue" }, { ...card, variant: "Red" }, { ...card, variant: "Red" }];
  const [current, previous] = collectionSets(rows, refs);
  assert.equal(current.percent, 50);
  assert.equal(current.missing.length, 1);
  assert.equal(current.missing[0].variant, "Red");
  assert.equal(current.duplicates.length, 1);
  assert.equal(previous.percent, null);
  assert.deepEqual([...duplicateIds(rows)], ["001", "002"]);
});

test("eBay CSV needs per-copy review and cannot silently default price, grade, quantity or re-list", () => {
  const review = { price: "12.50", approved: true, currency: "CAD", service: "CA_LetterMail",
    shipping: "3.00", fingerprint: exportFingerprint(card) };
  const csv = (row, copy = card, reserved) => genEbayCSV([copy], "Ottawa", "CAD", new Map([[copy.id, row]]), reserved);
  assert.match(csv(review), /12\.50/);
  assert.doesNotMatch(csv(review), /0\.99|Well Centered|Gem Mint|Mint 9/);
  for (const change of [{ price: "" }, { approved: false }, { currency: "USD" }, { shipping: "" }]) {
    assert.throws(() => csv({ ...review, ...change }), /eligibility/);
  }
  for (const change of [{ status: "sold" }, { listedOn: ["ebay"] }, { listingStatus: "group_draft" },
    { parallel: "Red" }, { frontImgId: null }, { grade: "9" }]) {
    assert.throws(() => csv(review, { ...card, ...change }), /eligibility/);
  }
  assert.throws(() => csv(review, card, new Set([card.id])), /eligibility/);
});
