import test from "node:test";
import assert from "node:assert/strict";
import { draftReadiness, newDraftEntry } from "../src/lib/batchDraft.js";
import { applyIdentification } from "../src/lib/cardIdentification.js";
import { parseDelimited } from "../src/lib/delimited.js";
import { buildManualSaleFulfillment } from "../src/lib/salesViewState.js";
import {
  buildStackPlan, comparableKey, confirmBaseRows, groupCsv, heldGroups, holdGroup, isSpecial,
  releaseGroup, researchKey, researchTerms, samePrintKey,
} from "../src/lib/stackPlan.js";

function row(id, fields = {}, edits = {}) {
  const card = { name: "Player " + id, year: "2024", set: "Premier", number: id,
    type: "sports", sport: "Hockey", condition: "near_mint", ...fields };
  return { ...newDraftEntry({ id, card }), frontImgId: id + "-front", backImgId: id + "-back",
    identityConfirmed: true, conditionConfirmed: true, price: "20", shippingCost: "2", selected: true, ...edits };
}
const plan = (entries, data = {}, sortRules) => buildStackPlan({ entries, sortRules }, { feeRate: .1, ...data });
const analyze = (entry, data) => plan([entry], data).rows[0];

test("low proceeds prefer player then team then sport, leaving individual and held cards separate", () => {
  const cheap = { price: "5" };
  const entries = [
    row("01", { name: "Player A", team: "East" }, cheap),
    row("02", { name: "Player A", team: "West" }, cheap),
    row("03", { team: "West" }, cheap), row("04", { team: "West" }, cheap),
    row("05", { team: "West", sport: "Baseball" }, cheap),
    row("06", {}, { ...cheap, disposition: "lot" }), row("07", {}, { ...cheap, allowLowReturn: true }),
    row("08"), row("09", {}, { stage: "saved" }),
  ];
  const before = structuredClone(entries);
  const result = plan(entries);
  assert.deepEqual(result.groups.map(({ kind, members }) => [kind, members]), [
    ["player", ["01", "02"]], ["team", ["03", "04"]], ["bulk", ["05"]],
  ]);
  assert.equal(result.byId.get("01").net, 2.5);
  assert.equal(result.byId.get("06").route, "held");
  assert.equal(result.byId.get("07").route, "single");
  assert.equal(result.byId.get("08").route, "single");
  assert.equal(result.byId.has("09"), false);
  assert.deepEqual(entries, before);
});

test("missing prices and expenses stay unknown even with a market estimate", () => {
  for (const price of ["", " ", "0", "-1", "unknown", null]) {
    const entry = row("01", { priceEstimate: { mid: 70 } }, { price });
    const result = analyze(entry);
    assert.equal(result.net, null);
    assert.equal(result.route, "unpriced");
    assert.equal(entry.price, price);
  }
  for (const field of ["shippingCost", "packagingCost", "buyerShipping", "minProceeds"]) {
    const result = analyze(row("01", {}, { [field]: "" }));
    assert.equal(result.net, null);
    assert.equal(result.route, "costs");
  }
  assert.equal(analyze(row("01", {}, { identityConfirmed: false })).route, "review");
  assert.equal(analyze(row("01"), { jobs: { "01": "reading" } }).route, "review");
});

test("valuable and special cards require review before any low-return grouping", () => {
  const entries = [
    row("01", { marketPrice: 50 }, { price: "5" }),
    row("02", { parallel: "Blue /25" }, { price: "5" }),
    row("03", { rarity: "Rookie" }, { price: "5" }),
  ];
  const { rows, groups } = plan(entries);
  assert.deepEqual(groups, []);
  assert.ok(rows.every((info) => info.route === "review"));
  assert.ok(rows[0].high && rows[0].reasons.includes("Check value"));
  assert.ok(rows.slice(1).every((info) => info.special && info.reasons.includes("Check edition")));
  for (const card of [{ grade: "10" }, { serialNumber: "3/10" }, { set: "Prizm" }, { name: "Player RC" }]) assert.equal(isSpecial(card), true);
  assert.equal(isSpecial({ parallel: "Base" }), false);
});

