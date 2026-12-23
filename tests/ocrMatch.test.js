import test from "node:test";
import assert from "node:assert/strict";
import { hasMatchCandidates, matchPrintedCard, referenceDetail } from "../src/lib/ocrMatch.js";
import { createIdentifier } from "../src/lib/identifyOnce.js";
import { applyIdentification } from "../src/lib/cardIdentification.js";
import { newDraftEntry } from "../src/lib/batchDraft.js";

const card = {
  id: "original", name: "Wayne Gretzky", set: "O-Pee-Chee Platinum", year: 2018, number: "050", type: "sports",
  rarity: "Rare", parallel: "Red Prism", condition: "mint", notes: "Personal note", marketPrice: 100, priceEstimate: { mid: 100 },
};
const printed = "WAYNE GRETZKY\n2018 O-Pee-Chee Platinum";
const hit = printed + "\nCard No. 050";

test("local matches require the four printed identity clues and always leave finish and variant for review", () => {
  const result = matchPrintedCard(hit, [card]);
  assert.equal(result.local, true);
  assert.equal(result.confidence, "medium");
  assert.equal(result.variantStatus, "unclear");
  assert.match(result.uncertainties.join(" "), /finish.*variant/);
  assert.equal(result.name, card.name);
  assert.equal(result.set, card.set);
  assert.equal(result.number, "050");
  assert.equal(result.year, "2018");
  assert.equal(result.rarity, "");
  assert.equal(result.parallel, "");
  for (const key of ["condition", "notes", "marketPrice", "priceEstimate", "id"]) assert.equal(result[key], undefined);
  const entry = applyIdentification(newDraftEntry({ id: "new", card: { frontImgId: "f", backImgId: "b" } }), result);
  assert.equal(entry.card.name, card.name);
  assert.equal(entry.card.parallel, "");
  assert.equal(entry.identification.status, "review");
  assert.equal(entry.identityConfirmed, false);
});

test("labelled codes, distinctive collector tokens, season years and database aliases retain exact spelling", () => {
  const reference = { name: card.name, cardSet: card.set, year: "2018-19", cardNumber: "#YG-007" };
  assert.ok(hasMatchCandidates([reference]));
  assert.equal(matchPrintedCard("2018–19 O Pee Chee Platinum\nWayne Gretzky\nyg-007", [reference]).number, "YG-007");
  assert.equal(matchPrintedCard("2018–19 O Pee Chee Platinum\nWayne Gretzky\nyg-007 YG-008", [reference]), null);
  const stored = { name: card.name, card_set: card.set, year: "2018", card_number: "007/100" };
  assert.equal(matchPrintedCard(printed + " #007/100", [stored]).number, "007/100");
  for (const label of ["# 050", "No.050", "Card number: 050", "Card #050", "CARD: 050"]) {
    assert.equal(matchPrintedCard(printed + " " + label, [card]).number, "050", label);
  }
  assert.equal(matchPrintedCard(printed + " #0", [{ ...card, number: 0 }]).number, "0");
});

test("missing or partial clues, stat lines, dates, jersey and serial numbers are not card codes", () => {
  for (const actual of [
    "", null, printed, printed + " 050", printed + " Goals 050 Assists 110", printed + " Jersey #050",
    printed + " Uniform No. 050", printed + " Serial #050", printed + " Rank #050", printed + " #050/100",
    printed + " #050A", printed + " #1050", printed + " #50", printed + " #050.1", printed + " #050 #051",
    printed + " #050\n2019 24 goals\n2020 18 goals",
    "Wayne Gretzky O-Pee-Chee Platinum #050",
    "Wayne Gretzky O-Pee-Chee Platinum 12/03/2018 #050",
    "Wayne Gretzky O-Pee-Chee Platinum 2018-19 #050",
    "Wayne Gretzky 2018 O-Pee-Chee #050",
    "Gretzky 2018 O-Pee-Chee Platinum #050",
    "Wayne Gretzkyson 2018 O-Pee-Chee Platinum #050",
  ]) assert.equal(matchPrintedCard(actual, [card]), null, actual);
});

test("multiple copies can agree on one identity but competing identities force a miss", () => {
  const duplicate = { ...card, id: "second", parallel: "Gold", condition: "poor" };
  assert.deepEqual(matchPrintedCard(hit, [card, duplicate]), matchPrintedCard(hit, [card]));
  const other = { ...card, name: "Another Player" };
  assert.equal(matchPrintedCard(hit + "\nAnother Player", [card, other]), null);
  assert.equal(matchPrintedCard(hit, [card, { ...card, set: "O-Pee-Chee" }]), null);
});

