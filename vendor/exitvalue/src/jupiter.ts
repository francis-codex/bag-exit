// Jupiter quote-only adapter. Ground truth for routed and concentrated-liquidity sales.
// Uses the free lite-api (1 request a second), pure AMM routing (no RFQ, no platform fee).
// Impact is measured by us against a tiny reference quote, so it means the same thing everywhere.

const BASE = process.env.JUP_BASE ?? 'https://lite-api.jup.ag/swap/v1';
const GAP_MS = Number(process.env.JUP_GAP_MS ?? 1100);
const TTL_MS = 60_000;

export const JUP_DEX = {
  'raydium-v4': 'Raydium', 'raydium-cpmm': 'Raydium CP', pumpswap: 'Pump.fun Amm', 'pumpfun-curve': 'Pump.fun',
} as const;

export type JupQuote = { inAmount: bigint; outAmount: bigint; hops: number; pools: string[]; labels: string[] };

let last = 0;
let chain: Promise<unknown> = Promise.resolve();
const cache = new Map<string, { at: number; q: JupQuote }>();

function paced<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    last = Date.now();
    return fn();
  });
  chain = run.catch(() => {});
  return run;
}

export type QuoteOpts = { dexes?: string[]; direct?: boolean };

export async function quote(inputMint: string, outputMint: string, amount: bigint, o: QuoteOpts = {}): Promise<JupQuote | null> {
  const qs = new URLSearchParams({ inputMint, outputMint, amount: amount.toString(), slippageBps: '5000', swapMode: 'ExactIn' });
  if (o.dexes) qs.set('dexes', o.dexes.join(','));
  if (o.direct) qs.set('onlyDirectRoutes', 'true');
  const key = qs.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.q;
  const q = await paced(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(`${BASE}/quote?${key}`);
      if (r.status === 429) { await new Promise(s => setTimeout(s, 2000 * (attempt + 1))); continue; }
      const j: any = await r.json();
      if (!r.ok || !j.outAmount) return null;          // no route
      return {
        inAmount: BigInt(j.inAmount), outAmount: BigInt(j.outAmount), hops: j.routePlan.length,
        pools: j.routePlan.map((x: any) => x.swapInfo.ammKey), labels: j.routePlan.map((x: any) => x.swapInfo.label),
      } satisfies JupQuote;
    }
    throw new Error('jupiter rate limited');
  });
  if (q) cache.set(key, { at: Date.now(), q });
  return q;
}

// Sale of `amount` atomic units, with impact vs a reference quote at 1/1000 of the size (min 1 unit).
export async function routedSale(inputMint: string, outputMint: string, amount: bigint, o: QuoteOpts = {}) {
  const q = await quote(inputMint, outputMint, amount, o);
  if (!q) return null;
  const tiny = amount / 1000n > 0n ? amount / 1000n : 1n;
  const ref = await quote(inputMint, outputMint, tiny, o);
  const refRate = ref ? Number(ref.outAmount) / Number(ref.inAmount) : NaN;
  const rate = Number(q.outAmount) / Number(q.inAmount);
  return { ...q, impactPct: ref ? Math.max(0, (1 - rate / refRate) * 100) : NaN };
}

// USD price via Jupiter's price API (free). Used for the quote side (SOL, USDC) and fallbacks.
const priceCache = new Map<string, { at: number; p: number }>();
export async function usdPrice(mint: string): Promise<number | null> {
  const hit = priceCache.get(mint);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.p;
  const r = await paced(() => fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`).then(r => r.json()));
  const p = (r as any)?.[mint]?.usdPrice;
  if (typeof p !== 'number') return null;
  priceCache.set(mint, { at: Date.now(), p });
  return p;
}

// One price call for many mints (Jupiter price v3 takes up to 50 ids), so a wallet scan pays
// one paced request instead of one per holding.
export async function prewarmPrices(mints: string[]): Promise<void> {
  const todo = [...new Set(mints)].filter(m => { const h = priceCache.get(m); return !h || Date.now() - h.at >= TTL_MS; });
  for (let i = 0; i < todo.length; i += 50) {
    const ids = todo.slice(i, i + 50);
    const r: any = await paced(() => fetch(`https://lite-api.jup.ag/price/v3?ids=${ids.join(',')}`).then(r => r.json())).catch(() => null);
    for (const m of ids) { const p = r?.[m]?.usdPrice; if (typeof p === 'number') priceCache.set(m, { at: Date.now(), p }); }
  }
}
