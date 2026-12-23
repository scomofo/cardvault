import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_COSTS, costSettings, estimateCosts, projectBatch, spendingWarning, formatCost,
} from "../src/lib/batchCost.js";

const empty = { input: 0, output: 0, requests: 0 };
const noUsage = { identify: empty, research: empty };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);

test("standard Luna rates count both images as input once and keep sub-cent costs through scaling", () => {
  const costs = estimateCosts(noUsage, DEFAULT_COSTS);
  close(costs.photo, (1700 * 0.10 + 200 * 0.50) / 1e6);
  close(costs.research, (4000 * 0.10 + 250 * 0.50) / 1e6 + 10 / 1000);
  for (const cards of [1, 100, 1000, 10000, 375]) {
    const batch = projectBatch(costs, DEFAULT_COSTS, cards);
    close(batch.usd, cards * 0.00027);
    close(batch.cad, cards * 0.000378);
  }
  assert.equal(formatCost(costs.photo), "0.00027");
  assert.equal(formatCost(10 * costs.research * 1.4), "0.1474");
  assert.equal(formatCost(0), "0.00");
  assert.equal(formatCost(1e-9), "<0.000001");
});

test("local and reused IDs skip only identification, even when every card matches", () => {
  const settings = { ...DEFAULT_COSTS, local: 100, searches: 2.5, fx: 1.5 };
  const costs = estimateCosts(noUsage, settings);
  const batch = projectBatch(costs, settings, 1000);
  assert.equal(batch.ids, 0);
  assert.equal(batch.searches, 25);
  close(batch.fees, 0.25);
  close(batch.cad, 25 * 0.010525 * 1.5);
  assert.equal(projectBatch(costs, { ...settings, searches: 0 }, 1000).cad, 0);
  const mixed = projectBatch(costs, { ...settings, local: 60 }, 1);
  close(mixed.usd, 0.4 * costs.photo + 0.025 * costs.research);
});

test("measured cache subsets replace regular input and old research estimates one search per unmeasured request", () => {
  const usage = {
    identify: { input: 3000, cached: 1000, cacheWrites: 500, output: 400, requests: 2 },
    research: { input: 6000, output: 600, requests: 3, searches: 1, measuredRequests: 2 },
  };
  const costs = estimateCosts(usage, { ...DEFAULT_COSTS, averages: true });
  close(costs.identifyUsd, (1500 * 0.1 + 1000 * 0.01 + 500 * 0.125 + 400 * 0.5) / 1e6);
  close(costs.researchUsd, 0.0209);
  close(costs.recordedUsd, costs.identifyUsd + costs.researchUsd);
  assert.equal(costs.assumedSearches, 1);
  close(costs.photo, costs.identifyUsd / 2);
  close(costs.research, 0.0103);
  const old = estimateCosts({ identify: empty, research: { ...empty, requests: 2 } }, DEFAULT_COSTS);
  close(old.researchUsd, 0.02);
  const none = estimateCosts({ identify: empty, research: { ...empty, requests: 1, measuredRequests: 1, searches: 0 } }, DEFAULT_COSTS);
  assert.equal(none.researchUsd, 0);
});

test("averages fall back independently and editing projections never changes recorded totals", () => {
  const usage = { identify: { requests: 1, input: 1200, output: 100 }, research: empty };
  const settings = { ...DEFAULT_COSTS, image: 900, text: 100, photoOutput: 100, searchRate: 15, inputRate: 1, outputRate: 2 };
  const manual = estimateCosts(usage, settings);
  const learned = estimateCosts(usage, { ...settings, averages: true, image: 3000 });
  close(manual.photo, 0.0012);
  close(manual.recordedUsd, 0.0014);
  close(learned.photo, manual.recordedUsd);
  close(learned.recordedUsd, manual.recordedUsd);
  close(learned.research, manual.research);
  close(learned.research, 0.0195);
});

test("warnings use recorded plus projected CAD, including equality, and zero disables them", () => {
  assert.equal(spendingWarning(5, 1, 4), "projected");
  assert.equal(spendingWarning(5, 5, 0), "recorded");
  assert.equal(spendingWarning(0.3, 0.1, 0.2), "projected");
  assert.equal(spendingWarning(0, 100, 5), null);
  assert.equal(spendingWarning(5, 1, 3.99), null);
});

test("invalid saved inputs and values beyond the request caps cannot distort estimates", () => {
  for (const data of [null, "broken", [], { cards: 0.5, fx: "", averages: "true", image: -2, local: 101,
    searches: Infinity, photoOutput: 401, researchOutput: 501, warning: -1, inputRate: "0", searchRate: NaN }]) {
    assert.deepEqual(costSettings(data), DEFAULT_COSTS);
  }
  assert.deepEqual(costSettings({ warning: 0, cards: 123, private: "ignore" }), { ...DEFAULT_COSTS, warning: 0, cards: 123 });
});
