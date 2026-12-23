import assert from "node:assert/strict";
import test from "node:test";
import { readSetLock, savedRegion, saveSetLock, normalizeSetLock } from "../src/lib/setLock.js";
import { identifyLockedPhotos } from "../src/lib/identifyFromPhotos.js";
import { lockedClues, matchLockedCard } from "../src/lib/ocrMatch.js";

const region = { x: 0.01, y: 0.35, width: 0.2, height: 0.15 };
const lock = { set: "Premier", year: "2024", region };
const card = { name: "Test Rookie", set: "Premier", year: "2024", number: "007", type: "sports", parallel: "Gold" };

test("number boxes are scoped to the set and season and never change earlier snapshots", (t) => {
  const store = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => store.get(key), setItem: (key, data) => store.set(key, data),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  assert.equal(readSetLock(), null);
  saveSetLock({ ...lock, sample: "photo", region: { ...region, image: "photo" } });
  const captured = readSetLock();
  assert.deepEqual(captured, lock);
  assert.doesNotMatch([...store.values()].join(""), /photo/);
  saveSetLock(null);
  assert.equal(readSetLock(), null);
  assert.deepEqual(savedRegion("  PREMIER ", "2024"), region);
  assert.equal(savedRegion("Premier", "2024-25"), null);
  assert.equal(savedRegion("Second set", "2024"), null);
  saveSetLock({ ...lock, region: null });
  assert.equal(savedRegion("Premier", "2024"), null);
  assert.deepEqual(captured, lock);
  assert.equal(normalizeSetLock({ ...lock, year: "2024–25" }).year, "2024-25");
  for (const invalid of [{ year: "24" }, { set: "" }, { region: { ...region, x: -1 } },
    { region: { ...region, height: 1 } }, { region: { ...region, width: Infinity } }]) {
    assert.throws(() => saveSetLock({ ...lock, ...invalid }));
  }
});

test("only a saved region permits bare digits and the full printed name still corroborates the match", () => {
  const full = "TEST ROOKIE\n007";
  const match = (number, region, back = full) => {
    const selected = { ...lock, region };
    return matchLockedCard(lockedClues(back, number, selected), [card], selected);
  };
  assert.equal(match("007", null), null);
  assert.equal(match("", null, full + "\nCard No. 007").number, "007");
  assert.equal(match("#007", region).number, "007");
  for (const crop of ["7", "007A", "2024", "Goals 007", "3.51", ""]) assert.equal(match(crop, region), null);
  assert.throws(() => match("007", region, "Rookie\n007"), /name/);
  assert.throws(() => match("007", region, "Test Rookies\n007"), /name/);
  assert.throws(() => match("007", region, full + "\nJersey #007"), /numbers/);
  assert.throws(() => match("007 008", region, full + "\n#007"), /numbers/);
  assert.throws(() => match("007", region, full + "\nSet: Premier\nSet: Other"), /set or year/);
});

