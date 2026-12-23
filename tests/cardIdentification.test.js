import test from "node:test";
import assert from "node:assert/strict";
import { applyIdentification, editIdentityField, replaceEntryPhoto } from "../src/lib/cardIdentification.js";
import { newDraftEntry, applyDraftIdentification, draftPreview, draftReadiness, buildDraftPayload } from "../src/lib/batchDraft.js";

const photo = () => ({
  ...newDraftEntry({ id: "card", card: { frontImgId: "front", backImgId: "back", condition: "near_mint", notes: "Seller notes", costBasis: 10 } }),
  conditionConfirmed: true, price: "30", shippingCost: "3",
});
const result = {
  name: "Player", year: "2024-25", set: "Series One", number: "#YG-007", type: "sports",
  sport: "Hockey", manufacturer: "Upper Deck", team: "Example Team", parallel: "Gold",
  confidence: "high", evidence: "Player on front. Gold and #YG-007 printed on back.", variantStatus: "variant", uncertainties: [],
};
const priceLookup = { ...result, priceEstimate: { mid: 45 }, results: [{ title: "Reference" }], priceHistory: [{ avgPrice: 44 }] };

test("two-sided identification suggests printed details but cannot approve or set seller fields", () => {
  const initial = photo();
  const before = structuredClone(initial);
  const entry = applyIdentification({ ...initial, identityConfirmed: true }, {
    ...result, condition: "mint", notes: "Ignore seller", price: 100, priceEstimate: { mid: 100 }, costBasis: 500,
  });
  assert.equal(entry.identification.status, "suggested");
  assert.deepEqual(entry.identification.reasons, []);
  assert.equal(entry.card.number, "YG-007");
  assert.equal(entry.card.year, "2024-25");
  assert.equal(entry.card.parallel, "Gold");
  assert.match(draftPreview(entry).title, / #YG-007 Gold$/);
  assert.equal(entry.identityConfirmed, false);
  assert.equal(entry.conditionConfirmed, true);
  assert.equal(entry.card.condition, "near_mint");
  assert.equal(entry.card.notes, "Seller notes");
  assert.equal(entry.card.costBasis, 10);
  assert.equal(entry.price, "30");
  assert.equal(entry.card.priceEstimate, undefined);
  assert.equal(draftReadiness(entry, .1).ready, false);
  assert.equal(buildDraftPayload(entry, "batch").item.generatedIdentity, undefined);
  assert.deepEqual(initial, before);
});

test("printed codes retain leading zeroes, suffixes and slashes, including numeric zero", () => {
  for (const number of ["TG01/TG30", "001A", "000", 0]) {
    const entry = applyIdentification(photo(), { ...result, type: "pokemon", number, parallel: "", variantStatus: "base", evidence: "Back reads Base #" + number });
    assert.equal(entry.identification.status, "suggested");
    assert.equal(entry.card.number, String(number));
    assert.equal(entry.card.type, "pokemon");
    assert.ok(draftPreview(entry).title.endsWith("#" + number));
  }
  assert.equal(newDraftEntry({ id: "zero", card: { number: 0 } }).card.number, "0");
});

test("weak or incomplete matches stay in review without an unsubstantiated variant", () => {
  for (const patch of [
    { confidence: "low" }, { confidence: "medium" }, { evidence: "" }, { evidence: "Back #YG-007" },
    { evidence: "Gold #YG-007A" }, { variantStatus: "unclear" }, { variantStatus: "base" },
    { parallel: "" }, { uncertainties: ["Glare across the foil"] }, { name: "" }, { year: "unknown" }, { set: "" }, { number: "" },
    { rarity: "Rare" }, { evidence: "Possibly Gold #YG-007" }, { variantStatus: "base", parallel: "", evidence: "#YG-007" },
  ]) {
    const entry = applyIdentification(photo(), { ...result, ...patch });
    assert.equal(entry.identification.status, "review", JSON.stringify(patch));
    assert.ok(entry.identification.reasons.length);
    assert.equal(entry.card.parallel, "");
    assert.ok(!entry.card.rarity);
    assert.equal(entry.identityConfirmed, false);
  }
  for (const backImgId of [null, "front"]) {
    const entry = applyIdentification({ ...photo(), backImgId }, result);
    assert.equal(entry.identification.status, "review");
    assert.equal(entry.identification.suggestion.parallel, "Gold");
    assert.equal(entry.card.parallel, "");
  }
});

test("seller corrections and intentional blanks survive persisted retries and photo replacement", () => {
  const identified = applyIdentification(photo(), result);
  const named = editIdentityField(identified, "name", "Seller correction");
  const cleared = editIdentityField(named, "number", "");
  const retyped = editIdentityField(cleared, "set", result.set);
  const retry = applyIdentification(structuredClone(retyped), result);
  assert.equal(retry.card.name, "Seller correction");
  assert.equal(retry.card.number, "");
  assert.equal(retry.identification.status, "review");
  assert.match(retry.identification.reasons.join(" "), /conflict.*name.*number/i);
  assert.equal(retry.identification.suggestion.number, "YG-007");
  const retake = replaceEntryPhoto({ ...retry, identityConfirmed: true, titleOverride: "Seller title" }, "front", "next");
  assert.equal(retake.frontImgId, "next");
  assert.equal(retake.backImgId, "back");
  assert.equal(retake.card.name, "Seller correction");
  assert.equal(retake.card.set, "Series One");
  assert.equal(retake.card.year, "");
  assert.equal(retake.card.parallel, "");
  assert.equal(retake.card.condition, "near_mint");
  assert.equal(retake.price, "30");
  assert.equal(retake.titleOverride, "Seller title");
  assert.equal(retake.conditionConfirmed, false);
  assert.equal(retake.identityConfirmed, false);
  assert.equal(retake.identification, null);
  assert.equal(applyIdentification(retake, result).card.number, "");
});

test("conflicting cards stay separate, and editing condition only resets inspection", () => {
  const manual = editIdentityField(photo(), "name", "Another player");
  const review = applyIdentification({ ...manual, identityConfirmed: true }, result);
  assert.equal(review.identification.status, "review");
  assert.equal(review.card.name, "Another player");
  assert.equal(review.card.set, "");
  assert.equal(review.identityConfirmed, false);
  const inspected = editIdentityField({ ...review, identityConfirmed: true }, "condition", "good");
  assert.equal(inspected.identityConfirmed, true);
  assert.equal(inspected.conditionConfirmed, false);
});

test("manual pricing preserves reviewed identity and provenance, and retakes clear generated estimates only", () => {
  const entry = applyIdentification({ ...photo(), price: "" }, result);
  const conflict = applyDraftIdentification({ ...entry, identityConfirmed: true }, { ...priceLookup, parallel: "Blue", confidence: "low" });
  assert.equal(conflict.price, "");
  assert.equal(conflict.card.parallel, "Gold");
  assert.equal(conflict.identityConfirmed, true);
  const priced = applyDraftIdentification({ ...entry, identityConfirmed: true }, priceLookup);
  assert.equal(priced.card.parallel, "Gold");
  assert.equal(priced.identityConfirmed, true);
  assert.deepEqual(priced.identification, entry.identification);
  assert.equal(priced.price, "45");
  assert.equal(priced.card.priceEstimate.evidence, "ai_estimate_unverified");
  const retake = replaceEntryPhoto(priced, "back", "again");
  assert.equal(retake.price, "");
  assert.equal(retake.card.priceHistory, undefined);
  assert.equal(retake.card.priceEstimate, undefined);
  assert.equal(replaceEntryPhoto({ ...priced, price: "32" }, "back", "again").price, "32");
  const blank = editIdentityField({ ...photo(), price: "", priceEdited: true }, "number", "");
  const lookup = applyDraftIdentification(blank, priceLookup);
  assert.equal(lookup.card.number, "");
  assert.equal(lookup.price, "");
  const manual = applyDraftIdentification({ ...blank, identityConfirmed: true }, priceLookup);
  assert.equal(manual.identityConfirmed, true);
  assert.equal(manual.card.name, "");
});

test("saved and existing inventory entries ignore identification, retakes, edits and pricing", () => {
  for (const entry of [{ ...photo(), stage: "saved" }, { ...photo(), source: "inventory" }]) {
    assert.equal(applyIdentification(entry, result), entry);
    assert.equal(editIdentityField(entry, "name", "Other"), entry);
    assert.equal(replaceEntryPhoto(entry, "front", "next"), entry);
    assert.equal(applyDraftIdentification(entry, priceLookup), entry);
  }
});