test("copy warnings include different editions and live inventory but exclude self, sold and blank photos", () => {
  const entry = row("001");
  const catalog = [
    { ...entry.card, id: entry.itemId },
    { ...entry.card, id: "prior", status: "sold" },
    { ...entry.card, id: "other", saleStatus: "sold" },
    { ...entry.card, id: "live", parallel: "Red", status: "listed", storageLocation: "A-012" },
  ];
  const result = analyze(entry, { catalog });
  assert.equal(result.copyCount, 1);
  assert.equal(result.copies[0].location, "A-012");
  assert.match(result.reasons.join(), /copies/i);
  for (const [hash, expected] of [["01ab23cd45ef6789", 1], ["ffffffffffffffff", 0], ["bad", 0]]) {
    const hit = analyze(row("10", { frontImgPhash: hash }), { catalog: [{ id: "photo", front_img_phash: hash }] });
    assert.equal(hit.copyCount, expected);
    if (expected) assert.ok(hit.reasons.includes("Similar photo"));
  }
});

test("matching reviewed copies support quantity suggestions only for the same edition, condition and terms", () => {
  const first = row("001"), second = row("002", { ...first.card });
  const entries = [first, second];
  const pending = plan(entries);
  assert.deepEqual(pending.groups, []);
  const reviewed = pending.rows.map((info) => ({ ...info.entry, reviewStamp: info.proof }));
  assert.deepEqual(plan(reviewed).groups.map(({ kind, members }) => [kind, members]), [["quantity", ["001", "002"]]]);
  for (const change of [{ condition: "good" }, { parallel: "Gold" }, { serialNumber: "5/10" }, { rarity: "Promo" }, { grade: "9" }, { type: "other" }]) {
    const different = { ...second, card: { ...second.card, ...change } };
    assert.equal(samePrintKey(first.card), samePrintKey(different.card));
    assert.notEqual(researchKey(first), researchKey(different));
    const both = plan([first, different]).rows.map((info) => ({ ...info.entry, reviewStamp: info.proof }));
    assert.deepEqual(plan(both).groups, []);
  }
  assert.deepEqual(plan([reviewed[0], { ...reviewed[1], price: "30" }]).groups, []);
  assert.equal(researchKey({ ...first, conditionConfirmed: false }), "");
  assert.equal(researchKey({ ...first, identityConfirmed: false }), "");
  assert.equal(comparableKey({ ...first.card, number: "unknown" }), "");
  assert.match(researchTerms(first.card), /#001.*Near Mint/);
});

test("history reads the actual Mark Sold price and date, for the latest exact condition and edition only", () => {
  const entry = row("001", { name: "Alex Smith", parallel: "Blue" }, { price: "" });
  const sold = { ...entry.card, name: " ALEX  SMITH ", number: "#001", id: "sold", status: "sold" };
  const { sale, order } = buildManualSaleFulfillment({
    idFactory: () => "record", listing: { id: "listed", cardId: sold.id, cardName: sold.name, platform: "ebay" },
    card: sold, feeRate: .1, salePrice: "27", soldAt: "2026-09-10",
  });
  const data = { catalog: [sold], orders: [order], sales: [sale, { ...sale, id: "old", salePrice: 11, date: "2026-03-02" }] };
  const info = analyze(entry, data);
  assert.equal(info.ownSale.amount, 27);
  assert.equal(info.ownSale.date, "2026-09-10");
  assert.equal(info.route, "unpriced");
  assert.equal(info.eligible, false);
  assert.equal(entry.price, "");
  for (const paymentStatus of ["refunded", "cancelled", "pending", "needs_review"]) {
    assert.ok(!analyze(entry, { ...data, orders: [{ ...order, paymentStatus }] }).ownSale);
  }
  assert.ok(!analyze(entry, { ...data, orders: [] }).ownSale);
  for (const fields of [{ condition: "good" }, { parallel: "Base" }, { number: "1" }, { year: "2025" }]) {
    assert.ok(!analyze(entry, { ...data, catalog: [{ ...sold, ...fields }] }).ownSale);
  }
  for (const changes of [{ salePrice: 0 }, { salePrice: null }, { quantity: 2 }, { currency: "USD" }, { status: "refunded" }]) {
    assert.ok(!analyze(entry, { ...data, sales: [{ ...sale, ...changes }] }).ownSale);
  }
});

test("research is bounded, prioritized and deduplicated by exact reviewed card", () => {
  const special = row("001", { parallel: "Blue" }, { price: "" });
  const duplicate = row("002", special.card, { price: "" });
  const manual = row("003", {}, { researchFlag: true });
  const excluded = [
    row("004", {}, { researchFlag: true, selected: false }), row("005", {}, { researchFlag: true, disposition: "lot" }),
    row("006", {}, { researchFlag: true, conditionConfirmed: false }), row("007", {}, { researchFlag: true, error: "Failed" }),
  ];
  const entries = [special, duplicate, manual, ...excluded];
  const limited = plan(entries, {}, { searches: "1" });
  assert.equal(limited.totalSearches, 2);
  assert.deepEqual(limited.searches.map((item) => item.ids), [["003"]]);
  assert.deepEqual(plan(entries).searches.map((item) => item.ids), [["003"], ["001", "002"]]);
  const many = Array.from({ length: 12 }, (_, i) => row(String(i), {}, { researchFlag: true }));
  assert.equal(plan(many, {}, { searches: "1000" }).searches.length, 10);
  const research = { key: researchKey(special), summary: "Completed sale CAD 90 [1]", sources: [{ title: "Example result" }] };
  const reused = plan([{ ...special, research }, duplicate]);
  assert.deepEqual(reused.rows[1].research, research);
  assert.equal(reused.rows[1].entry.price, "");
  assert.equal(reused.rows[1].net, null);
  assert.equal(reused.searches.length, 0);
  const failure = { key: research.key, error: "Search stopped" };
  const failed = plan([{ ...special, research: failure }, duplicate]);
  assert.ok(failed.rows[0].reasons.includes("Price check failed"));
  assert.ok(!failed.rows[1].research);
  assert.deepEqual(failed.searches[0].ids, ["002"]);
  const changed = { ...special, research, card: { ...special.card, condition: "good" } };
  assert.ok(!analyze(changed).research);
  assert.ok(analyze(changed).eligible);
});

test("holds keep every physical row intact and can be released independently", () => {
  const entries = [row("01"), row("02"), row("03", {}, { stage: "saved" }), row("04", {}, { disposition: "lot" })];
  const group = { kind: "team", title: "Team", members: entries.map((item) => item.id) };
  const held = holdGroup({ entries }, group, "lot-1");
  assert.deepEqual(heldGroups(held.entries), [{ ...group, id: "lot-1", members: ["01", "02"] }]);
  assert.equal(held.entries.length, 4);
  assert.deepEqual(held.entries.map((item) => item.frontImgId), entries.map((item) => item.frontImgId));
  assert.equal(draftReadiness(held.entries[0], .1).ready, false);
  assert.deepEqual(releaseGroup(held, "other"), held);
  const released = releaseGroup(held, "lot-1");
  assert.deepEqual(heldGroups(released.entries), []);
  assert.equal(draftReadiness(released.entries[0], .1).ready, true);
  assert.equal(released.entries[2], entries[2]);
  assert.equal(released.entries[3], entries[3]);
  assert.equal(entries[0].disposition, "sell");
});

test("group exports quote delimiters, preserve codes and neutralize formula prefixes", () => {
  const entry = row("01", { name: '  =SUM(1,2) "special"', number: "YG-007", set: "Set\nTwo", parallel: "@variant" },
    { storageLocation: "\t+001", conditionConfirmed: false });
  const csv = groupCsv({ title: "-Team", members: ["01"] }, [entry, row("02")]);
  const records = parseDelimited(csv, ",");
  assert.equal(records.length, 2);
  assert.deepEqual(records[1], ["'-Team", "'\t+001", '\'  =SUM(1,2) "special"', "Set\nTwo", "2024", "YG-007", "'@variant", "Inspect", "20", "01"]);
});

test("review proof expires when photos, value, identity or other physical copies change", () => {
  const entry = row("001", { parallel: "Blue" });
  const catalog = [{ ...entry.card, id: "other" }];
  const reviewed = { ...entry, reviewStamp: analyze(entry, { catalog }).proof };
  assert.ok(analyze(reviewed, { catalog }).reviewed);
  for (const edit of [
    { frontImgId: "retake" }, { backImgId: "retake" }, { price: "60" }, { identityConfirmed: false },
    { card: { ...entry.card, condition: "good" } }, { card: { ...entry.card, parallel: "Silver" } },
  ]) assert.equal(analyze({ ...reviewed, ...edit }, { catalog }).reviewed, false);
  assert.equal(analyze(reviewed, { catalog: [{ ...catalog[0], id: "replacement" }] }).reviewed, false);
});

test("base confirmation is limited to high confidence two-sided matches or verified locked local matches", () => {
  const original = row("001", {}, { identityConfirmed: false, conditionConfirmed: false });
  const ai = applyIdentification(original, { ...original.card, confidence: "high", variantStatus: "base", evidence: "Base on front and #001 on back." });
  const local = { ...ai, identification: { ...ai.identification, provider: "local", locked: true, status: "review",
    variantStatus: "unclear", uncertainties: ["Check the finish and exact variant on this copy."] } };
  assert.ok(analyze(ai).allowQuick);
  assert.ok(analyze(local).allowQuick);
  for (const changes of [{ locked: false }, { confidence: "medium" }, { conflicts: ["number"] }, { uncertainties: ["a", "b"] }]) {
    assert.ok(!analyze({ ...local, identification: { ...local.identification, ...changes } }).allowQuick);
  }
  for (const changes of [
    { price: "100" }, { disposition: "lot" }, { source: "inventory" }, { backImgId: null },
    { backImgId: ai.frontImgId }, { card: { ...ai.card, number: "002" } }, { card: { ...ai.card, parallel: "Gold" } },
  ]) assert.ok(!analyze({ ...ai, ...changes }).allowQuick);
  assert.ok(!analyze(ai, { jobs: { "001": "reading" } }).allowQuick);
  assert.ok(!analyze(ai, { catalog: [{ ...ai.card, id: "other" }] }).allowQuick);
  const other = row("002", {}, { identityConfirmed: false });
  const updated = confirmBaseRows({ entries: [ai, other] }, [ai.id, other.id]);
  assert.equal(updated.entries[0].identityConfirmed, true);
  assert.equal(updated.entries[0].conditionConfirmed, false);
  assert.equal(updated.entries[1], other);
  const pending = plan([ai], { jobs: { "001": "reading" } });
  assert.equal(confirmBaseRows({ entries: [ai] }, [ai.id], pending).entries[0], ai);
  for (const fields of [{ stage: "saved" }, { price: "100" }, { disposition: "lot" }]) {
    const excluded = { ...ai, ...fields };
    assert.equal(confirmBaseRows({ entries: [excluded] }, [ai.id]).entries[0], excluded);
  }
  assert.equal(ai.identityConfirmed, false);
});

test("checklist options that need a finish check cannot enter quick base confirmation", () => {
  const base = row("01", {}, { identityConfirmed: false });
  const identification = { provider: "local", locked: true, confidence: "high", suggestion: base.card,
    variantStatus: "unclear", uncertainties: ["Verify finish"] };
  assert.equal(analyze({ ...base, identification }).allowQuick, true);
  for (const options of [
    { referenceDetails: [{ variant: "Foil" }] },
    { referenceDetails: [{ note: "Chase" }] },
    { referenceDetails: [{ artist: "A" }, { artist: "B" }] },
    { referenceDetailsTruncated: true },
  ]) assert.equal(analyze({ ...base, identification: { ...identification, ...options } }).allowQuick, false);
});
