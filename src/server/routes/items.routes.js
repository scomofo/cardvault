import { all, get, getDB, run, runInImmediateTransaction } from "../database.js";
import { ITEM_FIELD_MAP } from "../mappers/fieldMaps.js";
import {
  json,
  toCamel,
  toCamelArray,
  toSnake,
} from "../mappers/recordMappers.js";
import { validateItemPayload } from "../validation/writeValidators.js";
import { getPricingForItem } from "../services/pricing/pricingService.js";
import { uid } from "./shared.js";

function collectionFields(body, creating = false) {
  const flag = (value, field) => {
    if (value == null) return null;
    if (![0, 1, true, false].includes(value)) throw new Error(`Invalid ${field}`);
    return Number(value);
  };
  return [body.grade, body.grading_company, body.serial_number, body.cert_number,
    flag(body.cost_basis_known ?? (creating ? body.price_estimate?.costBasisKnown ??
      (body.cost_basis != null && body.cost_basis !== "") : null), "cost basis flag"),
    flag(body.condition_known ?? (creating ? Boolean(body.condition) : null), "condition flag")];
}

// Shared by PUT /api/items/:id and the POST upsert path. `body` is the merged
// snake_case row ({ ...existing, ...updates }).
function updateItemRow(id, body, existing) {
  // Only the sale / marketplace lifecycle may reopen a sold card. A delayed
  // edit from a second device must not erase proceeds or undo fulfillment.
  if (existing.status === "sold" || existing.sale_status === "sold") {
    for (const key of ["status", "listing_status", "sale_status", "sold_at", "profit_realized", "listed_on"]) {
      body[key] = existing[key];
    }
  }
  run(
    `UPDATE user_items SET
      parallel_id=?, intake_batch_id=?, purchase_id=?, name=?, player_name=?,
      manufacturer=?, sport=?, team=?, card_set=?, year=?, card_number=?, type=?,
      rarity=?, condition=?, parallel=?, binder=?, storage_location=?,
      cost_basis=?, acquisition_date=?, acquisition_source=?, status=?,
      listing_status=?, sale_status=?, listed_on=?, front_img_id=?, back_img_id=?,
      front_img_phash=?, price_estimate=?, price_history=?, market_price=?, suggested_listing_price=?,
      min_acceptable_price=?, last_comp_price=?, average_comp_price=?,
      psa9_price=?, psa10_price=?, profit_realized=?, sold_at=?, notes=?,
      centering=?, corners=?, edges=?, surface=?, projected_grade=?,
      grading_candidate=?, grading_decision=?, vault_status=?, condition_report=?,
      cv_centering_lr=?, cv_centering_tb=?, cv_centering_score=?, cv_processed=?,
      ebay_centering=?, ebay_corner_sharpness=?, ebay_edge_chipping=?,
      grade=?, grading_company=?, serial_number=?, cert_number=?, cost_basis_known=?, condition_known=?,
      updated_at=strftime('%Y-%m-%d %H:%M:%f','now')
     WHERE id=?`,
    [
      body.parallel_id,
      body.intake_batch_id,
      body.purchase_id,
      body.name,
      body.player_name,
      body.manufacturer,
      body.sport,
      body.team,
      body.card_set,
      body.year,
      body.card_number,
      body.type,
      body.rarity,
      body.condition,
      body.parallel,
      body.binder,
      body.storage_location,
      body.cost_basis ?? 0,
      body.acquisition_date,
      body.acquisition_source,
      body.status,
      body.listing_status,
      body.sale_status,
      json(body.listed_on),
      body.front_img_id,
      body.back_img_id,
      body.front_img_phash,
      json(body.price_estimate),
      json(body.price_history),
      body.market_price,
      body.suggested_listing_price,
      body.min_acceptable_price,
      body.last_comp_price,
      body.average_comp_price,
      body.psa9_price,
      body.psa10_price,
      body.profit_realized,
      body.sold_at,
      body.notes,
      body.centering,
      body.corners,
      body.edges,
      body.surface,
      body.projected_grade,
      body.grading_candidate,
      body.grading_decision,
      body.vault_status,
      body.condition_report,
      body.cv_centering_lr,
      body.cv_centering_tb,
      body.cv_centering_score,
      body.cv_processed,
      body.ebay_centering,
      body.ebay_corner_sharpness,
      body.ebay_edge_chipping,
      ...collectionFields(body),
      id,
    ],
  );
}

