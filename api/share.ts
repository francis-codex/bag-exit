// GET /s?t=<signed token> -> tiny page with OG/Twitter tags pointing at the card, then on to the app.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readShare, cardText } from '../lib/share.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function sharePage(origin: string, token: string | null): string {
  const d = readShare(token), c = cardText(d);
  const img = `${origin}/api/card${d && token ? '?t=' + encodeURIComponent(token) : ''}`;
  const title = d ? c.big : 'bag exit';
  const desc = d ? `${c.sub}. what do your solana bags actually sell for?` : 'what your solana bags actually sell for, right now.';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(desc)}"><meta name="twitter:image" content="${esc(img)}">
<meta http-equiv="refresh" content="0;url=/"></head><body><a href="/">check your bags</a></body></html>`;
}

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? 'localhost');
  const proto = String(req.headers['x-forwarded-proto'] ?? (host.startsWith('localhost') ? 'http' : 'https'));
  const origin = /^[\w.:-]+$/.test(host) ? `${proto === 'http' ? 'http' : 'https'}://${host}` : '';
  const t = new URL(req.url ?? '/', 'http://x').searchParams.get('t');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' });
  res.end(sharePage(origin, t));
}
