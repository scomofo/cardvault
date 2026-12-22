import { all } from "../database.js";
import { ORDER_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamelArray } from "../mappers/recordMappers.js";

// Manually entered tracking belongs to the sale until a shipment exists.
export function readOrders(orderId) {
  return toCamelArray(all(`
    SELECT
      orders.*,
      shipments.id AS shipment_id,
      COALESCE(shipments.tracking_number, sales.tracking_number) AS tracking_number,
      shipments.label_url,
      shipments.status AS shipment_status,
      shipments.label_status,
      user_items.name AS card_name,
      user_items.storage_location,
      shipments.carrier,
      shipments.service_level,
      shipments.shipped_at
    FROM orders
    LEFT JOIN sales ON sales.id = orders.sale_id
    LEFT JOIN user_items ON user_items.id = orders.item_id
    LEFT JOIN shipments
      ON shipments.id = (
        SELECT id
        FROM shipments
        WHERE order_id = orders.id
        ORDER BY created_at DESC, rowid DESC
        LIMIT 1
      )
    ${orderId ? "WHERE orders.id = ?" : ""}
    ORDER BY orders.sold_at DESC, orders.created_at DESC
  `, orderId ? [orderId] : []), ORDER_FIELD_MAP);
}
