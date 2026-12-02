import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { env } from './env.ts';

// CoinGecko onchain lookups. INTERNAL ONLY: these fields steer the engine and are never returned
// to callers (licence: no raw CoinGecko data in public output). Every call is counted in the
// collector's shared daily budget so the engine and collector never overrun the plan together.

const API = 'https://pro-api.coingecko.com/api/v3';
const TTL_MS = 60 * 60_000;            // < 24h, refreshed every run (Terms 6.1)
const DB = process.env.LONGTAIL_DB ?? `${homedir()}/longtail/data/trades.db`;

let db: DatabaseSync | null = null;
function spend(n = 1) {
  try {
    db ??= new DatabaseSync(DB);
    db.exec('PRAGMA busy_timeout=30000');
    const day = new Date().toISOString().slice(0, 10);
    db.prepare('INSERT INTO calls VALUES(?,?) ON CONFLICT(day) DO UPDATE SET n=n+?').run(day, n, n);
  } catch {}                            // no shared DB (e.g. a hosted worker): counting is best-effort
}

const cache = new Map<string, { at: number; v: any }>();
async function cg(path: string): Promise<any> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
  for (let attempt = 0; attempt < 4; attempt++) {
    spend();
    const r = await fetch(API + path, { headers: { 'x-cg-pro-api-key': env('CG_KEY') } });
    if (r.status === 429) { await new Promise(s => setTimeout(s, 1500 * (attempt + 1))); continue; }
    if (!r.ok) throw new Error(`coingecko ${r.status} ${path.split('?')[0]}`);
    const v = await r.json();
    cache.set(path, { at: Date.now(), v });
    return v;
  }
  throw new Error('coingecko rate limited');
}

const f = (x: unknown) => { const n = Number(x); return Number.isFinite(n) ? n : null; };
const id = (r: any) => (r?.data?.id ?? '').replace(/^solana_/, '');

export type PoolRef = { address: string; dex: string; base: string; quote: string; reserveUsd: number; createdAt: number | null };

export async function topPools(mint: string): Promise<PoolRef[]> {
  const j = await cg(`/onchain/networks/solana/tokens/${mint}/pools?page=1`);
  return (j.data ?? []).map((x: any) => ({
    address: x.attributes.address, dex: id(x.relationships?.dex), base: id(x.relationships?.base_token),
    quote: id(x.relationships?.quote_token), reserveUsd: f(x.attributes.reserve_in_usd) ?? 0,
    createdAt: x.attributes.pool_created_at ? Date.parse(x.attributes.pool_created_at) : null,
  })).sort((a: PoolRef, b: PoolRef) => b.reserveUsd - a.reserveUsd);
}

export type TokenRisk = { top10Pct: number | null; holders: number | null };
export async function tokenRisk(mint: string): Promise<TokenRisk> {
  try {
    const a = (await cg(`/onchain/networks/solana/tokens/${mint}/info`)).data?.attributes ?? {};
    const d = a.holders?.distribution_percentage ?? {};
    return { top10Pct: f(d.top_10), holders: f(a.holders?.count) };
  } catch { return { top10Pct: null, holders: null }; }
}

// Wallet holdings (Analyst plan). Internal: callers get mint + amount; the USD value is only used to rank.
export type Holding = { mint: string; symbol: string; amount: number; valueUsd: number };
export async function walletBalances(address: string): Promise<Holding[]> {
  const j = await cg(`/onchain/wallets/${address}/balances?networks=solana`);
  return (j.data?.attributes?.balances ?? []).map((b: any) => ({
    mint: b.token_type === 'native' ? 'native' : b.address, symbol: String(b.symbol ?? '?').slice(0, 16),
    amount: f(b.balance) ?? 0, valueUsd: f(b.value_usd) ?? 0,
  }));
}

// Last 30 daily closes for a pool, oldest first. Internal: used only to compute volatility.
export async function dailyCloses(pool: string): Promise<number[]> {
  try {
    const j = await cg(`/onchain/networks/solana/pools/${pool}/ohlcv/day?aggregate=1&limit=30`);
    return (j.data?.attributes?.ohlcv_list ?? []).map((r: any[]) => Number(r[4])).filter((x: number) => x > 0).reverse();
  } catch { return []; }
}

// Net buy flow into a pool, USD per hour, over the last 24h of trades (or the window the
// 300 most recent trades cover). Internal: drives the sell-plan refill model only.
export type Flow = { netUsdPerHour: number; buyUsdPerHour: number; hours: number; trades: number };
export async function poolFlow24h(pool: string): Promise<Flow | null> {
  try {
    const since = Date.now() - 864e5;
    let buy = 0, sell = 0, oldest = Date.now(), n = 0, cur: string | null = null;
    for (let page = 0; page < 8; page++) {
      const j = await cg(`/onchain/networks/solana/pools/${pool}/trades?trading_period=30d&per_page=300` + (cur ? `&cursor=${cur}` : ''));
      for (const r of j.data ?? []) {
        const a = r.attributes ?? {}; const t = Date.parse(a.block_timestamp);
        if (!(t >= since)) continue;
        const v = f(a.volume_in_usd) ?? 0; n++;
        if (a.kind === 'buy') buy += v; else if (a.kind === 'sell') sell += v;
        if (t < oldest) oldest = t;
      }
      cur = j.meta?.next_cursor ?? null;
      if (!cur || oldest <= since + 60_000) break;
    }
    if (!n) return null;
    const hours = Math.min(24, Math.max(0.25, (Date.now() - oldest) / 36e5));
    return { netUsdPerHour: (buy - sell) / hours, buyUsdPerHour: buy / hours, hours, trades: n };
  } catch { return null; }
}
