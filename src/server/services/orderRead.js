import { all } from "../database.js";
import { ORDER_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamelArray } from "../mappers/recordMappers.js";

// Manually entered tracking belongs to the sale until a shipment exists.
export function readOrders(orderId) {
  const records = toCamelArray(all(`
    SELECT
      orders.*,
      p.upload_state AS ebayDispatch, p.confirmation AS ebayConfirmation,
      t.refund AS refundAmount, t.fees AS settledFees, t.payout AS settledPayout, t.return_status AS returnStatus,
      t.source AS settlementSource, COALESCE(t.revision,0) AS settlementRevision,
      (SELECT json_group_array(json_object('saleId',r.sale_id,'itemId',r.new_item_id,'location',r.storage_location))
         FROM seller_restocks r WHERE r.order_id=orders.id) AS restocked,
      shipments.id AS shipment_id,
      COALESCE(shipments.tracking_number, sales.tracking_number) AS tracking_number,
      shipments.label_url,
      shipments.status AS shipment_status,
      shipments.label_status,
      user_items.name AS card_name,
      user_items.storage_location,
      shipments.carrier,
      shipments.service_level,
      shipments.shipping_cost AS postagePaid,
      shipments.shipped_at
    FROM orders
    LEFT JOIN seller_settlements t ON t.order_id=orders.id
    LEFT JOIN ebay_parcels p ON p.order_id=orders.id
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
  return records.map((record) => ({ ...record, restocked: JSON.parse(record.restocked || "[]") }));
}
