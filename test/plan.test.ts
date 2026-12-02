import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, virtualPool, DCA_MIN_SLICE_USD, type Plan } from '../lib/plan.ts';
import { sellCp } from '../vendor/exitvalue/src/index.ts';

// thin pumpswap-like pool: 300M tokens vs $30k, 30 bps out
const pool = { rIn: 300e6, rOut: 30_000, feeInBps: 0, feeOutBps: 30 };
const ok = (p: ReturnType<typeof buildPlan>): Plan => { assert.ok(!('error' in p), JSON.stringify(p)); return p as Plan; };

test('slices sum to the holding and stay under the limit', () => {
  const amount = 60e6;   // ~$6k bag in a $30k pool
  const p = ok(buildPlan({ pool, amount, limitPct: 2, refillUsdPerHour: 200 }));
  assert.ok(Math.abs(p.sliceTokens * p.slices - amount) / amount < 1e-9);
  assert.ok(sellCp(pool, p.sliceTokens).impactPct <= 2 + 1e-9);
  assert.ok(p.sliceUsd >= DCA_MIN_SLICE_USD);
  assert.ok(p.slices >= 2);
});

test('refill makes the plan beat selling all, capped at mark net of fees', () => {
  const amount = 60e6, px = pool.rOut / pool.rIn;
  const p = ok(buildPlan({ pool, amount, limitPct: 2, refillUsdPerHour: 200 }));
  assert.equal(p.sellAllUsd, Math.round(sellCp(pool, amount).out * 100) / 100);
  assert.ok(p.upliftUsd > 0, 'uplift');
  assert.ok(p.planUsd <= amount * px * (1 - 0.003) + 0.01, 'above mark');
  assert.equal(p.refill, 'net-buy-flow');
});

test('no net buying: no refill, plan equals sell-all minus nothing', () => {
  const p = ok(buildPlan({ pool, amount: 60e6, limitPct: 2, refillUsdPerHour: -50 }));
  assert.equal(p.refill, 'none');
  assert.ok(Math.abs(p.upliftUsd) < 0.05);
  assert.ok(p.flags.some(f => f.includes('no refill')));
});

test('DCA minimum: tiny bags refused, small slices raised to $10', () => {
  assert.ok('error' in buildPlan({ pool, amount: 100_000, limitPct: 2, refillUsdPerHour: 100 }));   // $10 bag
  const deep = { rIn: 1e6, rOut: 100, feeInBps: 0, feeOutBps: 0 };   // $100 pool, $50 bag at 0.1% limit
  const p = ok(buildPlan({ pool: deep, amount: 5e5, limitPct: 0.1, refillUsdPerHour: 10 }));
  assert.ok(p.sliceUsd >= DCA_MIN_SLICE_USD - 1e-9);
  assert.ok(p.flags.some(f => f.includes('DCA minimum')));
});

test('interval clamps to 60s..24h', () => {
  const fast = ok(buildPlan({ pool, amount: 60e6, limitPct: 2, refillUsdPerHour: 1e9 }));
  assert.equal(fast.intervalSec, 60);
  const slow = ok(buildPlan({ pool, amount: 60e6, limitPct: 2, refillUsdPerHour: 0.01 }));
  assert.equal(slow.intervalSec, 86_400);
});

test('virtual pool reproduces the quoted impact', () => {
  const v = virtualPool(1000, 10, 2)!;
  assert.ok(Math.abs(sellCp(v, 1000).impactPct - 10) < 1e-9);
  assert.equal(virtualPool(1000, 0, 2), null);
});
