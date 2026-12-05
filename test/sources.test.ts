import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, tracked, sourcesNow } from '../lib/sources.ts';

test('classify strips addresses, keys and queries', () => {
  assert.deepEqual(classify('https://pro-api.coingecko.com/api/v3/onchain/wallets/7Pkk1111111111111111111111111111111111111/balances?networks=solana'),
    { source: 'coingecko', endpoint: '/onchain/wallets/:addr/balances' });
  assert.deepEqual(classify('https://lite-api.jup.ag/swap/v1/quote?inputMint=x'), { source: 'jupiter', endpoint: '/swap/v1/quote' });
  assert.deepEqual(classify('https://rpc.example/?api-key=secret', '{"jsonrpc":"2.0","method":"simulateTransaction"}'),
    { source: 'rpc', endpoint: 'simulateTransaction' });
  assert.equal(classify('https://example.com/x'), null);
});

test('calls are counted per request and never mix across requests', async () => {
  const orig = (globalThis as any).fetch;
  const call = (u: string) => fetch(u).catch(() => null);
  const [a, b] = await Promise.all([
    tracked(async () => { await call('https://pro-api.coingecko.com/api/v3/onchain/x'); await call('https://pro-api.coingecko.com/api/v3/onchain/x'); return sourcesNow(); }),
    tracked(async () => { await call('https://lite-api.jup.ag/price/v3'); return sourcesNow(); }),
  ]);
  const get = (s: any[], k: string) => s.find(x => x.source === k);
  assert.equal(get(a, 'coingecko').calls, 2); assert.equal(get(a, 'jupiter').calls, 0);
  assert.equal(get(b, 'jupiter').calls, 1); assert.equal(get(b, 'coingecko').calls, 0);
  assert.deepEqual(get(a, 'coingecko').endpoints, ['/onchain/x']);
  assert.equal(sourcesNow().every(s => s.calls === 0), true);   // outside a request: nothing tracked
  void orig;
});
