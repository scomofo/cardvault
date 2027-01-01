import test from "node:test";
import assert from "node:assert/strict";
import { startTiming, changeTiming, recordSaves, timingSummary, restoreTiming } from "../src/lib/batchTiming.js";

test("time belongs to one active filter and the most expensive issue stays first after resolution", () => {
  const rows = [{ reasons: ["Read failed", "Missing photo"] }, { reasons: ["Missing photo"] }];
  let timer = startTiming(20);
  timer = changeTiming(timer, 1020, "running", "Read failed");
  timer = changeTiming(timer, 7020, "running", "Missing photo");
  const summary = timingSummary(timer, rows, 8020);
  assert.equal(summary.total, 8000);
  assert.equal(summary.general, 1000);
  assert.equal(summary.per100, null);
  assert.deepEqual(summary.exceptions, [
    { reason: "Read failed", ms: 6000, remaining: 1 },
    { reason: "Missing photo", ms: 1000, remaining: 2 },
  ]);
  const afterFix = timingSummary(timer, rows.slice(1), 9020);
  assert.deepEqual(afterFix.exceptions[0], { reason: "Read failed", ms: 6000, remaining: 0 });
  assert.equal(afterFix.total, 9000);
});

test("100-card pace ignores breaks and counts repeated individual and grouped saves only once", () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({ itemId: "item" + i }));
  let timer = startTiming(0);
  timer = recordSaves(timer, [entries[0]]);
  timer = recordSaves(timer, [entries[0]]);
  assert.equal(timingSummary(timer, [], 5000).per100, 500000);
  timer = changeTiming(timer, 5000, "paused");
  assert.equal(recordSaves(timer, entries).saved.length, 1);
  timer = changeTiming(timer, 65000, "running");
  timer = recordSaves(timer, entries);
  timer = changeTiming(timer, 72000, "finished");
  assert.equal(timingSummary(timer, [], 500000).per100, 12000);
  assert.equal(recordSaves(timer, [{ itemId: "late" }]), timer);
  assert.equal(changeTiming(timer, 500000, "paused"), timer);
});

test("restoring a tab discards its clock origin and rejects malformed snapshots", () => {
  const timer = changeTiming(startTiming(50000), 53000, "paused");
  const restored = restoreTiming(JSON.parse(JSON.stringify(timer)));
  assert.equal(timingSummary(changeTiming(restored, 100, "running"), [], 1100).total, 4000);
  for (const snapshot of [null, {}, startTiming(0), { ...timer, times: { x: -3 } }, { ...timer, saved: [1] }]) {
    assert.equal(restoreTiming(snapshot), null);
  }
});
