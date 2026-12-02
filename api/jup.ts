// /api/jup/<path> -> https://api.jup.ag/trigger/v2/<path>. Allowlisted paths only.
// The user's wallet signs everything in the browser; this only adds the server-side key.
import type { IncomingMessage, ServerResponse } from 'node:http';

const BASE = 'https://api.jup.ag/trigger/v2/';
const ID = '[A-Za-z0-9_-]{1,80}';
const ALLOW: [string, RegExp][] = [
  ['POST', /^auth\/(challenge|verify|refresh)$/],
  ['GET', /^vault(\/register)?$/],
  ['POST', /^deposit\/craft$/],
  ['POST', /^orders\/dca$/],
  ['POST', new RegExp(`^orders/dca/(cancel|confirm-cancel)/${ID}$`)],
  ['GET', new RegExp(`^orders/history/dca(/${ID})?$`)],
];
const MAX_BODY = 16 * 1024;

export function allowed(method: string, path: string): boolean {
  return ALLOW.some(([m, re]) => m === method && re.test(path));
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const u = new URL(req.url ?? '/', 'http://x');
  const path = u.pathname.replace(/^\/api\/jup\//, '');
  const method = req.method ?? 'GET';
  const send = (code: number, body: string) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(body); };
  if (!allowed(method, path)) return send(403, '{"error":"path not allowed"}');
  let body: string | undefined;
  if (method === 'POST') {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MAX_BODY) return send(413, '{"error":"body too large"}'); chunks.push(c as Buffer); }
    body = Buffer.concat(chunks).toString('utf8') || '{}';
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const auth = req.headers.authorization;
  if (auth && /^Bearer [\w.\-]+$/.test(auth)) headers.authorization = auth;
  if (process.env.JUP_API_KEY) headers['x-api-key'] = process.env.JUP_API_KEY;
  const q = path.startsWith('orders/history/') ? u.search : '';
  try {
    const r = await fetch(BASE + path + q, { method, headers, body, signal: AbortSignal.timeout(30_000) });
    send(r.status, await r.text());
  } catch { send(502, '{"error":"jupiter unreachable"}'); }
}
