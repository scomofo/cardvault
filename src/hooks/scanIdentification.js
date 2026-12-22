import { EMPTY_CARD } from "../lib/constants.js";

const identityFields = ["name", "set", "year", "number", "parallel", "rarity", "type", "sport", "manufacturer", "team"];

// Applying a suggestion is a separate user action. Never copy a model's
// condition, price or lifecycle fields, or undo a deliberate correction.
export function applyScanIdentity(card, suggestion, edited, fillOnly = false) {
  const next = { ...card };
  for (const field of identityFields) {
    if (edited.has(field)) continue;
    if (fillOnly && (!suggestion[field] || (card[field] && field !== "type"))) continue;
    next[field] = suggestion[field] || EMPTY_CARD[field] || "";
  }
  return next;
}

// Capture events grant eligibility for one side at a time. Re-rendering,
// enabling the feature or returning to Scan cannot submit existing images.
export function createScanIdentifier(identify, report) {
  let provider = null;
  let capturing = false;
  let shots = {};
  let request = null;

  function cancel() {
    request?.abort();
    request = null;
  }

  function reset() {
    cancel();
    shots = {};
  }

  function configure(selected, active) {
    if (provider !== selected) {
      reset();
      report(null);
    } else if (!active && request) {
      // Cancel in-flight work but keep completed suggestions available when
      // the seller moves to Identify or returns to the camera for this pair.
      cancel();
      report(null);
    }
    provider = selected;
    capturing = active;
  }

  function begin(side, optedProvider) {
    cancel();
    report(null);
    const shot = capturing && provider && provider === optedProvider ? {} : null;
    shots[side] = shot;
    return async (image) => {
      if (!shot || shots[side] !== shot || shot.image || !image) return;
      shot.image = image;
      if (!capturing || !shots.front?.image || !shots.back?.image) return;
      const current = new AbortController();
      request = current;
      report({ loading: true });
      try {
        const suggestion = await identify(shots.front.image, shots.back.image, { signal: current.signal, provider });
        if (request !== current) return;
        if (!suggestion?.name) throw new Error("No match");
        report({ suggestion });
      } catch {
        if (request === current) report({ failed: true });
      } finally {
        if (request === current) request = null;
      }
    };
  }

  return { begin, reset, configure };
}
