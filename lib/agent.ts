// Exit agent rules. Pure: given what the agent sees before a slice, decide SELL, WAIT or STOP.
// Fixed rules, no model. Every decision carries the reason that triggered it.

export type Seen = {
  sliceImpactPct: number;       // live Jupiter quote impact for this slice
  planImpactPct: number;        // impact the plan expected per slice
  limitPct: number;             // user's max impact per slice
  quoteUsd: number;             // live Jupiter out for this slice, USD
  estimateUsd: number;          // our engine's exit value for the same slice
  planSliceUsd: number;         // what the plan expected this slice to fetch
  netUsdPerHour: number | null; // net buy flow, last 24h (CoinGecko pool trades)
  quoteAgeMs: number;           // time since the quote was fetched
};

export type Decision = { action: 'SELL' | 'WAIT' | 'STOP'; reason: string };

export const RULES = {
  maxGapPct: 3,          // our estimate vs Jupiter: beyond this the data disagree, stop
  pullFactor: 3,         // slice impact 3x what the plan expected: liquidity pulled, stop
  maxDriftPct: 10,       // slice now fetches 10% less than planned: price moved, stop
  maxQuoteAgeMs: 30_000, // never act on a quote older than 30s
  limitSlack: 1.1,       // plan sizes slices at the limit exactly; allow 10% quote noise
} as const;

const pct = (a: number, b: number) => (b > 0 ? ((a - b) / b) * 100 : 0);
const f = (x: number) => Math.round(x * 100) / 100;

export function decide(s: Seen): Decision {
  if (s.quoteAgeMs > RULES.maxQuoteAgeMs)
    return { action: 'STOP', reason: `quote is ${Math.round(s.quoteAgeMs / 1000)}s old, refusing stale data` };
  if (s.planImpactPct > 0 && s.sliceImpactPct > Math.max(s.limitPct, s.planImpactPct) * RULES.pullFactor)
    return { action: 'STOP', reason: `slice impact ${f(s.sliceImpactPct)}%, plan expected ${f(s.planImpactPct)}%: liquidity pulled` };
  const gap = Math.abs(pct(s.quoteUsd, s.estimateUsd));
  if (gap > RULES.maxGapPct)
    return { action: 'STOP', reason: `jupiter and our estimate disagree by ${f(gap)}%` };
  const drift = pct(s.quoteUsd, s.planSliceUsd);
  if (drift < -RULES.maxDriftPct)
    return { action: 'STOP', reason: `price moved ${f(drift)}% since the plan was made` };
  if (s.sliceImpactPct > s.limitPct * RULES.limitSlack)
    return { action: 'WAIT', reason: `slice impact ${f(s.sliceImpactPct)}% is over your ${s.limitPct}% limit, waiting for buyers` };
  if (s.netUsdPerHour != null && s.netUsdPerHour < 0)
    return { action: 'WAIT', reason: `sellers outpace buyers ($${f(-s.netUsdPerHour)}/h net selling), waiting` };
  return { action: 'SELL', reason: `impact ${f(s.sliceImpactPct)}% within your ${s.limitPct}% limit, quote within ${f(gap)}% of our estimate` };
}

// SPL token account amount (u64 LE at byte 64) from base64 account data.
export function tokenAmount(b64: string): bigint | null {
  const b = Buffer.from(b64, 'base64');
  return b.length >= 72 ? b.readBigUInt64LE(64) : null;
}
