// Local dev server: static page + /api/scan. Hosted deploy (3c) maps the same handler.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import scan from './api/scan.ts';
import plan from './api/plan.ts';

const PORT = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
  if (req.url?.startsWith('/api/scan')) return scan(req, res);
  if (req.url?.startsWith('/api/plan')) return plan(req, res);
  if (req.url === '/' || req.url?.startsWith('/?')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(await readFile(new URL('./public/index.html', import.meta.url)));
  }
  res.writeHead(404).end();
}).listen(PORT, () => console.log(`bag exit on http://localhost:${PORT}`));
