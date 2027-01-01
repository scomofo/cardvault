// Shared by the editor and the authoritative inventory transaction.
const clean = (value) => String(value ?? "").trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ");

export function gradingIssue(card) {
  if (!!clean(card.grade) !== !!clean(card.gradingCompany) || (clean(card.certNumber) && !clean(card.grade))) {
    return "For a graded card enter both a grade and a grading company.";
  }
  return null;
}

export function quantityIssue(cards) {
  const keys = new Set();
  for (const card of cards) {
    const identity = [card.name, card.set, card.year, card.number, card.condition].map(clean);
    if (identity.some((value) => !value || ["unknown", "n/a", "?"].includes(value)) ||
      [card.grade, card.gradingCompany, card.certNumber, card.serialNumber].some(clean) ||
      !["", "base"].includes(clean(card.parallel))) {
      return "Quantity drafts require matching ungraded, unnumbered base cards with set, year, number and condition. Use a lot for mixed copies.";
    }
    keys.add(JSON.stringify([...identity, ...[card.type || "sports", card.manufacturer, card.team, card.sport, card.rarity].map(clean)]));
  }
  return keys.size > 1 ? "Quantity drafts require matching copies in the same condition." : null;
}
