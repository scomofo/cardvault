export function createSellerTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ebay_order_feed (
      account_key TEXT PRIMARY KEY,
      cursor TEXT, last_success TEXT, last_error TEXT, summary TEXT
    );
    CREATE TABLE IF NOT EXISTS ebay_unmatched_orders (
      account_key TEXT NOT NULL, external_id TEXT NOT NULL, seen_at TEXT NOT NULL,
      PRIMARY KEY(account_key, external_id)
    );
    CREATE TABLE IF NOT EXISTS ebay_parcels (
      order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      account_key TEXT NOT NULL, lines TEXT NOT NULL, modified_at TEXT,
      upload_state TEXT, claim_time INTEGER, confirmation TEXT
    );
    CREATE TABLE IF NOT EXISTS manual_sale_receipts (
      order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      original_fees REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS seller_settlements (
      order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      gross REAL NOT NULL, refund REAL NOT NULL, payout REAL, fees REAL,
      return_status TEXT, source TEXT NOT NULL, revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS seller_restocks (
      sale_id TEXT PRIMARY KEY REFERENCES sales(id) ON DELETE RESTRICT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
      previous_item_id TEXT NOT NULL UNIQUE,
      new_item_id TEXT NOT NULL UNIQUE,
      storage_location TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_seller_restocks_order ON seller_restocks(order_id);
    CREATE TABLE IF NOT EXISTS seller_adjustments (
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(order_id, revision)
    );
    CREATE INDEX IF NOT EXISTS idx_channels_external ON listing_channels(marketplace,external_listing_id);
    CREATE INDEX IF NOT EXISTS idx_orders_external ON orders(platform,external_order_id);

    UPDATE listing_channels SET status='draft'
      WHERE marketplace IN ('ebay','shopify') AND status IN ('active','revised')
      AND external_listing_id=marketplace || '-' || substr(listing_id,1,12);
    UPDATE listings SET status='draft',publish_status='draft'
      WHERE status IN ('active','revised') AND publish_status IN ('active','revised')
      AND EXISTS(SELECT 1 FROM listing_channels c WHERE c.listing_id=listings.id
        AND c.status='draft' AND c.external_listing_id=c.marketplace || '-' || substr(listings.id,1,12))
      AND NOT EXISTS(SELECT 1 FROM listing_channels c WHERE c.listing_id=listings.id AND c.status!='draft');
    UPDATE user_items SET status='inventory', listing_status='draft'
      WHERE status='listed' AND sale_status!='sold' AND listed_on IN ('[]','')
      AND EXISTS(SELECT 1 FROM listings l JOIN listing_channels c ON c.listing_id=l.id
        WHERE l.card_id=user_items.id AND l.status='draft' AND c.marketplace IN ('ebay','shopify')
        AND c.status='draft' AND c.external_listing_id=c.marketplace || '-' || substr(l.id,1,12))
      AND NOT EXISTS(SELECT 1 FROM listings l WHERE l.card_id=user_items.id AND l.status IN ('active','revised','sold'));
  `);
}
