import test from "node:test";
import assert from "node:assert/strict";
import { parseChecklist } from "../src/lib/checklistImport.js";
import { matchPrintedCard } from "../src/lib/ocrMatch.js";

const defaults = { set: "Premier", year: "2024" };

test("single-set CSV keeps distinct checklist variants and printed numbers but excludes seller details", () => {
  const source = [
    "\uFEFFPlayer,Card Number,Parallel,Rarity,Condition,Price,Notes",
    'Olivia Lake,215,Gold,Rare,NM,50,"Private, note"',
    "Test Rookie,#007,Blue,Common,MT,14,Not a reference field",
    "Test Rookie,007,Green,Common,MT,40,Another variant",
    "test rookie,007,green,Common,MT,90,Duplicate",
    "Test Rookie,7,Red,Common,MT,40,Distinct code",
  ].join("\r\n");
  const result = parseChecklist(source, defaults);
  assert.deepEqual(result, {
    cards: [
      { name: "Olivia Lake", ...defaults, number: "215", type: "other", variant: "Gold" },
      { name: "Test Rookie", ...defaults, number: "007", type: "other", variant: "Blue" },
      { name: "Test Rookie", ...defaults, number: "007", type: "other", variant: "Green" },
      { name: "Test Rookie", ...defaults, number: "7", type: "other", variant: "Red" },
    ],
    duplicates: 1, skipped: 0,
  });
  const match = matchPrintedCard("Test Rookie\n2024 Premier\n#007", result.cards);
  assert.equal(match.number, "007");
  assert.equal(match.parallel, "");
  assert.equal(match.variantStatus, "unclear");
  assert.equal(match.local, true);
});

test("Project70 CSV keeps artwork and checklist notes distinct from the issue year and inventory", () => {
  const { cards, duplicates } = parseChecklist([
    "Card Number,Player,Set,Year,Type,Design Year,Artist,Team,Note",
    '007,Example Player,Topps Project70,2021,sports,1987,"Artist, One",Example Team,Horizontal',
    '007,Example Player,Topps Project70,2021,sports,1987,"Artist, One",Example Team,/99 Chase',
    "007,Example Player,Topps Project70,2021,sports,1987,Artist Two,Example Team,Horizontal",
    "007,Example Player,Topps Project70,2021,sports,1952,Artist Two,Example Team,Horizontal",
    "007,Example Player,Topps Project70,2021,sports,1952,Artist Two,Other Team,Horizontal",
  ].join("\n"));
  const card = { name: "Example Player", set: "Topps Project70", year: "2021", number: "007", type: "sports" };
  assert.equal(duplicates, 1);
  assert.deepEqual(cards, [
    { ...card, designYear: "1987", artist: "Artist, One", note: "Horizontal" },
    { ...card, designYear: "1987", artist: "Artist, One", note: "/99 Chase" },
    { ...card, designYear: "1987", artist: "Artist Two", note: "Horizontal" },
    { ...card, designYear: "1952", artist: "Artist Two", note: "Horizontal" },
  ]);
  const withDefault = parseChecklist("Name,#,Design Year\nExample Player,007,1987", defaults);
  assert.equal(withDefault.cards[0].year, defaults.year);
  assert.throws(() => parseChecklist("Name,#,Set,Design Year\nExample Player,007,Premier,1987"), /set and year/);
});

test("TSV and JSON accept optional reference aliases and omit unsafe metadata", () => {
  const base = { name: "Example Player", ...defaults, number: "002", type: "other" };
  const tsv = "Name\t#\tArtist Name\tDesign Year\tFinish\tReference Note\nExample Player\t002\tArtist One\t1952\tFoil\tHorizontal";
  assert.deepEqual(parseChecklist(tsv, defaults).cards, [
    { ...base, artist: "Artist One", designYear: "1952", variant: "Foil", note: "Horizontal" },
  ]);
  const json = JSON.stringify([
    { ...base, artist: "Artist One", design_year: 1952, variant: "Gold", note: "  /99   Chase  " },
    { ...base, artist: "=FORMULA()", designYear: "invalid", parallel: ["Gold"], note: "https://example.org" },
  ]);
  assert.deepEqual(parseChecklist(json).cards, [
    { ...base, artist: "Artist One", designYear: "1952", variant: "Gold", note: "/99 Chase" },
    base,
  ]);
});

