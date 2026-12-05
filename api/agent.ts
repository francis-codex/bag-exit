// GET /api/agent?address=<wallet>&mint=<mint>&amount=<tokens>&limit=<%>[&stress=pull]
// Dry run of the exit agent. Streams NDJSON: `start` (the plan), one `tick` per slice check, `done`.
// Each tick: live Jupiter quote for one slice, our estimate, net buy flow, a fixed-rule decision, and on
// SELL the real swap transaction for this wallet simulated on mainnet (no signature, nothing moves).
// Time between slices is compressed: every slice is checked against the pool as it is right now.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { poolFlow24h, mintInfo, USDC } from '../vendor/exitvalue/src/index.ts';
import { rpc } from '../vendor/exitvalue/src/reserves.ts';
import { exitFor } from '../lib/check.ts';
import { plan } from './plan.ts';
import { isAddress } from './scan.ts';
import { tracked, sourcesNow } from '../lib/sources.ts';
import { decide, tokenAmount, type Decision } from '../lib/agent.ts';

const JUP = process.env.JUP_BASE ?? 'https://lite-api.jup.ag/swap/v1';
export const MAX_TICKS = 8;
const GAP_MS = 1100;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const r2 = (x: number) => Math.round(x * 100) / 100;

async function jq(path: string, body?: unknown) {
  const r = await fetch(`${JUP}/${path}`, body
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : undefined);
  if (!r.ok) throw new Error(`jupiter ${r.status}`);
  return r.json();
}

async function usdcAccount(owner: string): Promise<{ address: string; amount: bigint } | null> {
  const r = await rpc<any>('getTokenAccountsByOwner', [owner, { mint: USDC }, { encoding: 'base64' }]);
  const a = r?.value?.[0];
  return a ? { address: a.pubkey, amount: tokenAmount(a.account.data[0]) ?? 0n } : null;
}

export type Tick = {
  i: number; decision: Decision; stress: boolean;
  sliceTokens: number; quoteUsd: number; estimateUsd: number; impactPct: number; route: string;
  netUsdPerHour: number | null;
  sim?: { ok: boolean; slot: number; usdcOut: number | null; outSource: 'simulated balance' | 'quote'; units: number | null; error?: string };
  sources: { quoteAt: string; pool: string | null; flow: string };
};

