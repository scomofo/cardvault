import { hydrateManualSale } from "../salesViewState.js";

// A sale and an order reference each other. Keep one durable command until
// the atomic sale endpoint confirms both IDs. Its previews are never edits.
export function queueSale(engine, { sale, order }) {
  if (!sale?.id || !sale.cardId || !order?.id || sale.orderId !== order.id || order.saleId !== sale.id) {
    throw new Error("Incomplete local sale");
  }
  if (sale.trackingNumber != null &&
      (typeof sale.trackingNumber !== "string" || sale.trackingNumber.trim().length > 120)) {
    throw new Error("Enter a tracking number of at most 120 characters.");
  }
  const previous = engine.rows("manualSales");
  const queued = engine.pendingRows("manualSales");
  if (queued.some((entry) => entry.id === sale.id)) return;
  if (queued.some((entry) => entry.sale.cardId === sale.cardId)) {
    throw new Error("This card already has a pending sale");
  }
  engine.scheduleCollectionSync("manualSales", null, [{ id: sale.id, sale, order }, ...previous]);
  if (engine.status().storageError) {
    engine.scheduleCollectionSync("manualSales", null, previous);
    throw new Error("Cannot save this sale on the device. Free some storage and retry.");
  }
}

export function withPendingSales(data, pending) {
  if (!pending.length) return data;
  const cards = new Map(pending.map(({ sale }) => [sale.cardId, sale]));
  const listings = new Map(pending.filter(({ sale }) => sale.listingId).map(({ sale }) => [sale.listingId, sale]));
  const prepend = (key, rows) => {
    const ids = new Set(rows.map((row) => row.id));
    return [...pending.map((entry) => entry[key]).filter((row) => !ids.has(row.id)), ...rows];
  };
  return {
    ...data,
    sales: prepend("sale", data.sales),
    orders: prepend("order", data.orders),
    catalog: data.catalog.map((card) => {
      const sale = cards.get(card.id);
      return sale ? { ...card, status: "sold", soldPrice: sale.salePrice, soldPlatform: sale.platform } : card;
    }),
    listings: data.listings.map((row) => {
      const sale = listings.get(row.id);
      return sale ? { ...row, status: "sold", soldPrice: sale.salePrice, soldDate: sale.date } : row;
    }),
  };
}

export function saleReplay(engine, api, hydrateCollections) {
  return {
    async create({ sale, order }) {
      try {
        const saved = await api.recordManual({ sale, order });
        if (saved.sale?.id !== sale.id || saved.order?.id !== order.id || saved.item?.id !== sale.cardId) {
          throw new Error("Sale was not confirmed");
        }
        hydrateManualSale(hydrateCollections, saved);
      } catch (error) {
        if ([400, 404, 409, 422].includes(error.status)) {
          error.conflict = {
            id: sale.id,
            reason: error.message,
            sale: engine.rows("sales").find((row) => row.cardId === sale.cardId),
            card: engine.rows("catalog").find((row) => row.id === sale.cardId),
          };
        }
        throw error;
      }
    },
  };
}
