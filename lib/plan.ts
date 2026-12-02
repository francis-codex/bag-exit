// Sell plan: split a holding into N slices so each slice's price impact stays under a limit,
// spaced so buyers can refill the pool between slices, and compare the proceeds with selling all now.
//
// Model: the pool is constant product in USD terms. Local-cp pools use live reserves; routed tokens
// use a virtual pool fitted to Jupiter's full-size quote (impact I at size A gives reserve A(1-I)/I).
// Refill: net buy flow (USD/hour, last 24h of pool trades) flows back in between slices, never past
// the starting reserves. No net buying seen means no refill: the plan then only spreads impact.
import { sellCp, type CpPool } from '../vendor/exitvalue/src/index.ts';

export const DCA_MIN_SLICE_USD = 10;    // Jupiter DCA: each round at least $10
const MIN_INTERVAL_S = 60, MAX_INTERVAL_S = 86_400, MAX_SLICES = 200, DEFAULT_INTERVAL_S = 3600;

export type PlanInput = {
  pool: CpPool;          // rIn = token reserve, rOut = USD-valued quote reserve
  amount: number;        // tokens to sell
  limitPct: number;      // max impact per slice
  refillUsdPerHour: number | null;
};

export type Plan = {
  slices: number; sliceTokens: number; sliceUsd: number; sliceImpactPct: number;
  intervalSec: number; totalHours: number;
  planUsd: number; sellAllUsd: number; upliftUsd: number; upliftPct: number;
  refill: 'net-buy-flow' | 'none'; flags: string[];
};

const r2 = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

function sellInPlace(p: CpPool, tokens: number): number {
  const x = tokens * (1 - p.feeInBps / 1e4);
  const out = (p.rOut * x) / (p.rIn + x);
  p.rIn += x; p.rOut -= out;
  return out * (1 - p.feeOutBps / 1e4);
}

export function buildPlan(i: PlanInput): Plan | { error: string } {
  const p0 = i.pool;
  if (!(p0.rIn > 0 && p0.rOut > 0 && i.amount > 0)) return { error: 'no pool to plan against' };
  const px = p0.rOut / p0.rIn;
  const flags: string[] = [];
  const sellAllUsd = sellCp(p0, i.amount).out;
  if (i.amount * px < 2 * DCA_MIN_SLICE_USD) return { error: `under $${2 * DCA_MIN_SLICE_USD}: too small to split into DCA slices` };

  // largest slice whose pure price impact stays at the limit: x = rIn*i/(1-i)
  const lim = Math.min(0.99, Math.max(0.0001, i.limitPct / 100));
  let slice = Math.min(i.amount, (p0.rIn * lim) / (1 - lim));
  if (slice * px < DCA_MIN_SLICE_USD) { slice = DCA_MIN_SLICE_USD / px; flags.push(`slice raised to the $${DCA_MIN_SLICE_USD} DCA minimum, impact above your limit`); }
  let n = Math.ceil(i.amount / slice - 1e-9);
  if (n === 1 && i.amount * px >= 2 * DCA_MIN_SLICE_USD) n = 2;   // DCA needs at least 2 rounds
  if (n > MAX_SLICES) { n = MAX_SLICES; flags.push(`capped at ${MAX_SLICES} slices, each above your limit`); }
  slice = i.amount / n;
  const sliceImpactPct = sellCp(p0, slice).impactPct;

  // spacing: time for net buying to put back what one slice takes out
  const F = i.refillUsdPerHour != null && i.refillUsdPerHour > 0 ? i.refillUsdPerHour : 0;
  const sliceOutUsd = sellCp(p0, slice).out;
  let intervalSec = F > 0 ? (sliceOutUsd / F) * 3600 : DEFAULT_INTERVAL_S;
  if (!F) flags.push('no net buying in the last 24h: no refill assumed');
  if (intervalSec > MAX_INTERVAL_S) { intervalSec = MAX_INTERVAL_S; flags.push('refill slower than a slice a day: partial refill'); }
  intervalSec = Math.max(MIN_INTERVAL_S, Math.round(intervalSec));

  // simulate: sell a slice, let the refill flow back (capped at the starting reserves), repeat
  const p = { ...p0 };
  let planUsd = 0;
  for (let s = 0; s < n; s++) {
    planUsd += sellInPlace(p, slice);
    if (s < n - 1 && F > 0) {
      const q = Math.min((F * intervalSec) / 3600, Math.max(0, p0.rOut - p.rOut));
      const k = p.rIn * p.rOut;
      p.rOut += q; p.rIn = k / p.rOut;
    }
  }
  // never above the mark value net of fees: refill can restore the price, not beat it
  planUsd = Math.min(planUsd, i.amount * px * (1 - p0.feeInBps / 1e4) * (1 - p0.feeOutBps / 1e4));
  const upliftUsd = planUsd - sellAllUsd;
  return {
    slices: n, sliceTokens: slice, sliceUsd: r2(slice * px), sliceImpactPct: r2(sliceImpactPct),
    intervalSec, totalHours: r2(((n - 1) * intervalSec) / 3600),
    planUsd: r2(planUsd), sellAllUsd: r2(sellAllUsd), upliftUsd: r2(upliftUsd),
    upliftPct: sellAllUsd > 0 ? r2((upliftUsd / sellAllUsd) * 100) : 0,
    refill: F > 0 ? 'net-buy-flow' : 'none',
    flags: F > 0 ? flags.concat('assumes buyers keep coming at the last 24h rate') : flags,
  };
}

// Virtual constant-product pool from a routed quote: full-size impact I at `amount` tokens, spot px.
export function virtualPool(amount: number, impactPct: number, px: number): CpPool | null {
  const I = impactPct / 100;
  if (!(I > 0 && I < 1 && px > 0)) return null;
  const rIn = (amount * (1 - I)) / I;
  return { rIn, rOut: rIn * px, feeInBps: 0, feeOutBps: 0 };
}
