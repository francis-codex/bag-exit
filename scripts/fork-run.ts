// exit_guard on a mainnet fork, $0. Real Jupiter route, real pool state, nothing on mainnet.
//
//   1) surfpool start --network mainnet --no-tui --no-deploy      (or SURFPOOL_DATASOURCE_RPC_URL=<rpc> surfpool start --no-tui --no-deploy)
//   2) anchor build && node scripts/fork-run.ts
//
// What it does: deploys exit_guard to the fork, gives a fresh owner a BONK bag, opens a vault with a
// $5 slice cap and a 3-slice total cap, then an agent key sells 3 slices BONK -> USDC through Jupiter.
// Every slice's USDC can only land in the owner's account. A 4th slice is refused on chain (TotalCapHit).
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram,
  TransactionInstruction, TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const RPC = process.env.FORK_RPC ?? 'http://127.0.0.1:8899';
const JUP = process.env.JUP_BASE ?? 'https://lite-api.jup.ag/swap/v1';
const SLICE_USD = Number(process.env.SLICE_USD ?? 5);
const SLICES = 3;
// public AMMs only: prop AMMs refuse to run outside mainnet, so the fork can't replay them
const DEXES = process.env.DEXES ?? 'Whirlpool,Raydium CLMM,Raydium,Meteora DLMM';