test("quoted CSV, embedded quotes, line breaks and missing fields use the correct columns", () => {
  const result = parseChecklist([
    '"Player Name","Set Name","Season","Card #","Card Type"',
    '"Gretzky, Wayne","O-Pee-Chee\nPlatinum",2018-19,YG-001,sports',
    '"Player ""Ace"" One",,2021,004A,',
    "Pikachu,Base Set,,025/102,Pokémon",
  ].join("\n"), defaults);
  assert.deepEqual(result.cards, [
    { name: "Gretzky, Wayne", set: "O-Pee-Chee Platinum", year: "2018-19", number: "YG-001", type: "sports" },
    { name: 'Player "Ace" One', set: "Premier", year: "2021", number: "004A", type: "other" },
    { name: "Pikachu", set: "Base Set", year: "2024", number: "025/102", type: "pokemon" },
  ]);
});

test("TSV and JSON support spelling variations, numeric zero and mixed aliases", () => {
  const tsv = "Player/Athlete\tNo.\tCard Set\tYear/Season\tType\nFirst, Last\t001\tSeries 1\t2022/23\tsports\n";
  assert.deepEqual(parseChecklist(tsv).cards, [
    { name: "First, Last", set: "Series 1", year: "2022/23", number: "001", type: "sports" },
  ]);
  const result = parseChecklist(JSON.stringify([
    { name: "Card A", cardNumber: 0, cardSet: "Set A", year: 2022, type: "One Piece" },
    { player_name: "Card B", card_number: "AB-007", card_set: "Set B", season: 2023, type: "Magic: The Gathering" },
    { Character: "Card C", "Collector #": "008", type: "Not recognized" },
    null, { name: "Invalid", number: ["42"] }, { name: "Invalid", number: 4.5 },
  ]), defaults);
  assert.deepEqual(result, { cards: [
    { name: "Card A", number: "0", set: "Set A", year: "2022", type: "one_piece" },
    { name: "Card B", number: "AB-007", set: "Set B", year: "2023", type: "mtg" },
    { name: "Card C", number: "008", ...defaults, type: "other" },
  ], duplicates: 0, skipped: 3 });
});

test("invalid references and formulas are skipped while unknown columns are ignored", () => {
  const result = parseChecklist([
    "Name,#,Set,Year,Notes",
    "Player,012,Set,2024,=ignored",
    "Unknown,007,Set,2024,",
    "Player,2024,Set,2024,",
    "Player,012,Set,24,",
    "Player,012,Set,2024,extra,column",
    "=formula,012,Set,2024,",
    "Player,+012,Set,2024,",
    "Player,003,@formula,2024,",
    "Player,004,Set,=formula,",
    "",
  ].join("\n"), defaults);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].number, "012");
  assert.equal(result.skipped, 8);
});

test("malformed, ambiguous and unusable files give import errors", () => {
  for (const [source, expected] of [
    ["", /nonempty/i],
    ["Player,Number\nPlayer,007", /set and year/i],
    ["Player,Price\nPlayer,5", /card number/i],
    ["Player,No.,Card #\nPlayer,1,2", /multiple columns.*number/i],
    ["Player,No.,Variant,Finish\nPlayer,1,Blue,Foil", /multiple columns.*variant/i],
    ['[{"name":"X","player":"Y","number":"1"}]', /multiple columns.*name/i],
    ['{"cards":[]}', /array of card objects/i],
    ['[{"name":"Player"', /malformed/i],
    ['Name,Number\n"Unclosed,123', /quotation/i],
    ['Name,Number\n"Player"extra,001', /quotation/i],
    ["Name,\0Number", /UTF-8/i],
    ["[]", /no usable cards/i],
  ]) assert.throws(() => parseChecklist(source), expected, source);
});

test("50,000 row limit counts skipped and duplicate rows before filtering", () => {
  const header = "Player,Number\n";
  const rows = "Example Player,007\n".repeat(50_000);
  assert.equal(parseChecklist(header + rows, defaults).duplicates, 49_999);
  assert.throws(() => parseChecklist(header + rows + "Invalid,\n", defaults), /50,000/);
  assert.throws(() => parseChecklist(JSON.stringify(Array(50_001).fill(null))), /50,000/);
});
