// GET /api/scan?address=<solana address>
// Streams NDJSON: one `start` line, one `row` per holding as it is priced, then `done` with the headline.
// Output is our computed numbers only (exit value, haircut, grade, risk band). No raw CoinGecko fields.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { signShare } from '../lib/share.ts';
import { tracked, sourcesNow } from '../lib/sources.ts';
import { walletBalances, prewarmPrices, tokenRisk, mintInfo, dailyCloses, USDC } from '../vendor/exitvalue/src/index.ts';
import { exitFor, LIVE_CHECKS } from '../lib/check.ts';
import { riskBand, type Risk } from '../lib/risk.ts';
import { registry, cleanAdvisory, type Registry } from '../lib/registry.ts';

export const SAMPLE_WALLET = '4YsjqttH2XRzeniQviMLJHHcZaBiP1SxsnaJ88VxY4qj';
export const MAX_HOLDINGS = 20;
const MIN_USD = 1;
const WSOL = 'So11111111111111111111111111111111111111112';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCE8BenwNYB';
const CASH = new Set(['native', WSOL, USDC, USDT]);   // deep enough that exit value = mark value

export type Row = {
  mint: string; symbol: string; amount: number;
  markUsd: number; exitUsd: number; haircutPct: number; impactPct: number | null;
  method: 'cash' | 'local-cp' | 'routed-quote' | 'no-route';
  grade: 'A' | 'B' | 'C' | 'D'; gradeReasons: string[];
  checked: boolean; jupiterGapPct: number | null;
  risk: Risk;
  registry?: Registry | null;   // Solana Foundation token registry (tokens.xyz); null = not checked
};
export type Summary = { markUsd: number; exitUsd: number; haircutPct: number; holdings: number; noRoute: number; skipped: number };

const num = (x: number, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : 0);
const clampPct = (x: number) => num(Math.min(100, Math.max(0, x)));

// A registry warning (hacked, depegged, blocked) outranks our own risk read.
export function withRegistry(r: Row, reg: Registry | undefined): Row {
  if (!reg) return { ...r, registry: null };
  const a = reg.advisory;
  if (!a || a.status === 'caution') return { ...r, registry: reg, risk: a ? { ...r.risk, reasons: [`registry caution: ${a.reason}`, ...r.risk.reasons] } : r.risk };
  return { ...r, registry: reg, risk: { band: 'extreme', reasons: [`registry ${a.status}: ${a.reason}`, ...r.risk.reasons] } };
}

// The only shape that leaves the server. Every field is set explicitly, so nothing upstream leaks through.
export function toRow(r: Row): Row {
  return {
    mint: r.mint, symbol: r.symbol, amount: r.amount,
    markUsd: num(r.markUsd), exitUsd: num(Math.min(r.exitUsd, r.markUsd)), haircutPct: clampPct(r.haircutPct),
    impactPct: r.impactPct == null || !Number.isFinite(r.impactPct) ? null : num(r.impactPct),
    method: r.method, grade: r.grade, gradeReasons: r.gradeReasons.slice(0, 6),
    checked: r.checked, jupiterGapPct: r.jupiterGapPct == null ? null : num(r.jupiterGapPct),
    risk: { band: r.risk.band, reasons: r.risk.reasons.slice(0, 4) },
    registry: r.registry ? { listed: !!r.registry.listed, grade: r.registry.grade ?? null,
      score: Number.isFinite(r.registry.score) ? r.registry.score : null, advisory: cleanAdvisory(r.registry.advisory) } : null,
  };
}

export function summarize(rows: Row[], skipped = 0): Summary {
  const markUsd = rows.reduce((a, r) => a + r.markUsd, 0);
  const exitUsd = rows.reduce((a, r) => a + r.exitUsd, 0);
  return {
    markUsd: num(markUsd), exitUsd: num(exitUsd), haircutPct: markUsd > 0 ? clampPct((1 - exitUsd / markUsd) * 100) : 0,
    holdings: rows.length, noRoute: rows.filter(r => r.method === 'no-route').length, skipped,
  };
}

export const isAddress = (a: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);

