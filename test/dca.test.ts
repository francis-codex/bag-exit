import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dcaParams, toAtoms, ROUND_MIN_USD, INTERVAL_MIN, type Dca } from '../lib/dca.ts';
import { allowed } from '../api/jup.ts';

const base = { amount: 1_000_000, decimals: 6, markUsd: 13_000, slices: 38, intervalSec: 8280, transferFeeBps: 0, unsafe: [] as string[] };
const ok = (d: ReturnType<typeof dcaParams>): Dca => { assert.ok(!('error' in d), JSON.stringify(d)); return d as Dca; };

test('plan passes through when rounds are big enough', () => {
  const d = ok(dcaParams(base));
  assert.equal(d.orderCount, 38);
  assert.equal(d.intervalSeconds, 8280);
  assert.ok(BigInt(d.inputAmount) <= 1_000_000_000_000n && BigInt(d.inputAmount) > 999_990_000_000n);
  assert.equal(d.clamped, false);
});

test('small bag cuts rounds to keep each over $10, same total duration', () => {
  const d = ok(dcaParams({ ...base, markUsd: 50, slices: 10, intervalSec: 600 }));
  assert.equal(d.orderCount, 4);
  assert.ok(d.roundUsd >= ROUND_MIN_USD);
  assert.equal(d.intervalSeconds, 1500);
  assert.equal(d.clamped, true);
});

test('at least 2 rounds and 60s interval', () => {
  const d = ok(dcaParams({ ...base, slices: 1, intervalSec: 5 }));
  assert.equal(d.orderCount, 2);
  assert.equal(d.intervalSeconds, INTERVAL_MIN);
});

test('refusals', () => {
  assert.match((dcaParams({ ...base, transferFeeBps: 50 }) as any).error, /transfer fee/);
  assert.match((dcaParams({ ...base, unsafe: ['transfer-hook'] }) as any).error, /transfer hook/);
  assert.match((dcaParams({ ...base, markUsd: 15 }) as any).error, /too small/);
});

test('atoms never exceed the balance', () => {
  for (const [a, d] of [[0.1 + 0.2, 9], [123.456789, 6], [1e9, 6], [0.3, 1]] as const)
    assert.ok(Number(toAtoms(a, d)) <= a * 10 ** d);
  assert.equal(toAtoms(0, 6), 0n);
});

test('proxy allowlist', () => {
  assert.ok(allowed('POST', 'auth/challenge'));
  assert.ok(allowed('GET', 'vault/register'));
  assert.ok(allowed('POST', 'orders/dca/cancel/abc-123'));
  assert.ok(allowed('GET', 'orders/history/dca'));
  assert.ok(!allowed('GET', 'auth/challenge'));
  assert.ok(!allowed('POST', 'orders/price'));
  assert.ok(!allowed('POST', 'orders/dca/cancel/../../swap'));
  assert.ok(!allowed('GET', '../swap/v1/quote'));
});
