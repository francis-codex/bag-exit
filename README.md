# bag exit

**a sample solana wallet showed $20,122 on paper. selling it all at once would have returned $13,808, 31% less.** bag exit shows that gap for any wallet and builds a plan to close it.

what your solana bags actually sell for, and a plan to sell them without wrecking the price.

**built on coingecko onchain data:** coingecko gives us the wallet's holdings, every pool for each token, the 24h trades that set how fast a pool refills, and the daily prices behind the risk band. we add the exit math, the sell plan and the onchain guard on top.

**the guarantee:** every exit price is checked against a live jupiter quote for the same sell, every order is signed by your own wallet, and bag exit never holds funds. the next layer is built and tested: an onchain program (`exit_guard`) that refuses any slice that breaks your caps, running on devnet and a mainnet fork today. the live dca order on the page does not route through it yet.

paste a wallet. bag exit prices every long-tail holding at what it would really clear for right now, not the mark. then it builds a sell plan per token (slices under an impact limit, spaced so the pool refills) and runs it from your own wallet as a jupiter dca order. you sign everything. nothing is held.

sample wallet, 5 dec 2026: $20,122 on paper, $13,808 real, -31% if sold all at once. our estimate sat within 0.06% of jupiter's live quote. the plan for its biggest bag beat sell-all by +80%.

![home](docs/1-home.png)
![scan: paper vs real per holding](docs/2-scan.png)
![sell plan: slices under the impact limit](docs/3-plan.png)

## live

[bag-exit.seedlesslabs.xyz](https://bag-exit.seedlesslabs.xyz), tap "try a sample wallet", no wallet or key needed to look.

demo video (90s): [bag-exit.seedlesslabs.xyz/demo.mp4](https://bag-exit.seedlesslabs.xyz/demo.mp4)

## what is new (long tail hackathon)

all of it. first commit 2 dec 2026, inside the 1-15 dec build window. the scan, exit-value math, sell planner, exit agent, share cards and the `exit_guard` program were all written in the window.

## what it does

1. **scan** `/api/scan?address=` streams one row per holding: mark value, exit value, haircut, price impact, a confidence grade (a-d) and a risk band.
2. **plan** `/api/plan?mint=&amount=&limit=` splits a bag into slices that each stay under the impact limit, spaces them by how fast the pool refills, and shows the uplift against selling everything now.
3. **run** the page turns the plan into a jupiter trigger v2 dca order. your wallet signs the deposit and the order. active orders list and cancel from the same page.
4. **agent** `/api/agent?address=&mint=&amount=&limit=[&stress=pull]` runs the plan as an exit agent, dry. for each slice it reads a live jupiter quote, our engine's estimate and the pool's 24h net buy flow from coingecko, then decides by fixed rules (no model):
   - **SELL** when impact is within the limit, jupiter and our estimate agree within 3%, and buyers outpace sellers. it then builds the real jupiter swap for the scanned wallet and simulates it on mainnet (`simulateTransaction`, no signature), reporting the usdc the wallet would receive, read from the simulated token balance, plus the slot.
   - **WAIT** when the slice would push impact past the limit, or sellers outpace buyers.
   - **STOP** when impact jumps 3x past plan (liquidity pulled), the two prices disagree, the price fell 10% since the plan, or the quote is over 30s old.
   - "stress: pull liquidity" on the page forces a pull from slice 3, so you can watch it stop. time between slices is compressed; at most 8 slices are checked per run. nothing is signed, nothing moves.
5. **guard** `programs/exit_guard`, an anchor program. you deposit a bag into a vault only you control and give an agent narrow rights: max per slice, max in total, a price floor, and proceeds locked to your own payout account. every slice is a real swap the vault signs, and the program checks the result after the swap. on devnet it refused all 9 bad calls (stranger, wrong payout, slice over cap, under the floor, route pays short, vault tampering, total cap) with explorer links in [docs/exit-guard-devnet.md](docs/exit-guard-devnet.md). on a mainnet copy (surfpool) it sold 3 slices through a real jupiter route and refused the 4th. it is not wired into the page's dca order yet; that order is a plain jupiter trigger order your wallet signs.
6. **share** a signed card (`/s?t=`) with your paper-vs-real number. bag numbers only, no address, tamper-proof.

## how the coingecko api is used

all calls are server-side, key never leaves the server, output is our computed numbers only.

| endpoint | used for |
|---|---|
| `onchain/wallets/{address}/balances` | the holdings list for a wallet |
| `onchain/networks/solana/tokens/{mint}/pools` | the deepest pools per token, where exit value is computed |
| `onchain/networks/solana/tokens/{mint}/info` | token metadata and risk inputs (risk band) |
| `onchain/networks/solana/pools/{pool}/trades` | 24h flow per pool, which sets how fast a pool refills between slices |
| `onchain/networks/solana/pools/{pool}/ohlcv/day` | daily closes for the volatility side of the risk band |

## how solana is used

- **onchain reserves** via `getMultipleAccounts`: pool vaults and mint accounts are read straight from chain, so exit value on constant-product pools (pump.fun, pumpswap, raydium cp) is exact math on live reserves, fees included.
- **jupiter quotes** (`swap/v1`, `price/v3`) for routed tokens and as a live cross-check on the local math (median gap 0.000% on cp pools).
- **jupiter trigger v2 dca** for execution: auth by wallet signature, deposit to a jupiter vault, dca order, cancel. a server proxy forwards only allowlisted paths.
- **solana foundation token registry** ([tokens.xyz](https://www.tokens.xyz/)): one batch call per scan says which holdings are registered, then `risk-summary` for those gives a grade and any live advisory. a hacked, depegged or blocked coin is pushed to extreme risk. `TOKENS_API_KEY` lives in `~/.config/longtail/.env` or the vercel env, never in the repo.
- **exit_guard** program `Gvisxfu8gQ55WL3av9zKC4pC2D59whjz49Zz94J9hACi` on devnet: owner-only vault, capped slices, payout locked to the owner. 7 litesvm tests (`npm run guard:test`), devnet run (`npm run guard:devnet`).
- mints with transfer fees or transfer hooks are refused, slice sizes respect jupiter's $10 minimum.

## run it

```
node >= 24
cp .env.example .env        # fill CG_KEY, SOLANA_RPC, CARD_SECRET
set -a; . ./.env; set +a
npm i && npm run dev        # http://localhost:8787
npm test
```

`JUP_API_KEY` is optional (keyless jupiter works at lower rate limits).

## layout

- `api/` scan, plan, jup proxy, card, share handlers (vercel functions, same code runs under `server.ts` locally)
- `lib/` sell plan, dca params, risk band, live checks, signed share tokens
- `vendor/exitvalue/` the exit-value engine (reserves math, pool picks, grade), vendored from the longtail engine at the commit in `VERSION`

data from [coingecko](https://www.coingecko.com/) (geckoterminal onchain api), credited on the page.

mit license.
