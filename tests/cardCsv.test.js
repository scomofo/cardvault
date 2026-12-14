import test from "node:test";
import assert from "node:assert/strict";
import { parseCardCsv } from "../src/lib/delimited.js";

test("card import respects multiline notes, escaped quotes and empty lines", () => {
  const csv = 'Name,Notes\r\n\r\n"A, B","First line\r\nSecond ""quoted"" line"\r\nC,\r\n';
  assert.deepEqual(parseCardCsv(csv), {
    headers: ["Name", "Notes"],
    rows: [["A, B", 'First line\r\nSecond "quoted" line'], ["C", ""]],
  });
});

test("tab-separated card imports preserve multiline fields", () => {
  assert.deepEqual(parseCardCsv('Name\tNotes\nA\t"One\nTwo"', "\t").rows, [["A", "One\nTwo"]]);
});
