// Exit value per holding. The top N holdings by value get a live Jupiter check (the engine paces
// Jupiter at 1 request a second); the rest use local maths only. Results cached 60s per mint+amount.
import { exitValue, type Exit } from '../vendor/exitvalue/src/index.ts';

export const LIVE_CHECKS = 10;
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; v: Promise<Exit> }>();

export function exitFor(mint: string, amount: number, check: boolean): Promise<Exit> {
  const key = `${mint}:${amount}:${check ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
  const v = exitValue(mint, amount, { check, probe: check });
  v.catch(() => cache.delete(key));
  cache.set(key, { at: Date.now(), v });
  return v;
}
