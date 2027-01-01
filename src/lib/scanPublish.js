// Glue between the scan workflow and the marketplace publish pipeline.
// Pure/DI-style so it can be unit tested without a DOM or a running server.

const MARKETPLACE_LABELS = {
  ebay: "eBay",
  comc: "COMC",
  consignment: "Consignment",
};

const HANDOFF_MARKETPLACES = new Set(["comc", "consignment"]);

// An eBay connection never authorizes creating an unchecked listing.
export function getPublishTarget(platform, { useServer = false } = {}) {
  if (!useServer) return null;
  if (platform === "ebay") return { marketplace: "ebay", label: "eBay", mode: "review" };
  if (HANDOFF_MARKETPLACES.has(platform)) {
    return { marketplace: platform, label: MARKETPLACE_LABELS[platform], mode: "handoff" };
  }
  return null;
}

// The server's stub adapters mint external ids as `${marketplace}-${listingId.slice(0, 12)}`.
// A matching id means the adapter fell back to the stub and nothing reached the marketplace.
export function isStubChannel(channel, { marketplace, listingId }) {
  const externalId = channel?.externalListingId || channel?.external_listing_id;
  return Boolean(channel?.stub || channel?.payload?.stub)
    || externalId === `${marketplace}-${String(listingId).slice(0, 12)}`;
}

// Translate a raw listing_channels row (snake_case) into a { type, message }
// toast summary, mirroring salesViewState's summarize* helpers.
export function summarizePublishOutcome(channel, { marketplace, label, listingId }) {
  if (!channel?.status) {
    return { type: "error", message: `No publish result returned from ${label}` };
  }
  const status = String(channel.status).toLowerCase();
  if (marketplace === "shopify" && status === "draft") return { type: "info", message: "Shopify draft prepared for CSV export. No live listing was created." };
  if (isStubChannel(channel, { marketplace, listingId })) return { type: "warning", message: `Listing saved, but ${label} isn't connected — nothing was pushed live. Connect ${label} in Settings, then publish from Sales.` };
  if (["publish_unknown", "needs_review", "publishing", "failed", "handoff_exception"].includes(status)) {
    return { type: "warning", message: `${label}: ${status.replace(/_/g, " ")} — review the marketplace before retrying.` };
  }
  if (status.startsWith("handoff")) {
    return {
      type: "success",
      message: `Queued for ${label} handoff — review and submit it from the Sales tab`,
    };
  }
  if (status === "active" || status === "revised") {
    if (isStubChannel(channel, { marketplace, listingId })) {
      return {
        type: "warning",
        message: `Listing saved, but ${label} isn't connected — nothing was pushed live. Connect ${label} in Settings, then publish from Sales.`,
      };
    }
    const externalId = channel.externalListingId || channel.external_listing_id;
    if (!externalId) return { type: "warning", message: `${label} did not return a listing ID — publication is unconfirmed. Review before retrying.` };
    return { type: "success", message: `Published to ${label} (#${externalId})` };
  }
  return { type: "info", message: `${label} publish status: ${channel.status}` };
}

export function listingLifecycle(listing) {
  const status = String(listing.publishStatus || listing.publish_status || "").toLowerCase();
  const externalId = listing.externalListingId || listing.external_listing_id;
  const stub = isStubChannel(listing, { marketplace: listing.platform || listing.marketplace, listingId: listing.id || listing.listing_id });
  if (["sold", "ended"].includes(listing.status)) return listing.status;
  if (["publish_unknown", "needs_review", "failed", "handoff_exception"].includes(status)) return "needs_review";
  if (status === "publishing") return "publishing";
  if (status.startsWith("handoff")) return "handoff";
  if (externalId && !stub && ["active", "revised"].includes(status)) return "live";
  return "draft";
}

// A local draft only becomes active after a real, non-stub ID is returned.
export function applyChannelToListing(listing, channel) {
  const updated = {
    ...listing,
    publishStatus: channel.status,
    publishError: channel.publishError || channel.publish_error || null,
    externalListingId: channel.externalListingId || channel.external_listing_id || null,
    lastSyncAt: channel.lastSyncAt || channel.last_sync_at,
  };
  const lifecycle = listingLifecycle(updated);
  if (["sold", "ended"].includes(channel.status)) updated.status = channel.status;
  else if (!["sold", "ended"].includes(listing.status)) updated.status = ["live", "handoff"].includes(lifecycle) ? "active" : "draft";
  return updated;
}

// A failed save must retain the editor, photos and stable IDs for retry.
export async function finishScanSave(save, reset) {
  const saved = await save();
  if (saved) reset();
  return saved;
}

// The card is already saved. Save the listing exactly once. Only a partner
// handoff can be queued here. All real eBay creates require reviewed content.
export async function saveScanDraft({ listing, listingsAPI, marketplacesAPI, hydrate, navigate }) {
  const saved = await listingsAPI.create(listing);
  hydrate(saved);
  const target = getPublishTarget(saved.platform, { useServer: true });
  if (target?.mode === "handoff" && listingLifecycle(saved) === "draft") {
    const channel = await marketplacesAPI.publish({ listingId: saved.id, marketplace: target.marketplace });
    hydrate(applyChannelToListing(saved, channel));
    return summarizePublishOutcome(channel, { ...target, listingId: saved.id });
  }
  if (target?.mode === "review") {
    navigate?.({ view: "sales", focus: { type: "listing", id: saved.id } });
    return { type: "info", message: "Saved to Sales. Check and approve your eBay draft there." };
  }
  return { type: "info", message: "Tracking draft saved in Sales. Nothing has been published." };
}
