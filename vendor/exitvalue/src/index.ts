// exitvalue: what a Solana token actually sells for right now.
// Constant-product pools are simulated from onchain reserves; everything else, and any token whose
// liquidity is split across pools, uses Jupiter's routed quote as ground truth.
import { accounts, isCpOwner, mintInfo, readPool, sellOnPool, toCp, type PoolState } from './reserves.ts';
import { quote, usdPrice, JUP_DEX } from './jupiter.ts';
import { topPools, tokenRisk } from './pools.ts';
import { grade, type Grade } from './grade.ts';
import { sellCp, maxSellAtImpact } from './cp.ts';

export { sellCp, maxSellAtImpact, grade, mintInfo, tokenRisk };
export { prewarmPrices, usdPrice } from './jupiter.ts';
export { walletBalances, dailyCloses, poolFlow24h, type Holding, type Flow } from './pools.ts';
export { readPool, sellOnPool, toCp, type PoolState } from './reserves.ts';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SINGLE_POOL_SHARE = 0.8;

export type Exit = {
  mint: string; amount: number; markUsd: number; netUsd: number; haircutPct: number;
  impactPct: number; feePct: number; method: 'local-cp' | 'routed-quote';
  pool: { address: string; kind: string } | null; jupiterGapPct: number | null;
  grade: Grade; at: string;
};

// Fee probe for pools whose fee tier is not in their account (PumpSwap market-cap tiers):
// one tiny Jupiter quote restricted to that pool, cached 24h.
const feeCache = new Map<string, { at: number; bps: number }>();
export async function probeFee(s: PoolState): Promise<PoolState> {
  if (!s.flags.includes('fee-static')) return s;
  const hit = feeCache.get(s.address);
  let bps = hit && Date.now() - hit.at < 864e5 ? hit.bps : null;
  if (bps == null) {
    const tokens = s.base * 1e-4;
    const q = await quote(s.baseMint, s.quoteMint, BigInt(Math.max(1, Math.floor(tokens * 10 ** s.baseDecimals))),
      { dexes: [JUP_DEX[s.kind]], direct: true });
    if (!q || !q.pools.includes(s.address)) return s;
    const sent = Number(q.inAmount) / 10 ** s.baseDecimals;
    const noFee = sellCp({ ...toCp(s), feeInBps: 0, feeOutBps: 0 }, sent).out;
    bps = Math.min(300, Math.max(0, (1 - Number(q.outAmount) / 10 ** s.quoteDecimals / noFee) * 1e4));
    feeCache.set(s.address, { at: Date.now(), bps });
  }
  return { ...s, feeOutBps: bps, flags: s.flags.filter(f => f !== 'fee-static').concat('fee-probed') };
}

export type ExitOpts = { check?: boolean; probe?: boolean };   // probe=false: keep the static fee tier (saves a Jupiter call)

// Sell `amount` whole tokens of `mint` for USD, now.
export async function exitValue(mint: string, amount: number, o: ExitOpts = {}): Promise<Exit> {
  const [pools, risk, [mi]] = await Promise.all([topPools(mint), tokenRisk(mint), mintInfo([mint])]);
  const total = pools.reduce((a, p) => a + p.reserveUsd, 0);
  const top = pools[0];
  const share = top && total > 0 ? top.reserveUsd / total : 0;
  const owner = top ? (await accounts([top.address]))[0]?.owner : undefined;
  const atoms = BigInt(Math.floor(amount * 10 ** mi.decimals));
  const routed = async () => {
    // one quote; impact is measured against Jupiter's mid price (fees are inside the route)
    const [q, px] = await Promise.all([quote(mint, USDC, atoms), usdPrice(mint)]);
    if (!q) throw new Error('no route');
    const netUsd = Number(q.outAmount) / 1e6;
    return { netUsd, impactPct: px ? Math.max(0, (1 - netUsd / (amount * px)) * 100) : NaN, px };
  };

  let res: Omit<Exit, 'grade' | 'at' | 'mint' | 'amount'>;
  let flags: string[] = [];
  // simulate only a dominant CP pool with no extension or dust issue; everything else is routed
  const s0 = top && owner && isCpOwner(owner) && share >= SINGLE_POOL_SHARE ? await readPool(top.address, mint) : null;
  if (s0) flags = s0.flags;
  if (s0 && !s0.flags.some(f => f.startsWith('ext:')) && !s0.complete) {
    const s = o.probe === false ? s0 : await probeFee(s0);
    flags = s.flags;
    const quoteUsd = s.quoteMint === USDC ? 1 : await usdPrice(s.quoteMint);
    if (!quoteUsd) throw new Error('no quote-side price');
    const sale = sellOnPool(s, amount);
    const markUsd = amount * sale.spot * quoteUsd;
    const netUsd = sale.out * quoteUsd;
    let gap: number | null = null;
    if (o.check) { try { const r = await routed(); gap = Math.abs(netUsd / r.netUsd - 1) * 100; } catch {} }
    res = { markUsd, netUsd, haircutPct: markUsd > 0 ? (1 - netUsd / markUsd) * 100 : 0, impactPct: sale.impactPct,
      feePct: sale.feePct, method: 'local-cp', pool: { address: s.address, kind: s.kind }, jupiterGapPct: gap };
  } else {
    const r = await routed();
    const markUsd = amount * (r.px ?? 0);
    res = { markUsd, netUsd: r.netUsd, haircutPct: markUsd > 0 ? Math.max(0, (1 - r.netUsd / markUsd) * 100) : 0,
      impactPct: r.impactPct, feePct: NaN, method: 'routed-quote', pool: top ? { address: top.address, kind: top.dex } : null, jupiterGapPct: null };
  }
  const g = grade({
    method: res.method, jupiterGapPct: res.jupiterGapPct, topPoolShare: share, top10Pct: risk.top10Pct,
    mintAuthority: mi.mintAuthority, freezeAuthority: mi.freezeAuthority,
    poolAgeHours: top?.createdAt ? (Date.now() - top.createdAt) / 36e5 : null, flags,
  });
  return { mint, amount, ...res, grade: g, at: new Date().toISOString() };
}

// Sell `usd` worth of `mint` (sized at the current spot price).
export async function exitValueUsd(mint: string, usd: number, o: ExitOpts = {}): Promise<Exit> {
  let px = await usdPrice(mint);
  if (!px) {   // no Jupiter price: read spot from a small sale instead
    const probe = await exitValue(mint, 1, {});
    px = probe.markUsd;
  }
  if (!(px > 0)) throw new Error('no price');
  return exitValue(mint, usd / px, o);
}
