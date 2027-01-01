import { draftReadiness, conditionLabel } from "./batchDraft.js";

export const SORT_DEFAULTS = { floor: "5", high: "50", searches: "5" };
const clean = (v) => String(v ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const known = (v) => !!clean(v) && !/^(unknown|none|n\/a|unclear|\?)$/.test(clean(v));
const valid = (v) => typeof v !== "boolean" && clean(v) !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1000000;
const positive = (v) => valid(v) && +v > 0;
const setOf = (card) => card.set || card.cardSet || card.card_set;
const codeOf = (card) => String(card.number ?? card.cardNumber ?? card.card_number ?? "").trim().replace(/^#\s*/, "");
const bucket = (fields) => JSON.stringify(fields.map(clean));
const baseVariant = (value) => !clean(value) || clean(value) === "base";
const add = (map, key, value) => {
  if (!key) return;
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};

export function samePrintKey(card) {
  const fields = [card.name, card.year, setOf(card), codeOf(card)];
  return fields.every(known) ? bucket(fields) : "";
}

// Keep lookalikes visible, but never reuse a price between different versions
// or conditions. A price group is intentionally narrower than a copy warning.
export function comparableKey(card) {
  const print = samePrintKey(card);
  if (!print || !known(card.condition) || (clean(card.parallel) && !known(card.parallel))) return "";
  return bucket([print, card.type, card.sport, card.manufacturer, card.team,
    baseVariant(card.parallel) ? "base" : card.parallel, card.rarity, card.condition, card.grade, card.gradingCompany, card.serialNumber]);
}

export function researchKey(entry) {
  return entry.identityConfirmed && entry.conditionConfirmed ? comparableKey(entry.card) : "";
}

export function researchTerms(card) {
  return [card.year, card.manufacturer, setOf(card), card.name, codeOf(card) && "#" + codeOf(card),
    card.parallel || "base", card.rarity, card.team, card.sport, card.gradingCompany, card.grade, card.condition && conditionLabel(card.condition)]
    .filter(Boolean).join(" ");
}

export function isSpecial(card) {
  return !baseVariant(card.parallel) || /\b(?:rc|rookie|sp|ssp|auto|autograph|signed|relic|patch|prizm|refractor|foil|holo|numbered|limited|rare|promo|gold|silver|1\/1)\b/i
    .test([card.rarity, setOf(card), card.name].join(" ")) || !!card.serialNumber || !!card.grade;
}

function photoKey(card) {
  const hash = clean(card.frontImgPhash || card.front_img_phash);
  // A flat or blank picture has a trivial hash. Never flag it as a copy.
  return /^[a-f\d]{16}$/.test(hash) && !/^(.)\1+$/.test(hash) ? hash : "";
}

function indexCards(catalog, entries, sales, orders) {
  const payments = new Map(orders.map((order) => [order.id, order.paymentStatus || order.payment_status]));
  const byPrint = new Map(), byPhoto = new Map(), sold = new Map();
  const inventory = new Map(catalog.map((item) => [item.id, item]));
  const ids = new Set(entries.map((entry) => entry.itemId));
  for (const sale of sales) {
    if (sale.platform === "manual_lot") continue; // Allocations are not single-card comps.
    const order = sale.orderId || sale.order_id;
    if (order && payments.get(order) !== "paid") continue;
    const card = inventory.get(sale.cardId || sale.card_id);
    const amount = sale.salePrice ?? sale.sale_price;
    if (!card || !positive(amount) || (sale.currency && sale.currency !== "CAD") ||
      /refund|cancel|void/i.test(sale.status || "") || Number(sale.quantity ?? 1) !== 1) continue;
    const key = comparableKey(card);
    if (key && (!sold.has(key) || (sale.date || "") > sold.get(key).date)) sold.set(key, { amount: Number(amount), date: sale.date || "" });
  }
  function index(card, id, location, status) {
    const record = { id, name: card.name, location, status, parallel: card.parallel, condition: card.condition };
    add(byPrint, samePrintKey(card), record);
    add(byPhoto, photoKey(card), record);
  }
  for (const item of catalog) {
    if (!ids.has(item.id) && ![item.status, item.saleStatus, item.sale_status].includes("sold")) {
      index(item, item.id, item.storageLocation || item.storage_location, item.status || "inventory");
    }
  }
  for (const row of entries) index(row.card, row.itemId, row.storageLocation, row.stage === "saved" ? "draft" : "batch");
  const checked = new Map();
  for (const row of entries) {
    const result = row.research;
    if (result?.key && !result.error && result.key === researchKey(row)) checked.set(result.key, result);
  }
  return { byPrint, byPhoto, sold, checked };
}

function peers(group, itemId) {
  if (!group?.length) return [];
  // Bound per-row work even if a large batch is the same print.
  return group.slice(0, 5).filter((copy) => copy.id !== itemId).slice(0, 4);
}

function analyze(entry, index, rules, feeRate, pending) {
  const card = entry.card;
  const status = draftReadiness(entry, feeRate);
  const economics = [entry.minProceeds, entry.buyerShipping, entry.shippingCost, entry.packagingCost].every(valid) && positive(entry.price);
  const net = economics ? status.proceeds : null;
  const print = samePrintKey(card);
  const comparable = researchKey(entry);
  const matches = index.byPrint.get(print);
  const photos = index.byPhoto.get(photoKey(card));
  const peersByPrint = peers(matches, entry.itemId);
  const copies = peersByPrint.length ? peersByPrint : peers(photos, entry.itemId);
  const copyCount = copies.length ? (peersByPrint.length ? matches.length : photos.length) - 1 : 0;
  const ownSale = index.sold.get(comparable);
  const research = entry.research?.key === comparable && comparable ? entry.research : index.checked.get(comparable);
  const special = isSpecial(card) || (!entry.identityConfirmed && isSpecial(entry.identification?.suggestion || {}));
  const value = Math.max(...[entry.price, card.marketPrice, card.priceEstimate?.mid, ownSale?.amount].map((price) => positive(price) ? +price : 0));
  const high = value >= rules.high;
  const reasons = [];
  const proof = bucket([print, comparable, card.parallel, card.rarity, entry.frontImgId, entry.backImgId,
    entry.price, value, copyCount, ...copies.map((copy) => copy.id), high, special, entry.identityConfirmed, entry.conditionConfirmed]);
  const reviewed = entry.reviewStamp === proof;
  const match = entry.identification;
  // Quick review cannot resolve competing artwork or checklist variants.
  const checkEdition = match?.referenceDetailsTruncated || match?.referenceDetails?.length > 1 ||
    match?.referenceDetails?.some((option) => option.variant || option.note);
  const localBase = !checkEdition && match?.provider === "local" && match.locked && match.confidence === "high" &&
    match.suggestion?.name && match.suggestion?.number &&
    !match.conflicts?.length && !match.suggestion.parallel && match.variantStatus === "unclear" &&
    match.uncertainties?.length === 1;
  const consistent = !!print && entry.frontImgId !== entry.backImgId && !match?.conflicts?.length &&
    print === (match?.suggestion && samePrintKey(match.suggestion)) &&
    (localBase || match?.status === "suggested" && match.confidence === "high" && match.variantStatus === "base");
  if (entry.disposition !== "keep" && (!entry.frontImgId || !entry.backImgId)) reasons.push("Missing photo");
  else if (entry.frontImgId && entry.frontImgId === entry.backImgId) reasons.push("Check both sides");
  if (!entry.identityConfirmed && !pending && !consistent) reasons.push(match?.status === "failed" ? "Read failed" : "Verify match");
  if (entry.error) reasons.push("Action failed");
  if (!reviewed && copies.length) reasons.push(peersByPrint.length ? "Possible copies" : "Similar photo");
  if (!reviewed && special) reasons.push("Check edition");
  if (!reviewed && high) reasons.push("Check value");
  if (research?.error && !reviewed) reasons.push("Price check failed");
  const held = entry.disposition === "lot", keep = entry.disposition === "keep";
  const allowQuick = !pending && !reasons.length && entry.source === "photo" && consistent && !entry.identityConfirmed &&
    !special && !high && !copyCount && !held && baseVariant(card.parallel) && !match.conflicts?.length;
  const needsReview = (special || high || copyCount) && !reviewed;
  const priority = entry.researchFlag || special || high;
  const eligible = entry.researchFlag !== false && !held && !keep && !card.serialNumber && !!comparable && !pending && !research && !entry.error &&
    (entry.researchFlag || priority && !ownSale && !positive(entry.price) && !positive(card.priceEstimate?.mid));
  let route = "single";
  if (keep) route = "keep";
  else if (held) route = "held";
  else if (pending || !entry.identityConfirmed || !known(card.name)) route = "review";
  else if (net == null) route = positive(entry.price) ? "costs" : "unpriced";
  else if (net < Math.max(rules.floor, +entry.minProceeds) && !entry.allowLowReturn) route = needsReview ? "review" : "bulk";
  return { entry, status, net, route, reasons, reviewed, proof, copyCount, copies, special, high,
    comparable, research, ownSale, eligible, priority, allowQuick, pending: !!pending };
}

function suggestGroups(rows) {
  const groups = [], assigned = new Set();
  function build(kind, keyFor, titleFor, min = 2) {
    const partitions = new Map();
    for (const info of rows) if (!assigned.has(info.entry.id)) add(partitions, keyFor(info), info);
    for (const members of partitions.values()) {
      if (members.length < min) continue;
      const group = { kind, title: titleFor(members[0].entry), members: members.map((info) => info.entry.id) };
      groups.push(group);
      for (const info of members) {
        assigned.add(info.entry.id);
        info.route = kind;
        info.group = group;
      }
    }
  }
  const category = (card) => clean(card.sport || card.type || "other");
  build("quantity", (info) => info.route === "single" && !info.reasons.length && info.comparable &&
    !info.special && !info.entry.card.grade && !info.entry.card.serialNumber && !info.entry.card.gradingCompany &&
    bucket([info.comparable, +info.entry.price, +info.entry.buyerShipping, +info.entry.shippingCost]),
  ({ card }) => card.name + " · #" + codeOf(card) + " · " + conditionLabel(card.condition));
  build("player", ({ route, entry: { card } }) => route === "bulk" && known(card.name) && bucket([category(card), card.name]),
    ({ card }) => card.name + " lot");
  build("team", ({ route, entry: { card } }) => route === "bulk" && known(card.team) && bucket([category(card), card.team]),
    ({ card }) => card.team + " lot");
  build("bulk", ({ route, entry: { card } }) => route === "bulk" && category(card), ({ card }) => (card.sport || card.type || "Mixed") + " bulk", 1);
  return groups;
}

export function buildStackPlan(session, { catalog = [], sales = [], orders = [], feeRate, jobs = {} } = {}) {
  const entries = session.entries, index = indexCards(catalog, entries, sales, orders);
  const settings = { ...SORT_DEFAULTS, ...session.sortRules };
  const rules = {
    floor: valid(settings.floor) ? +settings.floor : +SORT_DEFAULTS.floor,
    high: positive(settings.high) ? +settings.high : +SORT_DEFAULTS.high,
    searches: Math.min(10, Math.max(1, Math.floor(+settings.searches || +SORT_DEFAULTS.searches))),
  };
  const rows = entries.filter((row) => row.stage !== "saved").map((row) => analyze(row, index, rules, feeRate, jobs[row.id]));
  const byId = new Map(rows.map((info) => [info.entry.id, info]));
  const groups = suggestGroups(rows);
  const selected = rows.filter((info) => info.entry.selected);
  const lookups = new Map();
  for (const info of selected) {
    if (info.eligible) add(lookups, info.comparable, info);
  }
  const searches = Array.from(lookups.values()).sort((a, b) => Number(b.some((i) => i.entry.researchFlag)) - Number(a.some((i) => i.entry.researchFlag)))
    .slice(0, rules.searches).map((members) => ({
      key: members[0].comparable, card: members[0].entry.card, ids: members.map(({ entry }) => entry.id),
    }));
  return { rows, byId, groups, selected, searches, totalSearches: lookups.size, settings, rules };
}

export function confirmBaseRows(session, ids, plan = buildStackPlan(session)) {
  const chosen = new Set(ids.filter((id) => plan.byId.get(id)?.allowQuick));
  return { ...session, entries: session.entries.map((entry) => chosen.has(entry.id)
    ? { ...entry, identityConfirmed: true, error: null } : entry) };
}

// A hold excludes the physical copies from individual draft creation.
// No inventory rows, photos or selling prices are merged or discarded.
export function holdGroup(session, group, id) {
  const ids = new Set(group.members);
  return { ...session, entries: session.entries.map((entry) =>
    ids.has(entry.id) && entry.stage !== "saved" && !entry.groupHold && !["keep", "lot"].includes(entry.disposition)
      ? { ...entry, disposition: "lot", groupHold: { id, title: group.title, kind: group.kind } } : entry) };
}

export function releaseGroup(session, id) {
  return { ...session, entries: session.entries.map((entry) =>
    entry.stage !== "saved" && entry.groupHold?.id === id ? { ...entry, disposition: "sell", groupHold: null } : entry) };
}

export function heldGroups(entries) {
  const holds = new Map();
  for (const row of entries) {
    if (row.stage !== "saved" && row.disposition === "lot" && row.groupHold) add(holds, row.groupHold.id, row);
  }
  return Array.from(holds.values(), (rows) => ({ ...rows[0].groupHold, members: rows.map((row) => row.id) }));
}

export function groupCsv(group, entries) {
  const quote = (v) => {
    let value = String(v ?? "");
    if (/^[\s\p{Cc}]*[=+@-]/u.test(value)) value = "'" + value;
    return '"' + value.replaceAll('"', '""') + '"';
  };
  const ids = new Set(group.members);
  const columns = ["Group", "Location", "Name", "Set", "Year", "Number", "Variant", "Condition", "Asking price CAD", "Item ID"];
  const lines = entries.filter((entry) => ids.has(entry.id)).map(({ card, ...row }) => [
    group.title, row.storageLocation, card.name, setOf(card), card.year, codeOf(card), card.parallel,
    row.conditionConfirmed ? conditionLabel(card.condition) : "Inspect", row.price, row.itemId,
  ]);
  return [columns, ...lines].map((line) => line.map(quote).join(",")).join("\r\n");
}
