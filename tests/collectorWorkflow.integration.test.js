import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { startTestServer } from "./helpers/testServer.js";

test("bulk import, edit, move, price, correct and retain a daily portfolio observation", async (t) => {
  const { baseUrl, dbPath } = await startTestServer(t, { dirPrefix: "cardvault-collector-" });
  const api = async (route, method = "GET", body, expected = 200) => {
    const response = await fetch(baseUrl + "/api/" + route, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
  const items = ["card-a", "card-b"].map((id) => ({ id, name: "A", costBasisKnown: false,
    conditionKnown: false, set: "Set", year: "2020", number: "001" }));
  const imported = await api("items/bulk", "POST", { items }, 201);
  const [one, two] = imported.created;
  assert.equal(one.conditionKnown, false);
  const edited = await api("items/card-a", "PUT", { name: "A", expectedUpdatedAt: one.updatedAt,
    conditionKnown: true, condition: "good", grade: "9", gradingCompany: "PSA", certNumber: "00123",
    serialNumber: "01/25", parallel: "Gold", priceEstimate: { mid: 120, evidence: "seller_estimate" },
    frontImgId: "newFront", backImgId: "newBack" });
  assert.equal(edited.certNumber, "00123");
  assert.equal(edited.serialNumber, "01/25");
  assert.equal(edited.gradingCompany, "PSA");
  assert.equal(edited.grade, "9");
  assert.equal(edited.conditionKnown, true);
  assert.equal(edited.frontImgId, "newFront");
  await api("items/card-a", "PUT", { name: "Old", expectedUpdatedAt: one.updatedAt }, 409);
  const patch = { costBasis: 0, costBasisKnown: true, storageLocation: "Box 27" };
  await api("items/bulk-edit", "POST", { items: [two, one], patch }, 409);
  assert.equal((await api("items/card-b")).storageLocation, null, "the stale second edit rolls back the first");
  await api("items/bulk-edit", "POST", { items: [two], patch: { status: "sold" } }, 400);
  const moved = await api("items/bulk-edit", "POST", { items: [two, edited], patch });
  assert.ok(moved.every((item) => item.costBasisKnown === true && item.storageLocation === patch.storageLocation));
  assert.equal(moved[1].backImgId, "newBack");
  assert.deepEqual((await api("items?search=Box%2027%20PSA")).map(({ id }) => id), ["card-a"]);
  const history = await api("dashboard/portfolio", "POST", {});
  assert.equal(history.at(-1).price, 120);
  assert.equal(history.at(-1).owned, 2);
  assert.equal(history.at(-1).priced, 1);
  assert.equal((await api("dashboard")).kpis.totalInventoryValue, 120);
  const db = new Database(dbPath);
  try {
    db.prepare("INSERT INTO price_snapshots (id,item_id,source,last_comp_price_cents,sample_size) VALUES ('active', 'card-a', 'ebay-browse-active', 7000,10)").run();
    db.prepare("INSERT INTO pricing_recommendations (id,item_id,snapshot_id,strategy,recommended_price_cents) VALUES ('bad', 'card-a', 'active', 'market', 7000)").run();
    assert.deepEqual(await api("pricing-recommendations"), []);
    await api("pricing-recommendations/bad/apply", "POST", {}, 404);
    await api("items/card-a", "PUT", { name: "A", parallel: "Blue", priceEstimate: null });
    assert.equal(db.prepare("SELECT superseded FROM price_snapshots WHERE id='active'").get().superseded, 1);
    const after = await api("dashboard/portfolio", "POST", {});
    assert.equal(after.length, 1);
    assert.equal(after[0].priced, 0);
  } finally { db.close(); }
});

test("reviewed eBay downloads use current copies, both synced photos and no open sales", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-export-" });
  const { exportFingerprint } = await import("../src/lib/ebayCsv.js");
  const api = async (route, body, expected = 200) => {
    const response = await fetch(baseUrl + "/api/" + route, {
      method: body ? "POST" : "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
  const card = await api("items", { id: "raw", name: "Example", year: "2020", set: "Hockey", number: "1",
    notes: "PRIVATE NOTES", condition: "excellent", frontImgId: "front", backImgId: "back" }, 201);
  const exportRequest = { marketplace: "ebay", review: { currency: "CAD", shipFrom: "Ottawa", reviews: [
    { id: "raw", fingerprint: exportFingerprint(card), approved: true, price: "9.50",
      service: "CA_LetterMail", currency: "CAD", shipping: "3.00" },
  ] } };
  await api("marketplaces/export", { marketplace: "ebay" }, 400);
  await api("marketplaces/export", exportRequest, 400);
  for (const side of ["front", "back"]) await api("images/" + side, { dataUrl: "data:image/png;base64,YQ==" }, 201);
  const { content } = await api("marketplaces/export", exportRequest);
  assert.match(content, /9\.50/);
  assert.doesNotMatch(content, /PRIVATE NOTES/);
  await api("orders", { itemId: "raw", platform: "ebay", salePrice: 9.50 }, 201);
  await api("marketplaces/export", exportRequest, 400);
  await api("items/raw", undefined, 409);
});
