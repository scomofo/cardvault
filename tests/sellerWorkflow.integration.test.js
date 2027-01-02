import test from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";
import { saveReviewedListingDrafts } from "../src/lib/sellerWorkflow.js";

test("reviewed batch drafts recover a lost server response without duplicate listings", async (t) => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-seller-workflow-" });
  const post = async (path, body) => {
    const response = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok([200, 201].includes(response.status), `Unexpected status ${response.status}`);
    return response.json();
  };
  let loseResponse = true;
  let checkpoint;
  const options = {
    selections: [{ cardId: "batch-a", price: "30.50", condition: "excellent" }, { cardId: "batch-b", price: "12", condition: "good" }],
    catalog: [{ id: "batch-a", name: "Wayne Gretzky", set: "O-Pee-Chee", status: "inventory" }, { id: "batch-b", name: "Mark Messier", status: "inventory" }],
    listings: [], shipping: "3.50", useServer: true, ids: new Map(), idFactory: (() => { let count = 0; return () => `seller-draft-${++count}`; })(),
    persistIds: (entries) => { checkpoint = JSON.stringify(entries); },
    itemsAPI: { create: (item) => post("/api/items", item) },
    listingsAPI: { create: async (listing) => { const saved = await post("/api/listings", listing); if (loseResponse && listing.cardId === "batch-b") throw new Error("Response lost after commit"); return saved; } },
    onSaved: () => {},
  };
  const first = await saveReviewedListingDrafts(options);
  assert.equal(first.saved.length, 1);
  assert.equal(first.failed.length, 1);
  loseResponse = false;
  const retry = await saveReviewedListingDrafts({ ...options, listings: first.saved, ids: new Map(JSON.parse(checkpoint)) });
  assert.equal(retry.saved.length, 1);
  const listingsResponse = await fetch(`${baseUrl}/api/listings`);
  assert.equal(listingsResponse.status, 200);
  const listings = await listingsResponse.json();
  assert.equal(listings.length, 2);
  assert.ok(listings.every((listing) => listing.status === "draft" && !listing.externalListingId));
  assert.equal(listings.find((listing) => listing.cardId === "batch-a").startPrice, 30.5);
  const itemsResponse = await fetch(`${baseUrl}/api/items`);
  assert.equal(itemsResponse.status, 200);
  const items = await itemsResponse.json();
  assert.equal(items.find((item) => item.id === "batch-a").condition, "excellent");
  assert.ok(items.every((item) => item.status === "inventory"));
});

test("Home preparation claims a physical copy once without reverting edits made on another device", async t => {
  const { baseUrl } = await startTestServer(t, { dirPrefix: "cardvault-prepare-" });
  const save = (path, data, method = "POST") => fetch(baseUrl + "/api/" + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  await save("items", { id: "single", name: "A player", notes: "Private", costBasis: 8, storageLocation: "Box A" });
  const read = () => fetch(baseUrl + "/api/items/single").then(res => res.json());
  const card = await read();
  const command = { id: "draft-a", cardId: card.id, startPrice: 10.35, shipping: 0, condition: "excellent", updatedAt: card.updatedAt, reviewed: true };
  const prepare = (patch = {}) => save("listings/prepare", { ...command, ...patch });
  assert.equal((await prepare({ reviewed: false })).status, 400);
  assert.equal((await prepare({ updatedAt: "earlier" })).status, 409);
  assert.equal((await save("items/single", { name: card.name, storageLocation: "Box B" }, "PUT")).status, 200);
  const edited = await read();
  command.updatedAt = edited.updatedAt;
  const [first, second] = await Promise.all([prepare(), prepare({ id: "draft-b" })]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const accepted = await (first.ok ? first : second).json();
  const retry = await prepare({ id: accepted.listing.id });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).listing.id, accepted.listing.id);
  assert.equal((await prepare({ id: accepted.listing.id, startPrice: 11 })).status, 409);
  assert.equal(accepted.item.storageLocation, "Box B");
  assert.equal(accepted.item.notes, "Private");
  assert.equal(accepted.item.costBasis, 8);
  assert.equal(accepted.item.condition, "excellent");
  assert.equal(accepted.item.listingStatus, "draft");
  assert.doesNotMatch(accepted.listing.listingDescription, /Private|Box B/);
  assert.equal((await (await fetch(baseUrl + "/api/listings")).json()).length, 1);
});
