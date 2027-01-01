import { MarketplaceAdapter } from "./marketplaceAdapter.js";

export class ShopifyAdapter extends MarketplaceAdapter {
  constructor() {
    super("shopify");
  }

  // This integration exports CSV. It never receives a Shopify listing ID.
  async publish(listing) { return { ...(await super.publish(listing)), status: "draft" }; }
  async revise(listing) {
    if (listing.external_listing_id && listing.external_listing_id !== this.buildExternalId(listing.id)) {
      throw new Error("Revise this Shopify listing in Shopify. CardVault supports CSV export only.");
    }
    return this.publish(listing);
  }

  async end(listing) {
    if (listing.external_listing_id && listing.external_listing_id !== this.buildExternalId(listing.id)) {
      throw new Error("End this listing in Shopify and verify its status there.");
    }
    return super.end(listing);
  }

  async sync(listing) {
    const result = await super.sync(listing);
    const status = listing.channel_status || listing.channelStatus || "draft";
    // Keep pre-existing, independently recorded IDs. CSV is no evidence of
    // a new listing, an updated price or a sale.
    if (result.externalListingId !== this.buildExternalId(listing.id)) return { ...result, status };
    return { ...result, status: ["ended", "sold"].includes(status) ? status : "draft" };
  }

  mapForExport(listing) {
    const mapped = super.mapForExport(listing);
    return {
      Handle: (mapped.title || "card")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, ""),
      Title: mapped.title,
      Body: mapped.description,
      Price: mapped.price,
      Type: "Sports Card",
      Published: "TRUE",
      InventoryQty: mapped.quantity,
    };
  }
}
