// Constant-product sale maths. Amounts are in whole tokens (UI units), not atomic.
// feeInBps comes off the input before the swap (Raydium trade fee, a transfer fee on the token sold).
// feeOutBps comes off the output after the swap (PumpSwap sells, pump.fun curve, CPMM creator fee
// on the quote side, a transfer fee on the token received).

export type CpPool = { rIn: number; rOut: number; feeInBps: number; feeOutBps: number };
export type CpSale = { out: number; spot: number; impactPct: number; feePct: number };

export function sellCp(p: CpPool, amountIn: number): CpSale {
  if (!(p.rIn > 0 && p.rOut > 0)) throw new Error('empty reserves');
  const spot = p.rOut / p.rIn;
  const fIn = p.feeInBps / 1e4, fOut = p.feeOutBps / 1e4;
  const feePct = (1 - (1 - fIn) * (1 - fOut)) * 100;
  if (!(amountIn > 0)) return { out: 0, spot, impactPct: 0, feePct };
  const x = amountIn * (1 - fIn);
  const out = ((p.rOut * x) / (p.rIn + x)) * (1 - fOut);
  // impact excludes fees so it reads as pure price movement; fees are reported apart
  const noFeeOut = (p.rOut * amountIn) / (p.rIn + amountIn);
  return { out, spot, impactPct: (1 - noFeeOut / (amountIn * spot)) * 100, feePct };
}

// Largest sale (tokens in) whose price impact stays at or under maxImpactPct: x = rIn*i/(1-i).
export function maxSellAtImpact(p: CpPool, maxImpactPct: number): number {
  const i = maxImpactPct / 100;
  return i >= 1 ? Infinity : (p.rIn * i) / (1 - i);
}

// pump.fun bonding curve sell: virtual reserves, same x*y=k shape, fee on the SOL out.
export function sellPumpCurve(vToken: number, vSol: number, amountIn: number, feeBps = 125): CpSale {
  return sellCp({ rIn: vToken, rOut: vSol, feeInBps: 0, feeOutBps: feeBps }, amountIn);
}
