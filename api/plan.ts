// GET /api/plan?mint=<mint>&amount=<tokens>&limit=<max impact % per slice, default 2>
// Returns our computed sell plan only: slices, spacing, proceeds, uplift. No raw CoinGecko fields.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readPool, probeFee, usdPrice, poolFlow24h, mintInfo, USDC } from '../vendor/exitvalue/src/index.ts';
import { exitFor } from '../lib/check.ts';
import { buildPlan, virtualPool } from '../lib/plan.ts';
import { isAddress } from './scan.ts';
import { tracked, sourcesNow } from '../lib/sources.ts';
import { dcaParams, type Dca } from '../lib/dca.ts';

export type PlanOut = ReturnType<typeof buildPlan> & {
  mint: string; amount: number; limitPct: number; method: string; exitNowUsd: number;
  dca: Dca | null; dcaError?: string;
};

export async function plan(mint: string, amount: number, limitPct = 2) {
  const e = await exitFor(mint, amount, true);
  let pool = null;
  if (e.method === 'local-cp' && e.pool) {
    const s = await probeFee(await readPool(e.pool.address, mint));
    const quoteUsd = s.quoteMint === USDC ? 1 : await usdPrice(s.quoteMint);
    if (quoteUsd) pool = { rIn: s.base, rOut: s.quote * quoteUsd, feeInBps: s.feeInBps, feeOutBps: s.feeOutBps };
  }
  pool ??= virtualPool(amount, e.impactPct, e.markUsd / amount);
  const base = { mint, amount, limitPct, method: e.method, exitNowUsd: Math.round(e.netUsd * 100) / 100 };
  if (!pool) return { ...base, error: e.impactPct < 0.05 ? 'deep enough to sell in one go' : 'no pool to plan against', dca: null };
  const flow = e.pool ? await poolFlow24h(e.pool.address) : null;
  const p = buildPlan({ pool, amount, limitPct, refillUsdPerHour: flow?.netUsdPerHour ?? null });
  if ('error' in p) return { ...base, ...p, dca: null };
  // anchor the model to the engine's real exit value (fees, routing), so uplift is measured against it
  const adj = p.sellAllUsd > 0 ? e.netUsd / p.sellAllUsd : 1;
  const planUsd = Math.round(p.planUsd * adj * 100) / 100;
  const upliftUsd = Math.round((planUsd - e.netUsd) * 100) / 100;
  return {
    ...base, ...p, planUsd, sellAllUsd: base.exitNowUsd, upliftUsd,
    upliftPct: e.netUsd > 0 ? Math.round((upliftUsd / e.netUsd) * 1e4) / 100 : 0,
    flags: e.method === 'routed-quote' ? p.flags.concat('routed token: pool depth fitted to the Jupiter quote') : p.flags,
    ...(await dcaFor(mint, amount, e.markUsd, p.slices, p.intervalSec)),
  };
}

async function dcaFor(mint: string, amount: number, markUsd: number, slices: number, intervalSec: number) {
  const [mi] = await mintInfo([mint]);
  if (!mi) return { dca: null, dcaError: 'mint not found' };
  const d = dcaParams({ amount, decimals: mi.decimals, markUsd, slices, intervalSec, transferFeeBps: mi.transferFeeBps, unsafe: mi.unsafe });
  return 'error' in d ? { dca: null, dcaError: d.error } : { dca: d };
}

export default (req: IncomingMessage, res: ServerResponse) => tracked(() => handler(req, res));
async function handler(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url ?? '/', 'http://x');
  const mint = u.searchParams.get('mint') ?? '';
  const amount = Number(u.searchParams.get('amount'));
  const limit = Number(u.searchParams.get('limit') ?? 2);
  const send = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (!isAddress(mint) || !(amount > 0) || !(limit >= 0.1 && limit <= 50)) return send(400, { error: 'need mint, amount > 0 and limit between 0.1 and 50' });
  try { send(200, { ...(await plan(mint, amount, limit)), sources: sourcesNow() }); }
  catch (err) { send(502, { error: /no route/.test(String(err)) ? 'no route to USDC right now' : 'plan failed' }); }
}
