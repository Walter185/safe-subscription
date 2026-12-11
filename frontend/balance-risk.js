// Estimate future coverage conservatively at the approved maximum, excluding expired periods.
export function balanceRisk({ terms, balance, lastPaidPeriod }, now = Date.now()) {
  if (!terms || now >= terms.expiresAt || terms.maximum <= 0 || terms.periodLength <= 0) return null;
  const current = Math.max(0, Math.floor((now - terms.startsAt) / terms.periodLength));
  const next = Math.max(current, lastPaidPeriod + 1);
  const nextAt = terms.startsAt + next * terms.periodLength;
  if (nextAt >= terms.expiresAt) return null;
  if (balance <= terms.minimum) return { level: "critical", message: "Insufficient balance for the next payment." };
  // A charge must leave a positive continuing balance.
  const covered = Math.floor((balance - 1) / terms.maximum);
  const shortfallAt = terms.startsAt + (next + covered) * terms.periodLength;
  if (shortfallAt < terms.expiresAt && shortfallAt <= now + 30 * 86_400_000) {
    return { level: "warning", message: "Recharge soon: balance may run out within 30 days." };
  }
  return null;
}
