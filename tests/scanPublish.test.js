import test from "node:test";
import assert from "node:assert/strict";

import {
  applyChannelToListing,
  getPublishTarget,
  isStubChannel,
  saveScanDraft, finishScanSave,
  summarizePublishOutcome,
} from "../src/lib/scanPublish.js";

test("getPublishTarget opens eBay review regardless of connection", () => {
  assert.deepEqual(getPublishTarget("ebay", { useServer: true, ebayConnected: true }), {
    marketplace: "ebay",
    label: "eBay",
    mode: "review",
  });
  assert.equal(getPublishTarget("ebay", { useServer: true, ebayConnected: false }).mode, "review");
});

test("getPublishTarget queues handoff marketplaces in server mode", () => {
  assert.deepEqual(getPublishTarget("comc", { useServer: true }), {
    marketplace: "comc",
    label: "COMC",
    mode: "handoff",
  });
  assert.deepEqual(getPublishTarget("consignment", { useServer: true }), {
    marketplace: "consignment",
    label: "Consignment",
    mode: "handoff",
  });
});

test("getPublishTarget returns null offline and for local-only platforms", () => {
  assert.equal(getPublishTarget("comc", { useServer: false }), null);
  assert.equal(getPublishTarget("ebay", { useServer: false, ebayConnected: true }), null);
  assert.equal(getPublishTarget("shopify", { useServer: true }), null);
  assert.equal(getPublishTarget("mercari", { useServer: true }), null);
});

test("isStubChannel matches the server's synthetic external id pattern", () => {
  const listingId = "abcdefghijklmnop";
  assert.equal(
    isStubChannel(
      { external_listing_id: "ebay-abcdefghijkl" },
      { marketplace: "ebay", listingId },
    ),
    true,
  );
  assert.equal(
    isStubChannel(
      { external_listing_id: "1234567890" },
      { marketplace: "ebay", listingId },
    ),
    false,
  );
});

test("summarizePublishOutcome reports handoff queues as success", () => {
  assert.deepEqual(
    summarizePublishOutcome(
      { status: "handoff_ready", external_listing_id: "comc-handoff-abc" },
      { marketplace: "comc", label: "COMC", listingId: "abc" },
    ),
    {
      type: "success",
      message: "Queued for COMC handoff — review and submit it from the Sales tab",
    },
  );
});

test("summarizePublishOutcome downgrades stub publishes to a warning", () => {
  const listingId = "abcdefghijklmnop";
  const summary = summarizePublishOutcome(
    { status: "active", external_listing_id: "ebay-abcdefghijkl" },
    { marketplace: "ebay", label: "eBay", listingId },
  );
  assert.equal(summary.type, "warning");
  assert.match(summary.message, /isn't connected/);
});

test("summarizePublishOutcome celebrates a real live publish with the external id", () => {
  assert.deepEqual(
    summarizePublishOutcome(
      { status: "active", external_listing_id: "1102938475" },
      { marketplace: "ebay", label: "eBay", listingId: "abcdefghijklmnop" },
    ),
    { type: "success", message: "Published to eBay (#1102938475)" },
  );
});

test("summarizePublishOutcome handles unknown statuses and missing channels", () => {
  assert.deepEqual(
    summarizePublishOutcome(
      { status: "pending" },
      { marketplace: "ebay", label: "eBay", listingId: "x" },
    ),
    { type: "info", message: "eBay publish status: pending" },
  );
  assert.equal(
    summarizePublishOutcome(null, { marketplace: "ebay", label: "eBay", listingId: "x" }).type,
    "error",
  );
});

test("applyChannelToListing maps snake_case channel rows onto the local listing", () => {
  const listing = { id: "l1", platform: "ebay", startPrice: 10 };
  assert.deepEqual(
    applyChannelToListing(listing, {
      status: "active",
      external_listing_id: "123",
      last_sync_at: "2026-07-08 12:00:00",
    }),
    {
      id: "l1",
      platform: "ebay",
      startPrice: 10,
      publishStatus: "active",
      publishError: null,
      status: "active",
      externalListingId: "123",
      lastSyncAt: "2026-07-08 12:00:00",
    },
  );
});

test("scan to eBay saves and opens the exact review without sending an unchecked publish", async () => {
  const listing = { id: "draft-7", platform: "ebay", status: "draft" };
  const calls = [];
  const actions = {
    listing,
    listingsAPI: { create: async (row) => { calls.push(["save", row]); return row; } },
    marketplacesAPI: { publish: async () => assert.fail("No marketplace create is allowed from Scan") },
    hydrate: (row) => calls.push(["hydrate", row]), navigate: (target) => calls.push(["navigate", target]),
  };
  await saveScanDraft(actions);
  assert.deepEqual(calls, [["save", listing], ["hydrate", listing], ["navigate", { view: "sales", focus: { type: "listing", id: listing.id } }]]);
  calls.length = 0;
  actions.listingsAPI.create = async () => { throw new Error("lost response"); };
  await assert.rejects(saveScanDraft(actions), /lost response/);
  assert.deepEqual(calls, []);
});
test("a failed scan save leaves the editor available for retry and clears once after success", async () => {
  let clears = 0;
  const reset = () => clears++;
  await finishScanSave(async () => null, reset);
  await assert.rejects(finishScanSave(async () => { throw new Error("storage"); }, reset), /storage/);
  assert.equal(clears, 0);
  await finishScanSave(async () => ({ id: "one" }), reset);
  assert.equal(clears, 1);
});
test("a partner handoff queues only after creating the draft", async () => {
  const calls = [];
  await saveScanDraft({
    listing: { id: "one", platform: "comc" },
    listingsAPI: { create: async (row) => { calls.push(row.id); return row; } },
    marketplacesAPI: { publish: async (data) => { calls.push(data); return { status: "handoff_ready" }; } },
    hydrate() {},
  });
  assert.deepEqual(calls, ["one", { listingId: "one", marketplace: "comc" }]);
});