test("a locked match reads only the back and returns a unique reference without a provider request or inherited finish", async () => {
  const reads = [];
  const match = await identifyLockedPhotos("front", "back", { provider: "openai", setLock: lock }, [card], {
    read: async (side, options) => {
      reads.push([side, options.region]);
      return options.region ? "007" : "TEST ROOKIE";
    },
    lookup: async (code) => {
      assert.equal(code, "007");
      return [{ ...card, type: "other", checklist: "test.csv" }];
    },
    identify: assert.fail,
  });
  assert.deepEqual(reads, [["back", region], ["back", undefined]]);
  assert.equal(match.name, card.name);
  assert.equal(match.checklist, "test.csv");
  assert.equal(match.type, "sports");
  assert.equal(match.local, true);
  assert.equal(match.locked, true);
  assert.equal(match.confidence, "high");
  assert.equal(match.parallel, "");
  assert.equal(match.variantStatus, "unclear");
  assert.match(match.evidence, /#007 in the saved number area/);
  assert.match(match.uncertainties.join(" "), /finish/);
});

test("a set name like Project70 cannot compete with a cropped number or hide real conflicts", async () => {
  const project = { ...lock, set: "Topps Project70", year: "2021" };
  const back = "Test Rookie\n2021 Topps Project70\n007";
  const ref = { ...card, set: project.set, year: project.year, checklist: "Project70.csv", artist: "Artist", designYear: "1956" };
  const match = await identifyLockedPhotos("front", "back", { provider: "openai", setLock: project }, [], {
    read: async (_, { region }) => region ? "007" : back,
    lookup: async (code) => {
      assert.equal(code, "007");
      return [ref, { ...ref, variant: "Rainbow" }, { ...ref, set: "Other", artist: "Unrelated" }];
    },
    identify: assert.fail,
  });
  assert.deepEqual(match.referenceDetails, [
    { artist: "Artist", designYear: "1956" }, { artist: "Artist", designYear: "1956", variant: "Rainbow" },
  ]);
  assert.equal(match.variantStatus, "unclear");
  assert.equal(match.parallel, "");
  assert.equal(lockedClues(back, "", project).code, "");
  assert.equal(lockedClues(back + "\n#Project70", "", project).code, "project70");
  for (const code of ["#008", "No. 008", "YG-008", "#Project70"]) {
    assert.throws(() => lockedClues(back + "\n" + code, "007", project), /Conflicting printed numbers/);
  }
});

test("Team Card followed by the issue year still verifies the name and checks the locked year", () => {
  const team = { ...card, name: "Team Card" };
  const clues = lockedClues("Team Card 2024 Premier", "007", lock);
  assert.equal(matchLockedCard(clues, [team], lock)?.name, team.name);
  assert.throws(() => lockedClues("Team Card 2023 Premier", "007", lock), /year disagrees/);
});

test("conflicting printed evidence and ambiguous references stop before any paid fallback", async () => {
  for (const [back, other] of [
    ["Test Rookie\nNo. 008"], ["Test Rookie\n#007 #008"], ["Test Rookie\n2023"], ["Test Rookie\nSet: Alternate"],
    ["Test Rookie\nAlternate", { set: "Alternate" }], ["Wrong Player"], ["Test Rookie", { type: "pokemon" }],
    ["Test Rookie", { name: "Other Player" }],
  ]) {
    await assert.rejects(identifyLockedPhotos("front", "back", { provider: "openai", setLock: lock }, [card], {
      read: async (_, { region }) => region ? "007" : back,
      lookup: async () => other ? [{ ...card, ...other }] : [],
      identify: assert.fail,
    }), /Review/);
  }
});

test("season lock permits older stats with a matching season but rejects a contrary issue label", () => {
  const season = { ...lock, year: "2024-25" };
  const text = "2024-25 Premier\nTest Rookie\n2021-22  34 G  37 A\n©2025";
  assert.equal(lockedClues(text, "007", season).code, "007");
  assert.throws(() => lockedClues(text + "\nIssue year: 2023-24", "007", season), /year disagrees/);
});

test("only a cloud-mode miss can spend a credit and a cached reply cannot override the set or number", async () => {
  let calls = 0;
  const run = (provider, result = card, signal) => identifyLockedPhotos("front", "back", {
    provider, setLock: lock, signal, beforeRequest: () => { calls++; },
  }, [], {
    read: async (_, { region }) => region ? "007" : "Test Rookie",
    lookup: async () => [],
    identify: async (front, back, options) => {
      assert.deepEqual([front, back], ["front", "back"]);
      assert.deepEqual(Object.keys(options).sort(), ["beforeRequest", "provider", "signal"]);
      if (!result.reused) await options.beforeRequest();
      return result;
    },
  });
  await assert.rejects(run("local"), /No verified match/);
  await assert.rejects(run("openai", card, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 0);
  assert.equal(await run("openai"), card);
  for (const conflict of [{ set: "Another" }, { year: "2023" }, { number: "7" }]) {
    await assert.rejects(run("openai", { ...card, ...conflict, reused: true }), /conflicts/);
  }
  assert.equal(calls, 1);
});
