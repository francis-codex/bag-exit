// exit_guard on devnet, $0 (devnet SOL only). Jupiter does not run on devnet, so the "swap" is a stand-in:
// a token transfer the vault PDA signs (owner sets swap_program = token program), same as the LiteSVM tests.
// What this proves on a public cluster: every bad call is refused by the program, and each refusal is a real
// devnet transaction anyone can open in the explorer.
//
//   npm run guard:build && solana program deploy target/deploy/exit_guard.so --program-id target/deploy/exit_guard-keypair.json -u devnet
//   node scripts/devnet-run.ts            (payer = ~/.config/solana/id.json, devnet)
import {
  Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const PROGRAM = new PublicKey('Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

const c = new Connection(RPC, 'confirmed');
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER ?? `${homedir()}/.config/solana/id.json`, 'utf8'))));
const disc = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const ata = (owner: PublicKey, mint: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0];
const link = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const ix = (name: string, keys: ReturnType<typeof meta>[], data: Buffer[] = []) =>
  new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat([disc(name), ...data]) });
const tok = (keys: ReturnType<typeof meta>[], data: Buffer) => new TransactionInstruction({ programId: TOKEN, keys, data });

// raw SPL token instructions (no extra dependency)
const initMint = (mint: PublicKey, auth: PublicKey) => tok([meta(mint, true)], Buffer.concat([Buffer.from([20, 6]), auth.toBuffer(), Buffer.from([0])]));
const initAccount = (acct: PublicKey, mint: PublicKey, owner: PublicKey) => tok([meta(acct, true), meta(mint)], Buffer.concat([Buffer.from([18]), owner.toBuffer()]));
const mintTo = (mint: PublicKey, to: PublicKey, auth: PublicKey, n: bigint) => tok([meta(mint, true), meta(to, true), meta(auth, false, true)], Buffer.concat([Buffer.from([7]), u64(n)]));
const transfer = (from: PublicKey, to: PublicKey, auth: PublicKey, n: bigint) => tok([meta(from, true), meta(to, true), meta(auth, false, true)], Buffer.concat([Buffer.from([3]), u64(n)]));
const approve = (src: PublicKey, delegate: PublicKey, owner: PublicKey, n: bigint) => tok([meta(src, true), meta(delegate), meta(owner, false, true)], Buffer.concat([Buffer.from([4]), u64(n)]));

async function send(ixs: TransactionInstruction[], signers: Keypair[], feePayer = signers[0]) {
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: feePayer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign(signers);
  // skipPreflight so refusals land on chain as failed transactions you can open in the explorer
  const sig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed').catch(() => null); // a refused tx is the point, read the result below
  let t = null;
  for (let i = 0; i < 10 && !t?.meta; i++) { // public devnet rpc lags and rate-limits, keep asking
    t = await c.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }).catch(() => null);
    if (!t?.meta) await new Promise(r => setTimeout(r, 1500));
  }
  const code = t?.meta?.logMessages?.find(l => l.includes('Error Code:'))?.match(/Error Code: (\w+)/)?.[1];
  return { sig, ok: !t?.meta?.err, code: code ?? (t?.meta?.err ? JSON.stringify(t.meta.err) : null) };
}

async function newTokenAccount(mint: PublicKey, owner: PublicKey) {
  const k = Keypair.generate();
  const rent = await c.getMinimumBalanceForRentExemption(165);
  return { k, ixs: [SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: k.publicKey, lamports: rent, space: 165, programId: TOKEN }), initAccount(k.publicKey, mint, owner)] };
}

