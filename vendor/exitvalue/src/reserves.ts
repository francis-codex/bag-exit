import { env } from './env.ts';
import { sellCp, type CpPool } from './cp.ts';

// Reads constant-product pool state straight from chain. No CoinGecko, no Jupiter.
export const PROGRAMS = {
  RAYDIUM_V4: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
  RAYDIUM_CPMM: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
  PUMPSWAP: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',
  PUMPFUN: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
} as const;
export type CpKind = 'raydium-v4' | 'raydium-cpmm' | 'pumpswap' | 'pumpfun-curve';

const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58(bytes: Uint8Array): string {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}

let rpcId = 0;
export async function rpc<T = any>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(env('SOLANA_RPC'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    if (r.status === 429 && attempt < 4) { await new Promise(s => setTimeout(s, 500 * 2 ** attempt)); continue; }
    const j: any = await r.json();
    if (j.error) throw new Error(`rpc ${method}: ${j.error.message}`);
    return j.result;
  }
}

export async function accounts(keys: string[]): Promise<({ owner: string; data: Buffer } | null)[]> {
  const res = await rpc<any>('getMultipleAccounts', [keys, { encoding: 'base64' }]);
  return res.value.map((v: any) => v && { owner: v.owner, data: Buffer.from(v.data[0], 'base64') });
}

const pk = (d: Buffer, o: number) => b58(d.subarray(o, o + 32));
const u64 = (d: Buffer, o: number) => d.readBigUInt64LE(o);

// SPL token account: mint @0, amount u64 @64. Decimals come from the mint (u8 @44).
type Vault = { mint: string; raw: bigint };
const vault = (d: Buffer): Vault => ({ mint: pk(d, 0), raw: u64(d, 64) });

export type PoolState = {
  kind: CpKind; address: string; baseMint: string; quoteMint: string;
  base: number; quote: number; baseDecimals: number; quoteDecimals: number;
  feeInBps: number; feeOutBps: number; complete?: boolean; flags: string[];
};

const PUMPSWAP_FEE_BPS = Number(process.env.PUMPSWAP_FEE_BPS ?? 30);   // lp 20 + protocol 5 + creator 5; probed by calibration
const PUMPFUN_FEE_BPS = Number(process.env.PUMPFUN_FEE_BPS ?? 125);
const SOL = 'So11111111111111111111111111111111111111112';

export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
// Mint info: decimals, Token-2022 transfer fee (bps, newer epoch value), and extensions that make
// local maths unsafe (scaled UI amount, interest-bearing, pausable, transfer hook).
export type MintInfo = { decimals: number; supply: number; mintAuthority: boolean; freezeAuthority: boolean; transferFeeBps: number; unsafe: string[] };
const UNSAFE: Record<number, string> = { 10: 'interest-bearing', 14: 'transfer-hook', 25: 'scaled-ui-amount', 26: 'pausable' };
export async function mintInfo(mints: string[]): Promise<MintInfo[]> {
  const acc = await accounts(mints);
  return acc.map(a => {
    if (!a) throw new Error('mint missing');
    const d = a.data, out: MintInfo = { decimals: d[44], supply: Number(d.readBigUInt64LE(36)) / 10 ** d[44],
      mintAuthority: d.readUInt32LE(0) === 1, freezeAuthority: d.readUInt32LE(46) === 1, transferFeeBps: 0, unsafe: [] };
    if (a.owner === TOKEN_2022 && d.length > 166) {
      for (let o = 166; o + 4 <= d.length;) {
        const ty = d.readUInt16LE(o), len = d.readUInt16LE(o + 2);
        if (ty === 1) out.transferFeeBps = d.readUInt16LE(o + 4 + 72 + 16 + 18);  // newer_transfer_fee.bps
        if (UNSAFE[ty]) out.unsafe.push(UNSAFE[ty]);
        o += 4 + len;
      }
    }
    return out;
  });
}

