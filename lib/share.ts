// Signed share token: the card shows numbers our server computed, never numbers typed into a URL.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type ShareData = { m: number; e: number; n: number; t: number }; // bags mark USD, bags exit USD, bag count, unix seconds
// Set CARD_SECRET in production. Dev falls back to a per-process secret (links die on restart).
const SECRET = process.env.CARD_SECRET || randomBytes(32).toString('hex');
const mac = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url').slice(0, 22);

export function signShare(d: ShareData, secret = SECRET): string {
  const clean = { m: Math.round(d.m), e: Math.round(d.e), n: Math.round(d.n), t: Math.round(d.t) };
  const body = Buffer.from(JSON.stringify(clean)).toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

export function readShare(token: string | null, secret = SECRET): ShareData | null {
  if (!token || token.length > 300) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(mac(body, secret)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const ok = [d.m, d.e, d.n, d.t].every(x => Number.isFinite(x) && x >= 0) && d.e <= d.m * 1.5;
    return ok ? { m: d.m, e: d.e, n: d.n, t: d.t } : null;
  } catch { return null; }
}

export const fmtUsd = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
export function cardText(d: ShareData | null) {
  if (!d || d.m <= 0) return { top: 'bag exit', big: 'what do your bags actually sell for?', sub: 'paste any solana address' };
  const cut = Math.max(0, (1 - d.e / d.m) * 100);
  return { top: `my long-tail bags · ${d.n} tokens`, big: `${fmtUsd(d.m)} on paper, ${fmtUsd(d.e)} real`, sub: `−${cut.toFixed(1)}% if i sold it all right now`, cut };
}
