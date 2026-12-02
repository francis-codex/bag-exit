import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signShare, readShare, cardText } from '../lib/share.ts';
import { sharePage } from '../api/share.ts';
import { renderCard } from '../api/card.ts';

const d = { m: 24247, e: 17452, n: 7, t: 1796248203 };

test('sign and read round trip', () => {
  assert.deepEqual(readShare(signShare(d, 'k'), 'k'), d);
});

test('tampered or foreign tokens are rejected', () => {
  const t = signShare(d, 'k');
  const [body, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ ...d, e: 24000 })).toString('base64url') + '.' + sig;
  assert.equal(readShare(forged, 'k'), null);
  assert.equal(readShare(t, 'other'), null);
  assert.equal(readShare(body, 'k'), null);
  assert.equal(readShare(null, 'k'), null);
  assert.equal(readShare('x'.repeat(400), 'k'), null);
});

test('card text', () => {
  const c = cardText(d);
  assert.equal(c.big, '$24,247 on paper, $17,452 real');
  assert.match(c.sub, /−28\.0%/);
  assert.equal(cardText(null).top, 'bag exit');
});

test('share page carries og tags and escapes', () => {
  const t = signShare(d);
  const html = sharePage('https://bagexit.test', t);
  assert.match(html, /og:image" content="https:\/\/bagexit\.test\/api\/card\?t=/);
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.match(sharePage('https://x', '"><script>'), /og:image" content="https:\/\/x\/api\/card"/);
});

test('card renders a png', async () => {
  const png = await renderCard(signShare(d));
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(png.length > 5000);
});
