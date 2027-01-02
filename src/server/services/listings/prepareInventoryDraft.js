import { get, run, runInImmediateTransaction } from "../../database.js";
import { ITEM_FIELD_MAP, LISTING_FIELD_MAP } from "../../mappers/fieldMaps.js";
import { toCamel } from "../../mappers/recordMappers.js";
import { buildDraftContent, gradedCard, ungradedCardCondition } from "../../../lib/listingContent.js";
import { catalogStatus } from "../../../lib/valuation.js";

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
function amount(n, min) {
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= 1000000 && n === Math.round(n * 100) / 100;
}

// The Home review changes only the inspected condition. A full item upsert
// here could revert a second device's edits or bring back a deleted copy.
export function prepareInventoryDraft({ id, cardId, startPrice, shipping, condition, reviewed, updatedAt }) {
  const inspected = ungradedCardCondition(condition);
  if (reviewed !== true || typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(id) ||
      typeof cardId !== "string" || !cardId.trim() || !inspected || !amount(startPrice, 0.01) || !amount(shipping, 0)) {
    fail("Review the selected card, condition, price and shipping.", 400);
  }
  return runInImmediateTransaction(() => {
    const item = get("SELECT * FROM user_items WHERE id=?", [cardId]);
    if (!item) fail("Card no longer available. Refresh your collection.");
    const card = toCamel(item, ITEM_FIELD_MAP);
    if (catalogStatus(card) !== "inventory" || item.status !== "inventory" || !item.name?.trim() || gradedCard(item) ||
        item.listing_status === "group_draft" || get("SELECT 1 FROM ebay_order_lines WHERE item_id=?", [cardId]) ||
        get("SELECT 1 FROM sales WHERE card_id=?", [cardId])) fail("This card is no longer available for a raw card draft.");
    const prior = get("SELECT * FROM listings WHERE id=?", [id]);
    if (prior) {
      if (prior.card_id !== cardId || prior.status !== "draft" || prior.platform !== "ebay" ||
          prior.publish_status !== "draft" || prior.start_price !== startPrice || prior.shipping !== shipping ||
          item.condition !== inspected.value) fail("The saved draft has changed. Refresh and open it in Sales.");
      return { item: card, listing: toCamel(prior, LISTING_FIELD_MAP) };
    }
    if (item.updated_at !== updatedAt) fail("This card changed. Refresh and review its current details.");
    if (get("SELECT 1 FROM listings WHERE card_id=? AND status!='ended'", [cardId]) ||
        get(`SELECT 1 FROM listing_channels c JOIN listings l ON c.listing_id=l.id
             WHERE l.card_id=? AND c.status NOT IN ('ended','rejected')`, [cardId])) fail("This card already has a draft or marketplace activity. Check Sales.");
    const { listingTitle, listingDescription } = buildDraftContent({ ...card, condition: inspected.value, conditionKnown: true });
    run(`INSERT INTO listings(id,card_id,card_name,card_set,card_number,platform,format,listing_title,
      listing_description,start_price,shipping,quantity,status,publish_status)
      VALUES(?,?,?,?,?,'ebay','fixed',?,?,?,?,1,'draft','draft')`,
    [id, cardId, item.name, item.card_set, item.card_number, listingTitle, listingDescription, startPrice, shipping]);
    run(`UPDATE user_items SET condition=?, condition_known=1, listing_status='draft',
        updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?`, [inspected.value, cardId]);
    return {
      item: toCamel(get("SELECT * FROM user_items WHERE id=?", [cardId]), ITEM_FIELD_MAP),
      listing: toCamel(get("SELECT * FROM listings WHERE id=?", [id]), LISTING_FIELD_MAP),
    };
  });
}