// Reads one pool. `mint` (optional) is the token being sold; the result is oriented so base = mint.
export async function readPool(address: string, mint?: string): Promise<PoolState> {
  const [acc] = await accounts([address]);
  if (!acc) throw new Error(`pool ${address} not found`);
  const d = acc.data;
  let s: PoolState;
  if (acc.owner === PROGRAMS.RAYDIUM_V4) {
    const [bv, qv] = await accounts([pk(d, 336), pk(d, 368)]);
    const b = vault(bv!.data), q = vault(qv!.data);
    const bNeed = u64(d, 192), qNeed = u64(d, 200);   // pnl owed to the protocol sits in the vault
    const bDec = Number(u64(d, 32)), qDec = Number(u64(d, 40));
    const feeBps = Number(u64(d, 176)) * 1e4 / Number(u64(d, 184));
    s = { kind: 'raydium-v4', address, baseMint: pk(d, 400), quoteMint: pk(d, 432),
      base: Number(b.raw - bNeed) / 10 ** bDec, quote: Number(q.raw - qNeed) / 10 ** qDec,
      baseDecimals: bDec, quoteDecimals: qDec, feeInBps: feeBps, feeOutBps: 0, flags: [] };
  } else if (acc.owner === PROGRAMS.RAYDIUM_CPMM) {
    const [cfg, v0, v1] = await accounts([pk(d, 8), pk(d, 72), pk(d, 104)]);
    const d0 = d[331], d1 = d[332];
    // vault minus protocol, fund and creator fees still sitting in it
    const a0 = vault(v0!.data).raw - u64(d, 341) - u64(d, 357) - u64(d, 397);
    const a1 = vault(v1!.data).raw - u64(d, 349) - u64(d, 365) - u64(d, 405);
    const c = cfg!.data;
    const feeBps = Number(u64(c, 12)) / 100;                      // trade_fee_rate is per 1e6, on input
    // creator fee: enable_creator_fee @390; creator_fee_on @389: 0 = input token, 1 = token0, 2 = token1
    const creatorBps = d[390] ? Number(u64(c, 108)) / 100 : 0;
    s = { kind: 'raydium-cpmm', address, baseMint: pk(d, 168), quoteMint: pk(d, 200),
      base: Number(a0) / 10 ** d0, quote: Number(a1) / 10 ** d1, baseDecimals: d0, quoteDecimals: d1,
      feeInBps: feeBps, feeOutBps: 0, flags: [] };
    (s as any)._creator = { bps: creatorBps, on: d[389] };
  } else if (acc.owner === PROGRAMS.PUMPSWAP) {
    const [bv, qv] = await accounts([pk(d, 139), pk(d, 171)]);
    const [bm, qm] = await mintInfo([pk(d, 43), pk(d, 75)]);
    const bDec = bm.decimals, qDec = qm.decimals;
    s = { kind: 'pumpswap', address, baseMint: pk(d, 43), quoteMint: pk(d, 75),
      // pools carry a signed quote-side adjustment (i64 @245) that the swap curve counts; can be negative, 0 on older pools
      base: Number(vault(bv!.data).raw) / 10 ** bDec,
      quote: Number(vault(qv!.data).raw + (d.length >= 253 ? d.readBigInt64LE(245) : 0n)) / 10 ** qDec,
      baseDecimals: bDec, quoteDecimals: qDec, feeInBps: 0, feeOutBps: PUMPSWAP_FEE_BPS, flags: ['fee-static'] };
  } else if (acc.owner === PROGRAMS.PUMPFUN) {
    if (!mint) throw new Error('pump.fun curve needs the mint');
    s = { kind: 'pumpfun-curve', address, baseMint: mint, quoteMint: SOL,
      base: Number(u64(d, 8)) / 1e6, quote: Number(u64(d, 16)) / 1e9, baseDecimals: 6, quoteDecimals: 9,
      feeInBps: 0, feeOutBps: PUMPFUN_FEE_BPS, complete: d[48] === 1, flags: ['fee-static'] };
  } else {
    throw new Error(`not constant-product: owner ${acc.owner}`);
  }
  const flipped = !!mint && s.quoteMint === mint;
  if (flipped) {   // orient so base is the token being sold
    s = { ...s, baseMint: s.quoteMint, quoteMint: s.baseMint, base: s.quote, quote: s.base,
      baseDecimals: s.quoteDecimals, quoteDecimals: s.baseDecimals };
  } else if (mint && s.baseMint !== mint) throw new Error(`pool ${address} does not hold ${mint}`);
  const cr = (s as any)._creator; delete (s as any)._creator;
  if (cr?.bps) {   // token0 is the original base; selling base means input = token0 unless flipped
    const inputIsToken0 = !flipped;
    const onInput = cr.on === 0 || (cr.on === 1 && inputIsToken0) || (cr.on === 2 && !inputIsToken0);
    if (onInput) s.feeInBps += cr.bps; else s.feeOutBps += cr.bps;
  }
  // Token-2022 transfer fees apply on the way into and out of the pool; odd extensions -> route instead
  const [bi, qi] = await mintInfo([s.baseMint, s.quoteMint]);
  s.feeInBps = 1e4 - (1e4 - s.feeInBps) * (1 - bi.transferFeeBps / 1e4);
  s.feeOutBps = 1e4 - (1e4 - s.feeOutBps) * (1 - qi.transferFeeBps / 1e4);
  if (bi.transferFeeBps || qi.transferFeeBps) s.flags.push('transfer-fee');
  // near-empty side: integer rounding dominates, local maths is not trustworthy
  if (s.base * 10 ** s.baseDecimals < 1e6 || s.quote * 10 ** s.quoteDecimals < 1e6) s.flags.push('ext:dust-reserve');
  for (const u of [...bi.unsafe, ...qi.unsafe]) s.flags.push(`ext:${u}`);
  return s;
}

export const isCpOwner = (owner: string) => (Object.values(PROGRAMS) as string[]).includes(owner);
export const toCp = (s: PoolState): CpPool => ({ rIn: s.base, rOut: s.quote, feeInBps: s.feeInBps, feeOutBps: s.feeOutBps });
export const sellOnPool = (s: PoolState, tokens: number) => sellCp(toCp(s), tokens);