export function registerItemRoutes(app) {
  getDB().exec(`
    CREATE TABLE IF NOT EXISTS inventory_revision (id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
    INSERT OR IGNORE INTO inventory_revision VALUES (1,0);
    CREATE INDEX IF NOT EXISTS inventory_created ON user_items(created_at);
    ${["INSERT", "DELETE", "UPDATE"].map((action) => `
      CREATE TRIGGER IF NOT EXISTS inventory_change_${action} AFTER ${action} ON user_items
      BEGIN UPDATE inventory_revision SET value=value+1 WHERE id=1; END;
    `).join("")}
  `);
  app.get("/api/items", (req, res) => {
    try {
      const { status, binder, search, sort } = req.query;
      let sql = "SELECT * FROM user_items WHERE 1=1";
      const params = [];

      if (status) {
        sql += " AND status = ?";
        params.push(status);
      }
      if (binder) {
        sql += " AND binder = ?";
        params.push(binder);
      }
      if (search) {
        const fields = ["name", "player_name", "card_set", "card_number", "year", "binder", "storage_location",
          "parallel", "grading_company", "grade", "cert_number", "serial_number", "team", "sport", "manufacturer"];
        for (const token of String(search).trim().split(/\s+/).slice(0, 16)) {
          sql += " AND (" + fields.map((column) => column + " LIKE ?").join(" OR ") + ")";
          const term = `%${token.replace(/^#/, "")}%`;
          params.push(...fields.map(() => term));
        }
      }

      const sortMap = {
        name: "name ASC",
        newest: "created_at DESC",
        oldest: "created_at ASC",
        value: "cost_basis DESC",
      };
      const order = Object.hasOwn(sortMap, sort) ? sortMap[sort] : "created_at DESC";
      res.vary("X-CardVault-Page");
      if (req.get("X-CardVault-Page") === "1") {
        const offset = Number(req.query.offset ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) return res.status(400).json({ error: "Invalid inventory page" });
        const page = getDB().transaction(() => {
          const revision = get("SELECT value FROM inventory_revision WHERE id=1").value;
          if (offset && Number(req.query.revision) !== revision) return null;
          const total = get(`SELECT COUNT(*) AS n FROM (${sql})`, params).n;
          const rows = all(`${sql} ORDER BY ${order}, rowid DESC LIMIT 2000 OFFSET ?`, [...params, offset]);
          return { revision, offset, total, items: toCamelArray(rows, ITEM_FIELD_MAP) };
        })();
        if (!page) return res.status(409).json({ error: "Inventory changed while loading. Refresh again." });
        return res.json(page);
      }
      sql += ` ORDER BY ${order}`;

      res.json(toCamelArray(all(sql, params), ITEM_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/items/:id/pricing", (req, res) => {
    const { latest, comps, recommendations } = getPricingForItem(req.params.id);
    res.json({ latest, comps, recommendations });
  });

  app.get("/api/items/:id", (req, res) => {
    try {
      const row = get("SELECT * FROM user_items WHERE id = ?", [req.params.id]);
      if (!row) return res.status(404).json({ error: "Item not found" });
      res.json(toCamel(row, ITEM_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/items", validateItemPayload, (req, res) => {
    try {
      const body = toSnake(req.body);
      // Upsert: the client sync engine retries creates after partial failures and
      // the scan flow creates items directly before the debounced sync runs, so a
      // re-POST of an existing id must update instead of violating the primary key.
      const existing = body.id
        ? get("SELECT * FROM user_items WHERE id = ?", [body.id])
        : null;
      if (existing) {
        const merged = { ...existing, ...body };
        // A create-retry must not blank coerced defaults or revert a
        // server-managed sale (marketplace sync marks items sold).
        merged.type = body.type || existing.type;
        merged.condition = body.condition || existing.condition;
        merged.status = existing.status === "sold" ? "sold" : body.status || existing.status;
        updateItemRow(existing.id, merged, existing);
        return res.json(
          toCamel(get("SELECT * FROM user_items WHERE id = ?", [existing.id]), ITEM_FIELD_MAP),
        );
      }
      const id = body.id || uid();
      const values = [
        id,
        body.parallel_id || null,
        body.intake_batch_id || null,
        body.purchase_id || null,
        body.name,
        body.player_name,
        body.manufacturer,
        body.sport,
        body.team,
        body.card_set,
        body.year,
        body.card_number,
        body.type || "sports",
        body.rarity,
        body.condition || "near_mint",
        body.parallel,
        body.binder,
        body.storage_location,
        body.cost_basis ?? 0,
        body.acquisition_date,
        body.acquisition_source,
        body.status || "inventory",
        body.listing_status || "not_listed",
        body.sale_status || "available",
        json(body.listed_on),
        body.front_img_id,
        body.back_img_id,
        body.front_img_phash,
        json(body.price_estimate ?? (Number(body.market_price) > 0 ? { mid: Number(body.market_price), evidence: "imported" } : null)),
        json(body.price_history),
        body.market_price ?? 0,
        body.suggested_listing_price ?? 0,
        body.min_acceptable_price ?? 0,
        body.last_comp_price ?? 0,
        body.average_comp_price ?? 0,
        body.psa9_price ?? 0,
        body.psa10_price ?? 0,
        body.profit_realized ?? 0,
        body.sold_at || null,
        body.notes,
        body.centering || null,
        body.corners || null,
        body.edges || null,
        body.surface || null,
        body.projected_grade || null,
        body.grading_candidate || 0,
        body.grading_decision || null,
        body.vault_status || null,
        body.condition_report || null,
        body.cv_centering_lr || null,
        body.cv_centering_tb || null,
        body.cv_centering_score || null,
        body.cv_processed || 0,
        body.ebay_centering || null,
        body.ebay_corner_sharpness || null,
        body.ebay_edge_chipping || null,
        ...collectionFields(body, true),
      ];
      const placeholders = values.map(() => "?").join(",");
      run(
        `INSERT INTO user_items
         (id, parallel_id, intake_batch_id, purchase_id, name, player_name,
         manufacturer, sport, team, card_set, year, card_number, type, rarity,
          condition, parallel, binder, storage_location, cost_basis, acquisition_date,
          acquisition_source, status, listing_status, sale_status, listed_on,
          front_img_id, back_img_id, front_img_phash, price_estimate, price_history, market_price,
          suggested_listing_price, min_acceptable_price, last_comp_price,
          average_comp_price, psa9_price, psa10_price, profit_realized, sold_at,
          notes, centering, corners, edges, surface, projected_grade,
          grading_candidate, grading_decision, vault_status, condition_report, cv_centering_lr,
          cv_centering_tb, cv_centering_score, cv_processed, ebay_centering,
          ebay_corner_sharpness, ebay_edge_chipping, grade, grading_company, serial_number, cert_number, cost_basis_known, condition_known)
         VALUES (${placeholders})`,
        values,
      );
      res
        .status(201)
        .json(toCamel(get("SELECT * FROM user_items WHERE id = ?", [id]), ITEM_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/items/:id", validateItemPayload, (req, res) => {
    try {
      const existing = get("SELECT * FROM user_items WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Item not found" });

      if (req.body.expectedUpdatedAt && req.body.expectedUpdatedAt !== existing.updated_at) {
        return res.status(409).json({ error: "This card changed on another device. Reload and review it before saving." });
      }
      const body = { ...existing, ...toSnake(req.body) };
      updateItemRow(req.params.id, body, existing);
      res.json(
        toCamel(get("SELECT * FROM user_items WHERE id = ?", [req.params.id]), ITEM_FIELD_MAP),
      );
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/items/:id", (req, res) => {
    try {
      const { id } = req.params;
      // Closed local sales retain their history through ON DELETE SET NULL.
      // Keep live inventory and all copies needed for fulfillment attached.
      const result = runInImmediateTransaction(() => {
        const busy = get(`SELECT 1 FROM user_items AS item WHERE item.id = ? AND (
          item.listing_status = 'group_draft'
          OR EXISTS (SELECT 1 FROM grouped_draft_items WHERE item_id=item.id)
          OR ((item.status IN ('listed','active') OR item.listing_status IN ('listed','active'))
            AND item.sale_status IS NOT 'sold')
          OR EXISTS (SELECT 1 FROM listings l WHERE l.card_id=item.id AND (
            (l.status NOT IN ('ended','sold') AND
              (item.sale_status IS NOT 'sold' OR l.external_listing_id IS NOT NULL
                OR l.publish_status IN ('publishing','needs_review')))
            OR EXISTS (SELECT 1 FROM listing_channels c WHERE c.listing_id=l.id
              AND c.status NOT IN ('sold','ended','cancelled'))))
          OR EXISTS (SELECT 1 FROM orders o WHERE (o.item_id=item.id
              OR o.id IN (SELECT order_id FROM ebay_order_lines WHERE item_id=item.id)
              OR o.id IN (SELECT order_id FROM sales WHERE card_id=item.id)
              OR o.sale_id IN (SELECT id FROM sales WHERE card_id=item.id))
            AND (o.external_order_id IS NOT NULL OR (o.payment_status NOT IN ('cancelled','refunded')
              AND (o.payment_status!='paid' OR o.fulfillment_status NOT IN ('shipped','delivered','completed')))))
        )`, [id]);
        return busy ? null : run("DELETE FROM user_items WHERE id = ?", [id]);
      });
      if (!result) return res.status(409).json({ error: "This copy is linked to a listing, reservation, marketplace order or unfinished sale." });
      if (result.changes === 0) return res.status(404).json({ error: "Item not found" });
      res.json({ deleted: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/items/bulk-edit", (req, res) => {
    const { items, patch } = req.body || {};
    if (!Array.isArray(items) || !items.length || items.length > 100 ||
        items.some((row) => !row?.id || typeof row.id !== "string") ||
        new Set(items.map((row) => row.id)).size !== items.length) {
      return res.status(400).json({ error: "Select 1 to 100 distinct copies." });
    }
    const allowed = new Set(["storageLocation", "binder", "acquisitionDate", "acquisitionSource", "costBasis", "costBasisKnown"]);
    if (!patch || !Object.keys(patch).length ||
        Object.entries(patch).some(([key, value]) => !allowed.has(key) ||
          (key === "costBasis" ? !Number.isFinite(value) || value < 0 || value > 1000000 :
            key === "costBasisKnown" ? value !== true : typeof value !== "string" || !value.trim() || value.length > 500)) ||
        ("costBasis" in patch) !== ("costBasisKnown" in patch)) {
      return res.status(400).json({ error: "Supply storage or acquisition details only." });
    }
    try {
      const changes = toSnake(patch);
      const records = runInImmediateTransaction(() => items.map(({ id, updatedAt }) => {
        const existing = get("SELECT * FROM user_items WHERE id=?", [id]);
        if (!existing || existing.status === "sold" || existing.sale_status === "sold" || existing.sold_at ||
            !updatedAt || updatedAt !== existing.updated_at) {
          throw new Error("A selected card was sold, removed or changed. Reload and check your selection. Nothing was changed.");
        }
        updateItemRow(id, { ...existing, ...changes }, existing);
        return toCamel(get("SELECT * FROM user_items WHERE id=?", [id]), ITEM_FIELD_MAP);
      }));
      res.json(records);
    } catch (error) {
      res.status(409).json({ error: error.message });
    }
  });

  app.post("/api/items/bulk", (req, res) => {
    try {
      const { items } = req.body;
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "items array required" });
      }
      if (items.length > 200) {
        return res.status(400).json({ error: "max 200 items per bulk request" });
      }
      for (const raw of items) {
        if (!raw.name && !raw.card_name) {
          return res.status(400).json({ error: "name required for each item" });
        }
      }
      const created = runInImmediateTransaction(() => items.map((raw) => {
        const body = toSnake(raw);
        const id = body.id || uid();
        const values = [
          id,
          body.parallel_id || null,
          body.intake_batch_id || null,
          body.purchase_id || null,
          body.name,
          body.player_name,
          body.manufacturer,
          body.sport,
          body.team,
          body.card_set,
          body.year,
          body.card_number,
          body.type || "sports",
          body.rarity,
          body.condition || "near_mint",
          body.parallel,
          body.binder,
          body.storage_location,
          body.cost_basis ?? 0,
          body.acquisition_date,
          body.acquisition_source,
          body.status || "inventory",
          body.listing_status || "not_listed",
          body.sale_status || "available",
          json(body.listed_on),
          body.front_img_id,
          body.back_img_id,
          body.front_img_phash,
          json(body.price_estimate ?? (Number(body.market_price) > 0 ? { mid: Number(body.market_price), evidence: "imported" } : null)),
          json(body.price_history),
          body.market_price ?? 0,
          body.suggested_listing_price ?? 0,
          body.min_acceptable_price ?? 0,
          body.last_comp_price ?? 0,
          body.average_comp_price ?? 0,
          body.psa9_price ?? 0,
          body.psa10_price ?? 0,
          body.profit_realized ?? 0,
          body.sold_at || null,
          body.notes,
          body.centering || null,
          body.corners || null,
          body.edges || null,
          body.surface || null,
          body.projected_grade || null,
          body.grading_candidate || 0,
          body.grading_decision || null,
          body.vault_status || null,
          body.condition_report || null,
          body.cv_centering_lr || null,
          body.cv_centering_tb || null,
          body.cv_centering_score || null,
          body.cv_processed || 0,
          body.ebay_centering || null,
          body.ebay_corner_sharpness || null,
          body.ebay_edge_chipping || null,
          ...collectionFields(body, true),
        ];
        const placeholders = values.map(() => "?").join(",");
        run(
          `INSERT INTO user_items
           (id, parallel_id, intake_batch_id, purchase_id, name, player_name,
           manufacturer, sport, team, card_set, year, card_number, type, rarity,
            condition, parallel, binder, storage_location, cost_basis, acquisition_date,
            acquisition_source, status, listing_status, sale_status, listed_on,
            front_img_id, back_img_id, front_img_phash, price_estimate, price_history, market_price,
            suggested_listing_price, min_acceptable_price, last_comp_price,
            average_comp_price, psa9_price, psa10_price, profit_realized, sold_at,
            notes, centering, corners, edges, surface, projected_grade,
            grading_candidate, grading_decision, vault_status, condition_report, cv_centering_lr,
            cv_centering_tb, cv_centering_score, cv_processed, ebay_centering,
            ebay_corner_sharpness, ebay_edge_chipping, grade, grading_company, serial_number, cert_number, cost_basis_known, condition_known)
           VALUES (${placeholders})`,
          values,
        );
        return toCamel(get("SELECT * FROM user_items WHERE id = ?", [id]), ITEM_FIELD_MAP);
      }));
      res.status(201).json({ created, count: created.length });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
