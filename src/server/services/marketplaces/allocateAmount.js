// Allocate one order-level amount across its lines. Round cumulative cents so
// the sum is exact even when the amount cannot be split evenly. Callers must
// keep the line order stable across retries.
export function allocateAmount(total, weights) {
  const cents = Math.round(Number(total) * 100);
  if (!Number.isSafeInteger(cents)) throw new Error("Invalid order amount");
  const shares = weights.map((weight) => Math.max(0, Number(weight) || 0));
  const sum = shares.reduce((a, b) => a + b, 0);
  let cumulative = 0, assigned = 0;
  return shares.map((share, index) => {
    cumulative += share;
    const fraction = sum ? cumulative / sum : (index + 1) / shares.length;
    const target = Math.round(cents * fraction);
    const amount = (target - assigned) / 100;
    assigned = target;
    return amount;
  });
}
