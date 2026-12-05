import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, tokenAmount, RULES, type Seen } from '../lib/agent.ts';

const base: Seen = { sliceImpactPct: 1.9, planImpactPct: 2, limitPct: 2, quoteUsd: 300, estimateUsd: 302,
  planSliceUsd: 298, netUsdPerHour: 40, quoteAgeMs: 500 };

test('sells when impact, data and flow all check out', () => {
  assert.equal(decide(base).action, 'SELL');
});

test('waits when the slice would move the price past the limit', () => {
  assert.equal(decide({ ...base, sliceImpactPct: 2.5 }).action, 'WAIT');
  assert.equal(decide({ ...base, sliceImpactPct: 2 * RULES.limitSlack - 0.01 }).action, 'SELL');
});

test('waits while sellers outpace buyers', () => {
  assert.equal(decide({ ...base, netUsdPerHour: -10 }).action, 'WAIT');
});

test('stops when liquidity is pulled', () => {
  const d = decide({ ...base, sliceImpactPct: 10 });
  assert.equal(d.action, 'STOP');
  assert.match(d.reason, /liquidity pulled/);
});

test('stops when jupiter and our estimate disagree', () => {
  assert.equal(decide({ ...base, quoteUsd: 280 }).action, 'STOP');
});

test('stops when the price moved since the plan', () => {
  assert.equal(decide({ ...base, quoteUsd: 250, estimateUsd: 250 }).action, 'STOP');
});

test('refuses a stale quote', () => {
  assert.equal(decide({ ...base, quoteAgeMs: 31_000 }).action, 'STOP');
});

test('reads an spl token account amount', () => {
  const b = Buffer.alloc(165); b.writeBigUInt64LE(297_163_983n, 64);
  assert.equal(tokenAmount(b.toString('base64')), 297_163_983n);
  assert.equal(tokenAmount(Buffer.alloc(10).toString('base64')), null);
});
