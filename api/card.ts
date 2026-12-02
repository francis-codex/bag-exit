// GET /api/card?t=<signed token> -> 1200x630 PNG. Bad or missing token -> generic card.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { readShare, cardText } from '../lib/share.ts';

const FONT = readFileSync(new URL('../assets/Geist-Regular.ttf', import.meta.url));
const h = (type: string, style: Record<string, unknown>, children?: unknown) => ({ type, props: { style, children } });

export async function renderCard(token: string | null): Promise<Buffer> {
  const c = cardText(readShare(token));
  const tree = h('div', { width: 1200, height: 630, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
    background: '#0b0c0e', color: '#e8e9ec', padding: '72px 80px', fontSize: 32 }, [
    h('div', { display: 'flex', color: '#8b909a', fontSize: 34 }, c.top),
    h('div', { display: 'flex', flexDirection: 'column' }, [
      h('div', { display: 'flex', fontSize: 72, letterSpacing: '-0.02em', lineHeight: 1.1 }, c.big),
      h('div', { display: 'flex', marginTop: 24, fontSize: 44, color: 'cut' in c && (c.cut ?? 0) >= 20 ? '#f2555a' : '#f5b942' }, c.sub),
    ]),
    h('div', { display: 'flex', color: '#8b909a', fontSize: 28 }, 'bag exit · check yours  ·  data: coingecko · quotes: jupiter'),
  ]);
  const svg = await satori(tree as any, { width: 1200, height: 630, fonts: [{ name: 'Geist', data: FONT, weight: 400, style: 'normal' }] });
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng());
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const t = new URL(req.url ?? '/', 'http://x').searchParams.get('t');
  try {
    const png = await renderCard(t);
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400, immutable' });
    res.end(png);
  } catch { res.writeHead(500).end(); }
}