export default (req: IncomingMessage, res: ServerResponse) => tracked(() => handler(req, res));
async function handler(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url ?? '/', 'http://x');
  const address = u.searchParams.get('address') ?? '', mint = u.searchParams.get('mint') ?? '';
  const amount = Number(u.searchParams.get('amount')), limit = Number(u.searchParams.get('limit') ?? 2);
  const stress = u.searchParams.get('stress') === 'pull';
  if (!isAddress(address) || !isAddress(mint) || !(amount > 0) || !(limit >= 0.1 && limit <= 50)) {
    res.writeHead(400, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'need address, mint, amount > 0 and limit between 0.1 and 50' }));
  }
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const out = (o: unknown) => res.write(JSON.stringify(o) + '\n');
  try {
    const p: any = await plan(mint, amount, limit);
    if (p.error) { out({ type: 'done', error: p.error }); return res.end(); }
    const [mi] = await mintInfo([mint]);
    const e = await exitFor(mint, amount, false);
    const pool = e.pool?.address ?? null;
    const flow = pool ? await poolFlow24h(pool) : null;
    const acct = await usdcAccount(address);
    const ticks = Math.min(p.slices, MAX_TICKS);
    out({ type: 'start', mint, amount, limitPct: limit, slices: p.slices, sliceTokens: p.sliceTokens, sliceUsd: p.sliceUsd,
      sliceImpactPct: p.sliceImpactPct, intervalSec: p.intervalSec, planUsd: p.planUsd, sellAllUsd: p.sellAllUsd,
      upliftPct: p.upliftPct, refill: p.refill, ticks, stress, pool, method: p.method });

    const raw = BigInt(Math.floor(p.sliceTokens * 10 ** mi.decimals));
    const est = await exitFor(mint, p.sliceTokens, false);
    let soldUsd = 0, sold = 0, stopped: string | null = null, waits = 0;
    for (let i = 1; i <= ticks; i++) {
      const q = await jq(`quote?inputMint=${mint}&outputMint=${USDC}&amount=${raw}&slippageBps=${Math.round(limit * 100) + 100}`);
      const at = Date.now();
      const quoteUsd = Number(q.outAmount) / 1e6;
      // impact measured like the engine: against a tiny reference sale on the same route, so fees cancel
      await sleep(GAP_MS);
      const tiny = raw / 1000n > 0n ? raw / 1000n : 1n;
      const ref = await jq(`quote?inputMint=${mint}&outputMint=${USDC}&amount=${tiny}&slippageBps=5000`);
      const spot = Number(ref.outAmount) / Number(tiny);
      let impactPct = spot > 0 ? Math.max(0, (1 - Number(q.outAmount) / Number(raw) / spot) * 100) : 0;
      const pulled = stress && i >= 3;
      if (pulled) impactPct = Math.max(impactPct, p.sliceImpactPct) * 5;   // stress test: pool liquidity pulled
      const d = decide({ sliceImpactPct: impactPct, planImpactPct: p.sliceImpactPct, limitPct: limit,
        quoteUsd: pulled ? quoteUsd * 0.5 : quoteUsd, estimateUsd: pulled ? quoteUsd * 0.5 : est.netUsd,
        planSliceUsd: p.planUsd / p.slices, netUsdPerHour: flow?.netUsdPerHour ?? null, quoteAgeMs: Date.now() - at });
      const t: Tick = { i, decision: d, stress: pulled, sliceTokens: p.sliceTokens, quoteUsd: r2(quoteUsd), estimateUsd: r2(est.netUsd),
        impactPct: r2(impactPct), route: (q.routePlan ?? []).map((r: any) => r.swapInfo?.label).filter(Boolean).join(' > '),
        netUsdPerHour: flow ? r2(flow.netUsdPerHour) : null,
        sources: { quoteAt: new Date(at).toISOString(), pool, flow: 'coingecko onchain pool trades, last 24h' } };
      if (d.action === 'SELL') {
        await sleep(GAP_MS);
        const s = await jq('swap', { quoteResponse: q, userPublicKey: address, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true });
        const sim = await rpc<any>('simulateTransaction', [s.swapTransaction, { encoding: 'base64', sigVerify: false,
          replaceRecentBlockhash: true, ...(acct ? { accounts: { encoding: 'base64', addresses: [acct.address] } } : {}) }]);
        const v = sim?.value, post = acct && v?.accounts?.[0] ? tokenAmount(v.accounts[0].data[0]) : null;
        const usdcOut = post != null && acct ? Number(post - acct.amount) / 1e6 : null;
        t.sim = { ok: !v?.err, slot: sim?.context?.slot ?? 0, usdcOut: usdcOut ?? r2(quoteUsd),
          outSource: usdcOut != null ? 'simulated balance' : 'quote', units: v?.unitsConsumed ?? null,
          ...(v?.err ? { error: JSON.stringify(v.err).slice(0, 120) } : {}) };
        if (t.sim.ok) { soldUsd += t.sim.usdcOut ?? 0; sold++; }
      }
      out({ type: 'tick', ...t });
      if (d.action === 'STOP') { stopped = d.reason; break; }
      waits = d.action === 'WAIT' ? waits + 1 : 0;
      if (waits >= 2) break;   // two waits in a row: the pool needs real time to refill
      await sleep(GAP_MS);
    }
    out({ type: 'done', sold, checked: ticks, soldUsd: r2(soldUsd), stopped, sources: sourcesNow(),
      waiting: !stopped && sold === 0 ? 'no slice sold: the agent would keep checking every interval' : null,
      sellAllUsd: p.sellAllUsd, perSliceSellAllUsd: r2(p.sellAllUsd / p.slices),
      note: 'dry run: real swap transactions for this wallet, simulated on mainnet, never signed. time between slices compressed.' });
  } catch (err) {
    out({ type: 'done', error: /no route/.test(String(err)) ? 'no route to USDC right now' : 'agent run failed' });
  }
  res.end();
}