test("a season following Team Card stays part of the printed identity, not a second number", () => {
  const team = { ...card, name: "Team Card", set: "Topps Project70", year: "2021" };
  const back = "TEAM CARD\n2021 Topps Project70\nNo. 050";
  assert.equal(matchPrintedCard(back, [team])?.name, team.name);
  assert.equal(matchPrintedCard(back.replace("2021", "2020"), [team]), null);
  assert.equal(matchPrintedCard(back + "\nCard #051", [team]), null);
});

test("local OCR offers distinct matching checklist details for review without inferring a variant", () => {
  const owned = { ...card, artist: "Private notes", variant: "Inventory finish" };
  const ref = { ...card, type: "other", checklist: "first.csv", artist: "  Artist A  ", designYear: "1956", variant: "Foil" };
  const plain = { ...ref, artist: " ", designYear: null, variant: "" };
  assert.equal("referenceDetails" in matchPrintedCard(hit, [owned, plain]), false);
  const result = matchPrintedCard(hit, [
    owned, ref, { ...ref, checklist: "second.csv", artist: "Artist A" },
    { ...plain, artist: "Artist B", note: "Check back" }, { ...ref, number: "051", variant: "Wrong number" },
    { ...ref, name: "Other Player", variant: "Wrong name" }, { ...ref, year: "2019", variant: "Wrong year" },
  ]);
  assert.deepEqual(result.referenceDetails, [
    { artist: "Artist A", designYear: "1956", variant: "Foil" }, { artist: "Artist B", note: "Check back" },
  ]);
  assert.equal(result.type, "sports");
  assert.equal(result.variantStatus, "unclear");
  assert.equal(result.parallel, "");
  assert.equal(result.variant, undefined);
});

test("checklist hints retain combined artwork years and reject malformed details", () => {
  for (const designYear of ["1984/87", "1986/87", "1988/1990"]) {
    assert.equal(referenceDetail({ designYear }).designYear, designYear);
  }
  assert.deepEqual(referenceDetail({ artist: "  Artist\t A ", designYear: 1956, variant: false, note: "Check\n   stamp", price: 123 }),
    { artist: "Artist A", designYear: "1956", note: "Check stamp" });
  for (const row of [
    { artist: "A".repeat(121), designYear: "2021-22", variant: "V".repeat(81), note: "N".repeat(241) },
    { artist: "=1+1", designYear: 1700, variant: "-formula", note: "  @formula" },
    { artist: "https://example.org", designYear: "unknown", variant: "data:image/png", note: "Value sk-0123456789abcdef" },
    { artist: "Artist\u0000A", designYear: {}, variant: " ", note: ["note"] },
  ]) assert.equal(referenceDetail(row), null);
});

test("only unique checklist hints count toward the display limit and later conflicts still stop matching", () => {
  const refs = Array.from({ length: 9 }, (_, i) => ({ ...card, checklist: "first.csv", variant: "Variant " + i }));
  const atLimit = matchPrintedCard(hit, [...refs.slice(0, 8), refs[0]]);
  assert.equal(atLimit.referenceDetails.length, 8);
  assert.equal(atLimit.referenceDetailsTruncated, undefined);
  const overLimit = matchPrintedCard(hit, refs);
  assert.deepEqual(overLimit.referenceDetails, atLimit.referenceDetails);
  assert.equal(overLimit.referenceDetailsTruncated, true);
  assert.equal(matchPrintedCard(hit, [...refs, { ...refs[0], type: "pokemon" }]), null);
});

test("no OCR is needed without complete valid references", () => {
  for (const catalog of [
    null, [], [null, {}], [{ ...card, set: "" }], [{ ...card, number: "" }], [{ ...card, name: "Unknown" }],
    [{ ...card, year: null }], [{ ...card, year: "201" }], [{ ...card, number: "2018" }], [{ ...card, number: "12/03/2018" }],
  ]) {
    assert.equal(hasMatchCandidates(catalog), false);
    assert.equal(matchPrintedCard(hit, catalog), null);
  }
  assert.ok(hasMatchCandidates([{}, card]));
});

test("a local hit skips paid identification and its cache, a miss allows a fresh provider request", async () => {
  const cache = new Map();
  const identify = createIdentifier({
    read: async (key) => cache.get(key), save: async (key, value) => { cache.set(key, value); },
  });
  let requests = 0;
  const check = (catalog) => identify("front", "back", {
    provider: "openai", checkLocal: async () => matchPrintedCard(hit, catalog),
  }, async () => { requests++; return { name: "Fresh provider response" }; });
  assert.equal((await check([card])).local, true);
  assert.equal(requests, 0);
  assert.equal(cache.size, 0);
  assert.equal((await check([])).name, "Fresh provider response");
  assert.equal(requests, 1);
});
