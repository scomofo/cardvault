// Group drafts are deliberately separate from single-card marketplace listings.
// The reservation belongs to a physical copy and survives restarts.
export function createIntakeTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_batches (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, snapshot TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grouped_drafts (
      id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('lot','quantity')),
      title TEXT NOT NULL, description TEXT NOT NULL, price REAL NOT NULL, shipping REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), released_at TEXT
    );
    CREATE TABLE IF NOT EXISTS grouped_draft_items (
      draft_id TEXT NOT NULL REFERENCES grouped_drafts(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL UNIQUE REFERENCES user_items(id) ON DELETE RESTRICT,
      position INTEGER NOT NULL, PRIMARY KEY (draft_id, position)
    );

    CREATE TABLE IF NOT EXISTS group_sales (
      order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
      draft_id TEXT NOT NULL REFERENCES grouped_drafts(id) ON DELETE RESTRICT,
      request_json TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS grouped_card_status BEFORE UPDATE ON user_items
      WHEN EXISTS (SELECT 1 FROM grouped_draft_items WHERE item_id=OLD.id) AND (
        NEW.status IS NOT 'inventory' OR NEW.sale_status IS 'sold' OR NEW.listing_status IS NOT 'group_draft'
        OR NEW.name IS NOT OLD.name OR NEW.card_set IS NOT OLD.card_set OR NEW.card_number IS NOT OLD.card_number
        OR NEW.year IS NOT OLD.year OR NEW.condition IS NOT OLD.condition OR NEW.condition_known IS NOT OLD.condition_known
        OR NEW.parallel IS NOT OLD.parallel OR NEW.grade IS NOT OLD.grade OR NEW.serial_number IS NOT OLD.serial_number
        OR NEW.grading_company IS NOT OLD.grading_company OR NEW.cert_number IS NOT OLD.cert_number
        OR NEW.sport IS NOT OLD.sport OR NEW.manufacturer IS NOT OLD.manufacturer OR NEW.team IS NOT OLD.team
        OR NEW.rarity IS NOT OLD.rarity OR NEW.type IS NOT OLD.type
        OR NEW.front_img_id IS NOT OLD.front_img_id OR NEW.back_img_id IS NOT OLD.back_img_id)
      BEGIN SELECT RAISE(ABORT, 'Release the group draft in Batch before changing this copy.'); END;
  `);
  // All listing and sale writers, including automation, must respect the hold.
  for (const table of ["listings", "sales", "orders", "ebay_order_lines"]) {
    const column = ["orders", "ebay_order_lines"].includes(table) ? "item_id" : "card_id";
    for (const event of ["INSERT", "UPDATE"]) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS grouped_${table}_${event} BEFORE ${event} ON ${table}
          WHEN ${table === "listings" ? "NEW.status IS NOT 'ended' AND" : ""}
            EXISTS (SELECT 1 FROM grouped_draft_items WHERE item_id=NEW.${column})
          BEGIN SELECT RAISE(ABORT, 'This copy belongs to a group draft. Release it in Batch first.'); END;
      `);
    }
  }
}
