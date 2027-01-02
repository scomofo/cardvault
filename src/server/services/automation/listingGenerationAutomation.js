import { gradedCard, inspectedCondition } from "../../../lib/listingContent.js";
import { get, run } from "../../database.js";
import { generateListingDrafts } from "../listings/listingGenerator.js";

function buildShippingProfile(item, destinationCountry = "CA") {
  const isCanada = destinationCountry === "CA";
  return {
    originCountry: "CA",
    destinationCountry,
    service: isCanada ? "Canada Post Tracked Packet" : "Canada Post Tracked Packet USA",
    cost: isCanada ? 4.99 : 8.99,
    combinedShipping: true,
    returnPolicy: "30 day returns accepted",
  };
}

/**
 * Auto-generate listing drafts for eligible inventory items.
 * @param {{ itemIds?: string[], platform?: string }} [options]
 * @returns {object[]}
 */
export function automateListingGeneration({
  itemIds,
  platform = "ebay",
  pricingStrategy = "market",
  format = "fixed",
} = {}) {
  const result = generateListingDrafts({ itemIds, platform, pricingStrategy, format });

  const drafts = result.drafts.map((draft) => {
    const item = get(`SELECT * FROM user_items WHERE id = ?`, [draft.card_id]);
    const imageCount = Number(Boolean(item?.front_img_id)) + Number(Boolean(item?.back_img_id));
    const shippingProfile = buildShippingProfile(item);
    const hasCondition = item?.condition_known === 1 && Boolean(inspectedCondition(item));
    const ready =
      Boolean(draft.listing_title) &&
      Number(draft.start_price || 0) > 0 &&
      hasCondition &&
      imageCount === 2 && item.front_img_id !== item.back_img_id &&
      (platform !== "ebay" || (item.type === "sports" && !gradedCard(item))) &&
      Boolean(draft.category_path) &&
      Boolean(shippingProfile.service);

    run(
      `UPDATE listings
       SET shipping_profile = ?,
           image_count = ?,
           automation_state = ?,
           status = ?
       WHERE id = ?`,
      [
        JSON.stringify(shippingProfile),
        imageCount,
        ready ? "publish_ready" : "draft_ready",
        ready ? "ready" : "draft",
        draft.id,
      ],
    );

    return get(`SELECT * FROM listings WHERE id = ?`, [draft.id]);
  });

  return {
    batchId: result.batchId,
    drafts,
    summary: {
      publishReady: drafts.filter((draft) => draft.automation_state === "publish_ready").length,
      draftOnly: drafts.filter((draft) => draft.automation_state !== "publish_ready").length,
    },
  };
}
