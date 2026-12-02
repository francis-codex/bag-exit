// Confidence grade A-D on every number. Points off for each reason we trust the number less.
export type GradeInput = {
  method: 'local-cp' | 'routed-quote';
  jupiterGapPct?: number | null;   // |local - Jupiter| / Jupiter, when a live check ran
  topPoolShare: number;            // share of the token's DEX reserve in the pool we priced on
  top10Pct?: number | null;        // top-10 holder share of supply
  mintAuthority: boolean;          // live mint authority: supply can grow
  freezeAuthority: boolean;        // live freeze authority: your tokens can be frozen
  poolAgeHours?: number | null;
  flags?: string[];                // from the pool reader (transfer-fee, ext:transfer-hook, ...)
};
export type Grade = { grade: 'A' | 'B' | 'C' | 'D'; score: number; reasons: string[] };

export function grade(g: GradeInput): Grade {
  let s = 100; const why: string[] = [];
  const off = (n: number, r: string) => { s -= n; why.push(r); };
  if (g.method === 'routed-quote') off(5, 'routed quote, not simulated');
  if (g.jupiterGapPct != null) {
    if (g.jupiterGapPct > 5) off(35, `local vs Jupiter gap ${g.jupiterGapPct.toFixed(1)}%`);
    else if (g.jupiterGapPct > 2) off(15, `local vs Jupiter gap ${g.jupiterGapPct.toFixed(1)}%`);
  } else if (g.method === 'local-cp') off(5, 'no live Jupiter check');
  if (g.topPoolShare < 0.5) off(10, 'liquidity split across pools');
  if (g.top10Pct != null && g.top10Pct > 50) off(15, `top 10 holders own ${g.top10Pct.toFixed(0)}%`);
  if (g.top10Pct == null) off(5, 'holder data missing');
  if (g.mintAuthority) off(20, 'live mint authority');
  if (g.freezeAuthority) off(20, 'live freeze authority');
  if (g.poolAgeHours != null && g.poolAgeHours < 24) off(15, 'pool under 24h old');
  for (const fl of g.flags ?? []) {
    if (fl === 'ext:transfer-hook' || fl === 'ext:pausable') off(10, fl.replace('ext:', '') + ' token');
    if (fl === 'fee-static') off(5, 'fee tier assumed');
  }
  s = Math.max(0, s);
  return { grade: s >= 85 ? 'A' : s >= 70 ? 'B' : s >= 50 ? 'C' : 'D', score: s, reasons: why };
}
