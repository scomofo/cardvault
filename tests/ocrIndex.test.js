import test from "node:test";
import assert from "node:assert/strict";
import { codeKey, matchPrintedCard, printedCodes } from "../src/lib/ocrMatch.js";

const card = { name: "Example Rookie", set: "Premier", year: "2024", number: "YG-123", type: "sports" };
const back = "2024 Premier\nExample Rookie\nCard No. YG-123";

test("printed and stored collector codes share the same index keys", () => {
  for (const [stored, printed, key] of [
    [" # 007 ", "No. 007", "007"],
    ["#YG-123", "YG–123", "yg-123"],
    ["YG‑123", "#yg-123 #YG-123", "yg-123"],
    ["009/110", "Card number: 009/110", "009/110"],
    [0, "Card #0", "0"],
    ["123B", "#123b", "123b"],
  ]) {
    assert.equal(codeKey(stored), key);
    assert.deepEqual(printedCodes(printed), [key]);
  }
  assert.notEqual(codeKey("007"), codeKey(7));
  assert.deepEqual(printedCodes(back), [codeKey(card.number)]);
  assert.equal(matchPrintedCard("#YG-123", [card]), null);
});

test("no index lookup for ambiguous, incomplete or unlabelled numeric clues", () => {
  for (const input of [
    null, "", 42, "007", "2018 7 goals 20 assists", "Serial #007", "Uniform No. 007",
    "Jersey #007", "Rank #007", "#007.5", "#007 #008", "YG-007 YG-008", "#2023-24", "#01/15/2021",
  ]) assert.deepEqual(printedCodes(input), [], String(input));
  for (const value of [null, {}, "", "#", "YG", "2018", "02/03/2022", "7.5", "007 008", "1".repeat(41)]) {
    assert.equal(codeKey(value), "");
  }
});

test("a duplicate checklist identity with unknown type retains the known category in either order", () => {
  const reference = { ...card, type: "other", number: "#yg-123" };
  const expected = matchPrintedCard(back, [card]);
  assert.equal(expected.type, "sports");
  assert.deepEqual(matchPrintedCard(back, [card, reference]), expected);
  assert.deepEqual(matchPrintedCard(back, [reference, card]), expected);
  assert.equal(matchPrintedCard(back, [reference]).type, "other");
  const conflict = { ...card, type: "pokemon" };
  assert.equal(matchPrintedCard(back, [card, reference, conflict]), null);
  assert.equal(matchPrintedCard(back, [reference, conflict, card]), null);
  assert.equal(matchPrintedCard(back + "\nSecond Player", [card, { ...reference, name: "Second Player" }]), null);
});