async function priceOne(h: { mint: string; symbol: string; amount: number; valueUsd: number }, rank: number): Promise<Row> {
  if (CASH.has(h.mint)) {
    return { mint: h.mint, symbol: h.symbol, amount: h.amount, markUsd: h.valueUsd, exitUsd: h.valueUsd, haircutPct: 0,
      impactPct: 0, method: 'cash', grade: 'A', gradeReasons: [], checked: false, jupiterGapPct: null, risk: { band: 'low', reasons: [] } };
  }
  const check = rank < LIVE_CHECKS;
  const [risk, [mi]] = await Promise.all([tokenRisk(h.mint).catch(() => ({ top10Pct: null })), mintInfo([h.mint]).catch(() => [null])]);
  try {
    const e = await exitFor(h.mint, h.amount, check);
    const closes = e.pool ? await dailyCloses(e.pool.address) : [];
    return {
      mint: h.mint, symbol: h.symbol, amount: h.amount, markUsd: e.markUsd, exitUsd: e.netUsd, haircutPct: e.haircutPct,
      impactPct: e.impactPct, method: e.method, grade: e.grade.grade, gradeReasons: e.grade.reasons,
      checked: check && (e.method === 'routed-quote' || e.jupiterGapPct != null), jupiterGapPct: e.jupiterGapPct,
      risk: riskBand({ closes, top10Pct: risk.top10Pct, mintAuthority: !!mi?.mintAuthority, freezeAuthority: !!mi?.freezeAuthority }),
    };
  } catch {
    return { mint: h.mint, symbol: h.symbol, amount: h.amount, markUsd: h.valueUsd, exitUsd: 0, haircutPct: 100, impactPct: null,
      method: 'no-route', grade: 'D', gradeReasons: ['no route to USDC right now'], checked: check, jupiterGapPct: null,
      risk: riskBand({ closes: [], top10Pct: risk.top10Pct, mintAuthority: !!mi?.mintAuthority, freezeAuthority: !!mi?.freezeAuthority }) };
  }
}

export async function scan(address: string, onRow: (r: Row) => void = () => {}, onStart: (n: number, skipped: number) => void = () => {}): Promise<{ rows: Row[]; summary: Summary }> {
  const all = (await walletBalances(address)).filter(h => h.amount > 0 && h.valueUsd >= MIN_USD).sort((a, b) => b.valueUsd - a.valueUsd);
  const picked = all.slice(0, MAX_HOLDINGS);
  const skipped = all.length - picked.length;
  onStart(picked.length, skipped);
  const [, reg] = await Promise.all([
    prewarmPrices(picked.filter(h => !CASH.has(h.mint)).map(h => h.mint).concat(WSOL)),
    registry(picked.map(h => (h.mint === 'native' ? WSOL : h.mint))).catch(() => new Map<string, Registry>()),
  ]);
  const rows: Row[] = [];
  let next = 0;
  const worker = async () => {
    while (next < picked.length) {
      const i = next++;
      const h = picked[i];
      const row = toRow(withRegistry(await priceOne(h, i), reg.get(h.mint === 'native' ? WSOL : h.mint)));
      rows.push(row); onRow(row);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  rows.sort((a, b) => b.markUsd - a.markUsd);
  return { rows, summary: summarize(rows, skipped) };
}

export default (req: IncomingMessage, res: ServerResponse) => tracked(() => handler(req, res));
async function handler(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url ?? '/', 'http://x');
  const address = (u.searchParams.get('address') ?? '').trim() || SAMPLE_WALLET;
  if (!isAddress(address)) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":"not a Solana address"}'); return; }
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const line = (o: unknown) => res.write(JSON.stringify(o) + '\n');
  try {
    const { rows, summary } = await scan(address, r => line({ type: 'row', row: r }), (n, skipped) => line({ type: 'start', address, holdings: n, skipped }));
    const bags = rows.filter(r => r.method !== 'cash');
    const share = bags.length ? signShare({ m: bags.reduce((a, r) => a + r.markUsd, 0), e: bags.reduce((a, r) => a + r.exitUsd, 0), n: bags.length, t: Date.now() / 1000 }) : null;
    line({ type: 'done', summary, share, sources: sourcesNow() });
  } catch (e) {
    line({ type: 'error', error: String((e as Error).message ?? e).replace(/coingecko \d+.*/, 'wallet lookup failed') });
  }
  res.end();
}
