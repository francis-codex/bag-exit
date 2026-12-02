// Turns a sell plan into Jupiter Trigger v2 DCA params. Pure maths, no network.
// Jupiter rules: >= 2 rounds, each round >= $10 of input value (we keep $10.20 headroom),
// interval 60s..1y, transfer-fee and transfer-hook mints rejected.
export const ROUND_MIN_USD = 10.2;
export const INTERVAL_MIN = 60, INTERVAL_MAX = 31_536_000;

export type DcaIn = { amount: number; decimals: number; markUsd: number; slices: number; intervalSec: number;
  transferFeeBps: number; unsafe: string[] };
export type Dca = { orderCount: number; intervalSeconds: number; inputAmount: string; decimals: number; roundUsd: number; clamped: boolean };

// atoms floored with a 1e-9 trim, so float noise never asks for more than the wallet holds
export function toAtoms(amount: number, decimals: number): bigint {
  const scaled = amount * 10 ** decimals * (1 - 1e-9);
  return scaled >= 1 ? BigInt(Math.floor(scaled)) : 0n;
}

export function dcaParams(i: DcaIn): Dca | { error: string } {
  if (i.transferFeeBps > 0) return { error: 'token charges a transfer fee: Jupiter DCA rejects it' };
  if (i.unsafe.includes('transfer-hook')) return { error: 'token has a transfer hook: Jupiter DCA rejects it' };
  if (!(i.markUsd >= 2 * ROUND_MIN_USD)) return { error: `under $${(2 * ROUND_MIN_USD).toFixed(2)}: too small for 2 DCA rounds` };
  const atoms = toAtoms(i.amount, i.decimals);
  if (atoms < 2n) return { error: 'balance too small to split' };
  const maxRounds = Math.floor(i.markUsd / ROUND_MIN_USD);
  const want = Math.max(2, Math.round(i.slices));
  const orderCount = Math.min(want, maxRounds);
  // fewer rounds than planned: keep the same total duration
  const total = i.intervalSec * want;
  const intervalSeconds = Math.min(INTERVAL_MAX, Math.max(INTERVAL_MIN, Math.round(orderCount === want ? i.intervalSec : total / orderCount)));
  return { orderCount, intervalSeconds, inputAmount: atoms.toString(), decimals: i.decimals,
    roundUsd: Math.round(i.markUsd / orderCount * 100) / 100, clamped: orderCount !== want || intervalSeconds !== Math.round(i.intervalSec) };
}
