import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFresh } from '../public/stale.js';

const dca = (roundUsd: number) => ({ dca: { roundUsd, orderCount: 5, intervalSeconds: 300, inputAmount: '1', decimals: 6, clamped: false } });
const base = { scannedAt: 0, now: 60_000, oldRoundUsd: 100, limitPct: 2 };

test('fresh scan, small move: signs with the fresh plan', () => {
  const r = checkFresh({ ...base, fresh: dca(101.5) });
  assert.equal(r.ok, true); assert.equal(r.dca.roundUsd, 101.5);
});
test('scan older than 10 min: refused', () => {
  const r = checkFresh({ ...base, now: 11 * 60_000, fresh: dca(100) });
  assert.equal(r.ok, false); assert.match(r.reason, /11 min old/);
});
test('clock went backwards: refused', () => {
  assert.equal(checkFresh({ ...base, now: -1, fresh: dca(100) }).ok, false);
});
test('round value moved past the limit, either way: refused', () => {
  assert.equal(checkFresh({ ...base, fresh: dca(97.9) }).ok, false);
  assert.equal(checkFresh({ ...base, fresh: dca(102.1) }).ok, false);
});
test('fresh plan has no dca: refused with the reason', () => {
  const r = checkFresh({ ...base, fresh: { dca: null, dcaError: 'mint not found' } });
  assert.equal(r.ok, false); assert.match(r.reason, /mint not found/);
});
