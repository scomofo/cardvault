import test from "node:test";
import assert from "node:assert/strict";
import { importInventory } from "../src/lib/inventoryImport.js";

function attempt(count) {
  return { items: Array.from({ length: count }, (_, index) => ({ id: String(index), name: "Card " + index })), offset: 0 };
}

for (const count of [1, 200, 201]) {
  test(`CSV import immediately applies ${count} confirmed records within the API limit`, async () => {
    const job = attempt(count);
    const saved = [];
    await importInventory(job, {
      bulkCreate: async (created) => { assert.ok(created.length <= 200); return { created }; },
    }, (rows) => saved.push(...rows));
    assert.deepEqual(saved, job.items);
  });
}

for (const committed of [false, true]) {
  test(`CSV retry after second chunk fails, committed=${committed}`, async () => {
    const job = attempt(201);
    const db = [], saved = [];
    let calls = 0;
    const api = {
      list: async () => db,
      bulkCreate: async (created) => {
        calls++;
        if (calls !== 2 || committed) db.push(...created);
        if (calls === 2) throw new Error("lost response");
        return { created };
      },
    };
    const run = () => importInventory(job, api, (rows) => saved.push(...rows));
    await assert.rejects(run, /lost response/);
    assert.equal(job.offset, 200);
    await run();
    assert.deepEqual(saved, job.items);
    assert.deepEqual(db, job.items);
    assert.equal(calls, committed ? 2 : 3);
  });
}