const PROGRAM = new PublicKey('Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi');
const JUP_PROGRAM = new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const BONK = new PublicKey('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

const c = new Connection(RPC, 'confirmed');
const disc = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const ata = (owner: PublicKey, mint: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0];
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const usd = (raw: bigint) => (Number(raw) / 1e6).toFixed(4);

async function call(method: string, params: unknown[]) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j: any = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

async function jup(path: string, body?: unknown): Promise<any> {
  const r = await fetch(`${JUP}/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  if (!r.ok) throw new Error(`jupiter ${path} ${r.status}: ${await r.text()}`);
  return r.json();
}

const quote = (amount: bigint) =>
  jup(`quote?inputMint=${BONK}&outputMint=${USDC}&amount=${amount}&slippageBps=100&onlyDirectRoutes=true&dexes=${encodeURIComponent(DEXES)}`);

async function tokenBal(a: PublicKey): Promise<bigint> {
  const r = await c.getTokenAccountBalance(a).catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}

async function send(ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[], alts: AddressLookupTableAccount[] = []) {
  const { blockhash } = await c.getLatestBlockhash();
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts);
  const tx = new VersionedTransaction(msg);
  tx.sign(signers);
  const sim = await c.simulateTransaction(tx, { sigVerify: false });
  if (sim.value.err) return { ok: false as const, logs: sim.value.logs ?? [], err: JSON.stringify(sim.value.err) };
  const sig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await c.confirmTransaction(sig, 'confirmed');
  return { ok: true as const, sig, logs: sim.value.logs ?? [] };
}

function ix(name: string, keys: ReturnType<typeof meta>[], data: Buffer[] = []) {
  return new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat([disc(name), ...data]) });
}

const jix = (i: any) => new TransactionInstruction({
  programId: new PublicKey(i.programId),
  keys: i.accounts.map((a: any) => meta(new PublicKey(a.pubkey), a.isWritable, a.isSigner)),
  data: Buffer.from(i.data, 'base64'),
});

async function deploy() {
  // fork cheatcode: write the built program straight into the fork as an upgradeable program, no deploy transactions
  const so = readFileSync('target/deploy/exit_guard.so');
  const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
  const [pdata] = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER);
  const slot = Buffer.alloc(8); slot.writeBigUInt64LE(BigInt(await c.getSlot()) - 1n);
  const header = Buffer.concat([u32(3), slot, Buffer.from([0]), Buffer.alloc(32)]); // ProgramData, no upgrade authority
  await call('surfnet_setAccount', [pdata.toBase58(), { lamports: 10e9, data: Buffer.concat([header, so]).toString('hex'), owner: LOADER.toBase58(), executable: false }]);
  await call('surfnet_setAccount', [PROGRAM.toBase58(), { lamports: 1e9, data: Buffer.concat([u32(2), pdata.toBuffer()]).toString('hex'), owner: LOADER.toBase58(), executable: true }]);
  console.log(`exit_guard written to the fork at ${PROGRAM} (${so.length} bytes)`);
}

async function main() {
  console.log(`fork: ${RPC}  slot ${await c.getSlot()}`);
  await deploy();

  const owner = Keypair.generate();
  const agent = Keypair.generate();
  for (const k of [owner, agent]) await call('requestAirdrop', [k.publicKey.toBase58(), 2e9]);

  // price the slice from a live quote: tokens for ~$SLICE_USD, floor = 90% of today's price
  const probe = await quote(1_000_000_000n); // 10,000 BONK (5 decimals)
  const perIn = Number(probe.outAmount) / Number(probe.inAmount);
  const slice = BigInt(Math.ceil((SLICE_USD * 1e6) / perIn));
  const floorE9 = BigInt(Math.floor(perIn * 0.9 * 1e9));
  console.log(`BONK price ${(perIn * 0.1).toExponential(3)} USDC, slice ${slice} raw (~$${SLICE_USD}), floor ${floorE9}e-9 USDC/raw`);

  // the pool's BONK vault is the reserve the program watches
  const probeIxs = await jup('swap-instructions', { quoteResponse: await quote(slice), userPublicKey: owner.publicKey.toBase58() });
  const keys: PublicKey[] = probeIxs.swapInstruction.accounts.map((a: any) => new PublicKey(a.pubkey));
  const infos = await c.getMultipleAccountsInfo(keys);
  let reserve: PublicKey | null = null, reserveAmt = 0n;
  infos.forEach((info, i) => {
    if (!info || !info.owner.equals(TOKEN) || info.data.length !== 165) return;
    if (!new PublicKey(info.data.subarray(0, 32)).equals(BONK)) return;
    const amt = info.data.readBigUInt64LE(64);
    if (amt > reserveAmt) { reserve = keys[i]; reserveAmt = amt; }
  });
  if (!reserve) throw new Error('no BONK pool vault in the route');
  console.log(`reserve ${reserve} holds ${reserveAmt} raw BONK, minimum set to half`);

  // owner's bag and payout account (fork cheatcode)
  await call('surfnet_setTokenAccount', [owner.publicKey.toBase58(), BONK.toBase58(), { amount: Number(slice * 5n) }, TOKEN.toBase58()]);
  await call('surfnet_setTokenAccount', [owner.publicKey.toBase58(), USDC.toBase58(), { amount: 0 }, TOKEN.toBase58()]);
  const ownerBonk = ata(owner.publicKey, BONK), payout = ata(owner.publicKey, USDC);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), owner.publicKey.toBuffer(), BONK.toBuffer()], PROGRAM);
  const vaultBonk = ata(vault, BONK);

  const limits = Buffer.concat([agent.publicKey.toBuffer(), JUP_PROGRAM.toBuffer(), (reserve as PublicKey).toBuffer(),
    u64(slice), u64(slice * BigInt(SLICES)), u64(floorE9), u64(reserveAmt / 2n)]);
  const init = ix('init_vault', [meta(owner.publicKey, true, true), meta(BONK), meta(USDC), meta(vault, true), meta(vaultBonk, true),
    meta(payout), meta(TOKEN), meta(ATA), meta(SystemProgram.programId)], [limits]);
  const dep = ix('deposit', [meta(owner.publicKey, false, true), meta(vault), meta(BONK), meta(ownerBonk, true), meta(vaultBonk, true), meta(TOKEN)],
    [u64(slice * 4n)]);
  const r0 = await send([init, dep], owner, [owner]);
  if (!r0.ok) throw new Error(`init failed ${r0.err}\n${r0.logs.join('\n')}`);
  console.log(`vault ${vault} opened, ${slice * 4n} raw BONK deposited, caps: ${slice}/slice, ${slice * BigInt(SLICES)} total  (${r0.sig})`);

  for (let i = 1; i <= SLICES + 1; i++) {
    const q = await quote(slice);
    const sw = await jup('swap-instructions', {
      quoteResponse: q, userPublicKey: vault.toBase58(), payer: agent.publicKey.toBase58(),
      destinationTokenAccount: payout.toBase58(), wrapAndUnwrapSol: false, useSharedAccounts: true,
    });
    const route = jix(sw.swapInstruction);
    const minOut = BigInt(q.otherAmountThreshold);
    const sell = ix('sell_slice', [meta(agent.publicKey, false, true), meta(vault, true), meta(BONK), meta(vaultBonk, true), meta(payout, true),
      meta(reserve as PublicKey), meta(JUP_PROGRAM), meta(TOKEN), ...route.keys.map(k => ({ ...k, isSigner: false }))],
      [u64(slice), u64(minOut), u32(route.data.length), route.data]);
    const alts = (await Promise.all((sw.addressLookupTableAddresses ?? []).map((a: string) => c.getAddressLookupTable(new PublicKey(a)))))
      .map(r => r.value).filter(Boolean) as AddressLookupTableAccount[];
    const pre = await tokenBal(payout);
    const r = await send([ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...(sw.setupInstructions ?? []).map(jix), sell], agent, [agent], alts);
    if (!r.ok) {
      const why = r.logs.find(l => l.includes('Error Code')) ?? r.err;
      console.log(`slice ${i}: REFUSED ON CHAIN  ${why}`);
      if (process.env.DEBUG) console.log(r.logs.slice(-8).join("\n"));
      if (i <= SLICES) process.exitCode = 1;
      continue;
    }
    const got = (await tokenBal(payout)) - pre;
    console.log(`slice ${i}: SOLD ${slice} raw BONK -> ${usd(got)} USDC to owner (min ${usd(minOut)})  ${r.sig}`);
  }
  console.log(`owner payout ${payout}: ${usd(await tokenBal(payout))} USDC · vault still holds ${await tokenBal(vaultBonk)} raw BONK, owner can withdraw any time`);
}

main().catch(e => { console.error(e); process.exit(1); });
