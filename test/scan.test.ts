import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRow, summarize, isAddress, scan, SAMPLE_WALLET, MAX_HOLDINGS, type Row } from '../api/scan.ts';
import { riskBand, dailyVolPct } from '../lib/risk.ts';

const RAW_CG_FIELDS = ['price_usd', 'value_usd', 'total_reserve_in_usd', 'coingecko_coin_id', 'h24_price_change_percentage', 'balance_raw', 'top10Pct', 'reserveUsd'];

const base: Row = {
  mint: 'Mint1111111111111111111111111111111111111111', symbol: 'BAG', amount: 1000, markUsd: 100, exitUsd: 80, haircutPct: 20,
  impactPct: 18, method: 'local-cp', grade: 'B', gradeReasons: ['x'], checked: true, jupiterGapPct: 0.1, risk: { band: 'low', reasons: [] },
};

function invariants(r: Row) {
  assert.ok(r.exitUsd <= r.markUsd + 1e-9, `exit ${r.exitUsd} > mark ${r.markUsd}`);
  assert.ok(r.haircutPct >= 0 && r.haircutPct <= 100, `haircut ${r.haircutPct}`);
  assert.ok(['A', 'B', 'C', 'D'].includes(r.grade));
  assert.ok(['low', 'medium', 'high', 'extreme'].includes(r.risk.band));
}

test('toRow whitelists fields and clamps', () => {
  const leaky = { ...base, exitUsd: 120, haircutPct: -3, price_usd: '1', coingecko_coin_id: 'x' } as unknown as Row;
  const r = toRow(leaky);
  invariants(r);
  assert.equal(r.exitUsd, 100);
  assert.equal(r.haircutPct, 0);
  const s = JSON.stringify(r);
  for (const f of RAW_CG_FIELDS) assert.ok(!s.includes(f), `raw field ${f} leaked`);
});

test('summarize totals and headline haircut', () => {
  const s = summarize([toRow(base), toRow({ ...base, method: 'no-route', exitUsd: 0, haircutPct: 100 })], 2);
  assert.equal(s.markUsd, 200); assert.equal(s.exitUsd, 80); assert.equal(s.haircutPct, 60);
  assert.equal(s.noRoute, 1); assert.equal(s.skipped, 2);
});

test('address check', () => {
  assert.ok(isAddress(SAMPLE_WALLET));
  assert.ok(!isAddress('0xabc')); assert.ok(!isAddress('O0Il' + 'a'.repeat(40)));
});

test('risk band', () => {
  const flat = Array.from({ length: 30 }, (_, i) => 1 + i * 0.001);
  assert.equal(riskBand({ closes: flat, top10Pct: 20, mintAuthority: false, freezeAuthority: false }).band, 'low');
  const wild = Array.from({ length: 30 }, (_, i) => (i % 2 ? 1 : 1.5));
  assert.ok(dailyVolPct(wild)! > 15);
  assert.equal(riskBand({ closes: wild, top10Pct: 90, mintAuthority: true, freezeAuthority: false }).band, 'extreme');
});

test('live: sample wallet scans in under 60s', { skip: !process.env.LIVE, timeout: 90_000 }, async () => {
  const t = Date.now();
  const { rows, summary } = await scan(SAMPLE_WALLET);
  const secs = (Date.now() - t) / 1000;
  assert.ok(rows.length > 0 && rows.length <= MAX_HOLDINGS);
  rows.forEach(invariants);
  const s = JSON.stringify({ rows, summary });
  for (const f of RAW_CG_FIELDS) assert.ok(!s.includes(f), `raw field ${f} leaked`);
  assert.ok(summary.exitUsd <= summary.markUsd);
  assert.ok(secs < 60, `took ${secs}s`);
});

test('registry advisory escalates risk and survives toRow', async () => {
  const { withRegistry } = await import('../api/scan.ts');
  const hit = toRow(withRegistry(base, { listed: true, grade: 'C', score: 40, advisory: { status: 'compromised', reason: 'mint key leaked' } }));
  assert.equal(hit.risk.band, 'extreme');
  assert.match(hit.risk.reasons[0], /registry compromised/);
  assert.equal(hit.registry?.grade, 'C');
  const none = toRow(withRegistry(base, undefined));
  assert.equal(none.registry, null);
  const bad = toRow({ ...base, registry: { listed: true, grade: null, score: null, advisory: { status: 'weird', reason: 'x' } as any } });
  assert.equal(bad.registry?.advisory, null);
});
