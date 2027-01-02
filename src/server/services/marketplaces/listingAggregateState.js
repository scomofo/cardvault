import { all, get, run } from "../../database.js";
import { syncItemState } from "../listingStateSync.js";

const ACTIVE_CHANNEL_STATUSES = new Set(["active", "revised"]);
const HANDOFF_CHANNEL_STATUSES = new Set([
  "handoff_ready",
  "handoff_exported",
  "handoff_submitted",
  "handoff_accepted",
  "handoff_settled",
  "handoff_exception",
]);

function deriveAggregateState(channels) {
  const statuses = channels
    .map((channel) => String(channel.status || "").toLowerCase())
    .filter(Boolean);

  if (statuses.includes("sold")) {
    return { status: "sold", publishStatus: "sold" };
  }

  if (statuses.some((status) => ACTIVE_CHANNEL_STATUSES.has(status))) {
    if (statuses.includes("active")) {
      return { status: "active", publishStatus: "active" };
    }
    if (statuses.includes("revised")) {
      return { status: "active", publishStatus: "revised" };
    }
    return { status: "active", publishStatus: "draft" };
  }

  if (statuses.includes("handoff_exception")) {
    return { status: "active", publishStatus: "handoff_exception" };
  }

  if (statuses.some((status) => HANDOFF_CHANNEL_STATUSES.has(status))) {
    const publishStatus = [
      "handoff_settled",
      "handoff_accepted",
      "handoff_submitted",
      "handoff_exported",
      "handoff_ready",
    ].find((status) => statuses.includes(status));
    return { status: "active", publishStatus };
  }

  if (statuses.includes("publish_unknown")) return { status: "draft", publishStatus: "publish_unknown" };
  if (statuses.includes("publishing")) return { status: "draft", publishStatus: "publishing" };
  if (statuses.includes("draft")) return { status: "draft", publishStatus: "draft" };

  if (statuses.includes("ended")) {
    return { status: "ended", publishStatus: "ended" };
  }

  return { status: "draft", publishStatus: "draft" };
}

export function refreshListingAggregateState(listingId, { syncedAt = null } = {}) {
  const listing = get(`SELECT * FROM listings WHERE id = ?`, [listingId]);
  if (!listing) {
    throw new Error("Listing not found");
  }

  const channels = all(
    `SELECT * FROM listing_channels WHERE listing_id = ? ORDER BY updated_at DESC, created_at DESC`,
    [listingId],
  );

  if (channels.length === 0) {
    return listing;
  }

  const primaryChannel = channels.find((channel) => channel.marketplace === listing.platform) || null;
  if (listing.status === "sold" || get("SELECT 1 FROM sales WHERE listing_id=?", [listingId])) return listing;
  const { status, publishStatus } = deriveAggregateState(channels.map((channel) =>
    ["active", "revised"].includes(channel.status) && channel.external_listing_id === `${channel.marketplace}-${listingId.slice(0, 12)}`
      ? { ...channel, status: "draft" } : channel));

  run(
    `UPDATE listings
     SET publish_status = ?,
         external_listing_id = ?,
         last_sync_at = COALESCE(?, last_sync_at),
         status = ?
     WHERE id = ?`,
    [
      publishStatus,
      primaryChannel?.external_listing_id || listing.external_listing_id || null,
      syncedAt,
      status,
      listingId,
    ],
  );

  syncItemState(listing.card_id);
  return get(`SELECT * FROM listings WHERE id = ?`, [listingId]);
}