async function main() {
  if (!(await c.getAccountInfo(PROGRAM))?.executable) throw new Error(`exit_guard is not deployed on devnet at ${PROGRAM}, see the deploy line at the top`);
  console.log(`devnet · exit_guard ${PROGRAM} · payer ${payer.publicKey}`);

  const owner = Keypair.generate(), agent = Keypair.generate(), thief = Keypair.generate();
  const mint = Keypair.generate(), outMint = Keypair.generate();
  const mintRent = await c.getMinimumBalanceForRentExemption(82);
  const fund = (to: PublicKey, n: number) => SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: n });
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), owner.publicKey.toBuffer(), mint.publicKey.toBuffer()], PROGRAM);
  const vaultTokens = ata(vault, mint.publicKey);

  const ownerBag = await newTokenAccount(mint.publicKey, owner.publicKey);
  const payout = await newTokenAccount(outMint.publicKey, owner.publicKey);
  const thiefOut = await newTokenAccount(outMint.publicKey, thief.publicKey);
  const vaultOut = await newTokenAccount(outMint.publicKey, vault); // stand-in liquidity the vault pays from
  const reserve = await newTokenAccount(mint.publicKey, payer.publicKey); // stand-in pool reserve
  const setup = await send([
    fund(owner.publicKey, 30_000_000), fund(agent.publicKey, 20_000_000), fund(thief.publicKey, 20_000_000),
    SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: mintRent, space: 82, programId: TOKEN }),
    SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: outMint.publicKey, lamports: mintRent, space: 82, programId: TOKEN }),
    initMint(mint.publicKey, payer.publicKey), initMint(outMint.publicKey, payer.publicKey),
  ], [payer, mint, outMint]);
  // split in two: one tx with five new accounts is over the 1232-byte limit
  const setup2 = await send([...ownerBag.ixs, ...payout.ixs, ...thiefOut.ixs], [payer, ownerBag.k, payout.k, thiefOut.k]);
  const setup3 = await send([
    ...vaultOut.ixs, ...reserve.ixs,
    mintTo(mint.publicKey, ownerBag.k.publicKey, payer.publicKey, 1_000n),
    mintTo(outMint.publicKey, vaultOut.k.publicKey, payer.publicKey, 10_000n),
    mintTo(mint.publicKey, reserve.k.publicKey, payer.publicKey, 50_000n),
  ], [payer, vaultOut.k, reserve.k]);
  if (!setup.ok || !setup2.ok || !setup3.ok) throw new Error(`setup failed ${link(setup.sig)} ${link(setup2.sig)} ${link(setup3.sig)}`);

  // owner opens the vault: agent may sell 100 per slice, 250 total, at >= 0.5 out per 1 in, payout fixed to owner
  const limits = Buffer.concat([agent.publicKey.toBuffer(), TOKEN.toBuffer(), reserve.k.publicKey.toBuffer(), u64(100n), u64(250n), u64(500_000_000n), u64(1_000n)]);
  const open = await send([
    ix('init_vault', [meta(owner.publicKey, true, true), meta(mint.publicKey), meta(outMint.publicKey), meta(vault, true), meta(vaultTokens, true),
      meta(payout.k.publicKey), meta(TOKEN), meta(ATA), meta(SystemProgram.programId)], [limits]),
    ix('deposit', [meta(owner.publicKey, false, true), meta(vault), meta(mint.publicKey), meta(ownerBag.k.publicKey, true), meta(vaultTokens, true), meta(TOKEN)], [u64(500n)]),
  ], [owner]);
  console.log(`${open.ok ? 'OK     ' : 'FAILED '} owner opens vault, deposits 500, caps 100/slice 250 total  ${link(open.sig)}`);

  const sell = (signer: Keypair, to: PublicKey, amount: bigint, minOut: bigint, route: TransactionInstruction) => send([ix('sell_slice', [
    meta(signer.publicKey, false, true), meta(vault, true), meta(mint.publicKey), meta(vaultTokens, true), meta(to, true),
    meta(reserve.k.publicKey), meta(TOKEN), meta(TOKEN), ...route.keys.map(k => ({ ...k, isSigner: false })),
  ], [u64(amount), u64(minOut), u32(route.data.length), route.data])], [signer]);
  const pay = (to: PublicKey, n: bigint) => transfer(vaultOut.k.publicKey, to, vault, n);

  const cases: [string, string | null, () => ReturnType<typeof send>][] = [
    ['agent sells 100 for 60, owner gets paid', null, () => sell(agent, payout.k.publicKey, 100n, 50n, pay(payout.k.publicKey, 60n))],
    ['stranger tries to sell', 'ConstraintHasOne', () => sell(thief, payout.k.publicKey, 100n, 50n, pay(payout.k.publicKey, 60n))],
    ['agent sends proceeds to another wallet', 'ConstraintHasOne', () => sell(agent, thiefOut.k.publicKey, 100n, 50n, pay(thiefOut.k.publicKey, 60n))],
    ['agent pays the thief, passes real payout', 'MinOutMissed', () => sell(agent, payout.k.publicKey, 100n, 50n, pay(thiefOut.k.publicKey, 60n))],
    ['slice over the 100 cap', 'SliceTooBig', () => sell(agent, payout.k.publicKey, 101n, 60n, pay(payout.k.publicKey, 60n))],
    ['min out under the owner price floor', 'BelowFloor', () => sell(agent, payout.k.publicKey, 100n, 49n, pay(payout.k.publicKey, 60n))],
    ['route pays less than min out', 'MinOutMissed', () => sell(agent, payout.k.publicKey, 100n, 50n, pay(payout.k.publicKey, 40n))],
    ['agent approves the thief on the vault', 'VaultTampered', () => sell(agent, payout.k.publicKey, 100n, 50n, approve(vaultTokens, thief.publicKey, vault, 500n))],
    ['agent sells 100 again', null, () => sell(agent, payout.k.publicKey, 100n, 50n, pay(payout.k.publicKey, 55n))],
    ['third 100 would pass the 250 total', 'TotalCapHit', () => sell(agent, payout.k.publicKey, 100n, 50n, pay(payout.k.publicKey, 60n))],
  ];
  let bad = 0;
  for (const [what, want, run] of cases) {
    const r = await run();
    const pass = want ? !r.ok && r.code === want : r.ok;
    if (!pass) bad++;
    console.log(`${pass ? (want ? 'REFUSED' : 'OK     ') : 'WRONG  '} ${what}${want ? ` (${r.code})` : ''}  ${link(r.sig)}`);
  }
  const bal = await c.getTokenAccountBalance(payout.k.publicKey);
  console.log(`owner payout ${payout.k.publicKey}: ${bal.value.amount} · ${bad ? `${bad} case(s) did not behave` : 'every case behaved'}`);
  if (bad) process.exitCode = 1;
}

main().catch(e => { console.error(e); process.exit(1); });
