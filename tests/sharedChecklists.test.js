import test from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";

test("shared checklists transfer exact variants without private fields, stale replacements or inventory writes", async t => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cv-checklists-" });
  const url = baseUrl + "/api/checklists";
  const card = { name: "Sam", set: "Sample", year: "2024", number: "007", type: "sports", variant: "Foil", artist: "Artist" };
  const share = (name, cards, version) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, cards, version }),
  });
  assert.equal((await share("empty", [])).status, 400);
  assert.equal((await share("unknown", [{ ...card, year: null }])).status, 400);
  const saved = await (await share("team.csv", [{ ...card, costBasis: 24, notes: "Private note" }])).json();
  assert.equal(saved.count, 1);
  const row = (await (await fetch(url)).json())[0];
  assert.equal(row.version, saved.version);
  assert.equal(row.cards, undefined);
  assert.deepEqual((await (await fetch(url + "/" + row.version)).json()).cards, [card]);
  assert.equal((await share("team.csv", [card])).status, 409);
  const updated = await (await share("team.csv", [card, { ...card, variant: "Gold" }], row.version)).json();
  assert.equal(updated.count, 2);
  assert.equal((await share("team.csv", [card], row.version)).status, 409);
  assert.equal((await fetch(url + "/" + row.version, { method: "DELETE" })).status, 409);
  assert.equal((await fetch(url + "/" + updated.version, { method: "DELETE" })).status, 200);
  assert.deepEqual(await (await fetch(baseUrl + "/api/items")).json(), []);
});
