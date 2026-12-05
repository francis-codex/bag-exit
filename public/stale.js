// Staleness rule at sign time (item 1). Pure, so the browser and the tests run the same code.
// Refuse to place an order if the scan is too old, or if a fresh plan moved the per-round USD
// by more than the user's own impact limit. Otherwise sign with the fresh plan.
export const MAX_SCAN_AGE_MS = 10 * 60_000;

export function checkFresh({ scannedAt, now, oldRoundUsd, fresh, limitPct }) {
  const ageMs = now - scannedAt;
  if (!(ageMs >= 0) || ageMs > MAX_SCAN_AGE_MS)
    return { ok: false, reason: `scan is ${Math.round(ageMs / 60_000)} min old (max 10). scan again before signing` };
  if (!fresh?.dca) return { ok: false, reason: `fresh plan failed: ${fresh?.dcaError ?? fresh?.error ?? 'no plan'}` };
  const movedPct = Math.abs(fresh.dca.roundUsd - oldRoundUsd) / oldRoundUsd * 100;
  if (!(movedPct <= limitPct))
    return { ok: false, movedPct, reason: `round value moved ${movedPct.toFixed(1)}% since you planned (your limit ${limitPct}%). review the new plan` };
  return { ok: true, movedPct, dca: fresh.dca };
}
