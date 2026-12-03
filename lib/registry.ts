// Solana Foundation token registry (tokens.xyz). Tells us if a coin is a registered, known asset,
// its risk grade, and any live warning (compromised, depegged, blocked). Fail-soft: on any error the
// scan carries on and the row just shows "unknown".
import { env } from '../vendor/exitvalue/src/env.ts';

const API = 'https://api.tokens.xyz/v1/assets';
export type Advisory = { status: 'caution' | 'compromised' | 'blocked'; reason: string };
export type Registry = { listed: boolean; grade: 'A' | 'B' | 'C' | null; score: number | null; advisory: Advisory | null };

function key(): string | null { try { return env('TOKENS_API_KEY'); } catch { return null; } }

async function get(path: string, k: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(`${API}${path}`, { ...init, headers: { 'x-api-key': k, 'content-type': 'application/json' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`tokens ${r.status}`);
  return r.json();
}

export function cleanAdvisory(a: any): Advisory | null {
  if (!a || !['caution', 'compromised', 'blocked'].includes(a.status)) return null;
  return { status: a.status, reason: String(a.reason ?? '').slice(0, 200) };
}

// One batch call says which mints are registered; risk is then read only for those (usually a handful).
export async function registry(mints: string[]): Promise<Map<string, Registry>> {
  const out = new Map<string, Registry>();
  const k = key();
  if (!k || !mints.length) return out;
  const snaps: { address: string; token: unknown }[] = [];
  for (let i = 0; i < mints.length; i += 250) {
    snaps.push(...await get('/market-snapshots', k, { method: 'POST', body: JSON.stringify({ mints: mints.slice(i, i + 250) }) }));
  }
  const listed = snaps.filter(s => s?.token).map(s => s.address);
  for (const s of snaps) if (s?.address) out.set(s.address, { listed: !!s.token, grade: null, score: null, advisory: null });
  await Promise.all(listed.map(async m => {
    try {
      const r = await get(`/risk-summary?mint=${m}`, k);
      const g = ['A', 'B', 'C'].includes(r?.grade) ? r.grade : null;
      out.set(m, { listed: true, grade: g, score: Number.isFinite(r?.score) ? r.score : null, advisory: cleanAdvisory(r?.advisory) });
    } catch { /* keep listed, unknown grade */ }
  }));
  return out;
}
