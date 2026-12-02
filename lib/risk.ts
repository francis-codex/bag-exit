// Risk band per holding: how likely the exit value is to get worse before you sell.
// Inputs are internal (CoinGecko OHLCV + holders, onchain mint flags); only the band and our
// own computed reasons leave the server.
export type Band = 'low' | 'medium' | 'high' | 'extreme';
export type Risk = { band: Band; reasons: string[] };

export type RiskInput = {
  closes: number[];             // daily closes, oldest first
  top10Pct: number | null;
  mintAuthority: boolean;
  freezeAuthority: boolean;
};

// Daily volatility in percent: standard deviation of daily log returns.
export function dailyVolPct(closes: number[]): number | null {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  if (r.length < 5) return null;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * 100;
}

export function riskBand(x: RiskInput): Risk {
  let pts = 0; const why: string[] = [];
  const vol = dailyVolPct(x.closes);
  if (vol == null) { pts += 1; why.push('under a week of price history'); }
  else if (vol > 15) { pts += 2; why.push(`swings ~${vol.toFixed(0)}% a day`); }
  else if (vol > 8) { pts += 1; why.push(`swings ~${vol.toFixed(0)}% a day`); }
  if (x.top10Pct != null && x.top10Pct > 80) { pts += 2; why.push('top 10 wallets hold most of supply'); }
  else if (x.top10Pct != null && x.top10Pct > 50) { pts += 1; why.push('top 10 wallets hold over half'); }
  if (x.mintAuthority) { pts += 1; why.push('supply can still be minted'); }
  if (x.freezeAuthority) { pts += 1; why.push('tokens can be frozen'); }
  const band: Band = pts >= 4 ? 'extreme' : pts === 3 ? 'high' : pts === 2 ? 'medium' : 'low';
  return { band, reasons: why };
}
