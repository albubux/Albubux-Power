# Albubux Power (BUBXP) — Technical Guide

[Project overview](README.md) · [Independent audit](AUDIT-REPORT.md)

![Albubux Power (BUBXP) official logo](https://albubux-power.com/logo.png)

BEP-20 token on BNB Smart Chain with a liquidity-based dynamic sell tax, 100% auto-liquidity and
time-weighted holding points, with a BUBXP/USDT pair on PancakeSwap V2 (trading has not started yet).

- Official independent smart contract security audit: [Block Solutions — Albubux Power (BUBXP)](https://blocksolutions.tech/audits/albubux-power-bubxp)
- Audit summary, report and PDF links: [AUDIT-REPORT.md](./AUDIT-REPORT.md)
- Line-by-line changes to the supplied contract: [CHANGES.md](./CHANGES.md)
- On-chain test proof (BSC Testnet): [TESTNET-PROOF.md](./TESTNET-PROOF.md)
- Contract source: [contracts/BUBXToken.sol](./contracts/BUBXToken.sol)

## The product behind the token

Albubux is an AI game generator that turns a written idea into a playable 3D browser game. Try it at https://albubux-game.com or play published games at https://albubux-game.com/games.

BUBXP is in presale at https://albubux-presale.com. Purchased tokens are scheduled for distribution within 14 days after Round 4 ends. The pre-distribution documentation recorded a concentrated supply; current balances and ownership are available on BscScan.

## Independent security audit

The Albubux Power (BUBXP) smart contract was audited by **Block Solutions**. The auditor's official project profile reports a final audit date of **17 November 2026** (report v1.0), a security score of **87.88/100 (AA)**, and **21 findings, with no critical or high/major findings**. The profile reports 9 findings addressed and confirms verified deployed bytecode.

- [Official audit profile and findings](https://blocksolutions.tech/audits/albubux-power-bubxp)
- [Full audit report](https://blocksolutions.tech/audits/albubux-power-bubxp/report)
- [Download the official audit PDF](https://blocksolutions.tech/Albubux%20Power%20(BUBXP)%20Smart%20Contract%20Security%20Audit.pdf)

The audit is an assessment of the audited contracts, not a guarantee of security. Refer to the auditor's profile for the latest findings, status and scope.

## Mainnet deployment

| | |
|---|---|
| Token contract (source verified) | [`0xE90AdaB34AD3e494e1391959cb6d18c468f2648C`](https://bscscan.com/address/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C#code) |
| PancakeSwap BUBXP/USDT pair | [`0xc9775cA7Bf459F64cf7a3f3eface55145E769aeF`](https://bscscan.com/address/0xc9775cA7Bf459F64cf7a3f3eface55145E769aeF) |
| Swap receiver helper (source verified) | [`0xAd4e8522974f533757cd130Eb45426f5d8673486`](https://bscscan.com/address/0xAd4e8522974f533757cd130Eb45426f5d8673486#code) |
| Current owner | [BscScan: read `owner()`](https://bscscan.com/address/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C#readContract) |
| Deployed | 17 September 2026 |

Deployment transactions and addresses are recorded in [deployments/56-launch.json](./deployments/56-launch.json).

## Token parameters

| Parameter | Value |
|---|---|
| Name / symbol | Albubux Power / BUBXP |
| Decimals | 18 |
| Total supply | 1,000,000,000 BUBXP — fixed forever, no mint function exists |
| Trading pair | BUBXP / USDT (PancakeSwap V2) |
| Buy tax | 0% |
| Wallet-to-wallet transfer tax | 0% |
| Sell tax | Dynamic, 0–5%, derived from pooled liquidity |
| Tax destination | 100% converted to liquidity; LP tokens burned to `0x…dEaD` |
| Holding points | 0.0001% of total supply held for 1 day = 1 point (1,000 BUBXP per day) |
| Liquidity-conversion threshold | 100,000 BUBXP (adjustable by the owner, max 1% of supply) |

### Dynamic sell tax tiers

Measured as the USD value of the pooled liquidity (twice the USDT reserve), read from a checkpoint
that refreshes at most every 30 minutes. The rate moves in both directions — it falls as
liquidity grows and rises again if liquidity shrinks.

| Pooled liquidity | Sell tax |
|---|---|
| below $25,000 | 5% |
| $25,000 – $50,000 | 4% |
| $50,000 – $100,000 | 3% |
| $100,000 – $250,000 | 2% |
| $250,000 – $500,000 | 1% |
| $500,000 and above | 0% |

Boundaries favour the holder: exactly $25,000 pays 4%, exactly $500,000 pays 0%. The tiers and the
5% ceiling are fixed at deployment and cannot be changed by anyone, including the owner.

**Manipulation resistance.** A sell always pays the tier from the *previous* committed checkpoint,
so nothing a transaction does to the pool can change its own tax, and a sudden jump or drop in
liquidity only takes effect at the next 30-minute checkpoint. Proven on BSC Testnet.

## Holding points

Points accrue linearly in both balance and time:

```
points = balance × secondsHeld / (TOKENS_PER_POINT_DAY × 86400)
```

`TOKENS_PER_POINT_DAY` is fixed at deployment as `totalSupply / 1,000,000` = 1,000 BUBXP.

- Accrual is finalized on both sides of a transfer *before* balances change, so moving tokens
  between wallets neither creates nor destroys points.
- Splitting a balance across any number of wallets earns exactly the same total.
- Selling part of a balance reduces future accrual proportionally; earned points remain.
- The pool and the token contract itself never earn points.
- **Points can never block a transfer or a sell.** Tokens are never locked.

Read a holder's live total with `pointsOf(address)`. The value has 18 decimals, so
`1000000000000000000` = 1 point.

## Owner guide

All owner actions are performed on BscScan: open the token contract → **Contract** → **Write
Contract** → **Connect to Web3** with the owner wallet.

### Launching the presale (PinkSale / DexSale)

1. **Before the presale finalises**, call `setExemption` with `account` = the presale address
   shown by the launchpad and `exempt` = `true`. The launchpad adds liquidity from its own
   contract; without the exemption that transfer is taxed as a sell and the pool opens short.
2. **After liquidity has been added**, call `refreshLiquidityCheckpoint` (no inputs; anyone may
   call it). This commits the real liquidity so the correct tier applies from the first trade.
3. **Once the presale is complete**, call `setExemption` again with the same address and
   `exempt` = `false`.

### Owner permissions

The owner **can**:

| Function | What it does | Limits |
|---|---|---|
| `setExemption(address, bool)` | Exempt an address from the sell tax, or remove it | Max 5 addresses at a time, all listed by `exemptAddresses()`. Cannot be applied to the token contract itself or to the original deployer |
| `setSwapThreshold(uint256)` | Size of each tax-to-liquidity conversion batch | Between 1 wei and 1% of supply |
| `transferOwnership(address)` | Hand ownership to another wallet | Single step, effective immediately — double-check the address |

One-way functions, which can only give powers up:

| Function | Effect |
|---|---|
| `lockExemptionsForever()` | Clears all exemptions and permanently disables `setExemption`. Irreversible — only use it if no platform contract will ever need an exemption |
| `renounceOwnership()` | Sets the owner to nobody. Permanently removes every owner function |
| `renounceDeployerTaxExemption()` | Already executed at launch |
| `initializePair()` | Already executed at launch |

The owner **cannot** change or raise the tax, pause or restrict trading, blacklist anyone, mint,
burn or seize anyone's tokens, withdraw liquidity or LP tokens, redirect the collected tax, or
change the router, the USDT address or the pair.

### Functions anyone can call

| Function | Purpose |
|---|---|
| `refreshLiquidityCheckpoint()` | Commit the current pool liquidity (at most once per 30 minutes) |
| `triggerLiquidityConversion()` | Convert collected tax into liquidity once the threshold is reached |

Auto-liquidity never runs inside a buy or sell, so it can never make a trade fail. It runs
automatically on wallet-to-wallet transfers, and anyone can trigger it. Collected tax is never
lost — if conversion is not triggered, it simply waits.

### Useful read functions

`owner()`, `exemptAddresses()`, `exemptionsLocked()`, `isExcludedFromTax(address)`,
`_currentSellTaxBps()` (current tax in basis points; 500 = 5%), `lastCheckpointLiquidityUsd()`,
`pointsOf(address)`, `swapThreshold()`.

## Repository layout

```
contracts/BUBXToken.sol                    the token + BUBXSwapReceiver helper
contracts/mocks/Mocks.sol                  mocks used only by the unit tests
test/BUBXToken.test.js                     56 unit tests
test/integration/PancakeSwapFork.test.js   13 tests against real PancakeSwap on a BSC fork
scripts/launch-mainnet.js                  mainnet launch: deploy, verify, hand over (resumable)
scripts/deploy.js                          general deployment (testnet / fork rehearsal)
scripts/testnet-proof.js                   the 50-check on-chain proof run
scripts/testnet-exercise.js                first on-chain exercise run
scripts/build-proof-report.js              builds the proof report PDF from recorded data
deployments/56-launch.json                 mainnet addresses and transactions
deployments/97.json                        testnet deployment
deployments/testnet-proof.json             raw data from the on-chain proof run
```

## Running the tests

```bash
npm install
npx hardhat compile

# Unit tests (no network needed)
npx hardhat test test/BUBXToken.test.js

# Integration tests against a BNB Smart Chain mainnet fork (real PancakeSwap router, factory, USDT).
# Public RPCs prune state quickly, so pin a very recent block:
FORK_BSC=1 BSC_RPC_URL=https://bsc-dataseed.binance.org FORK_BLOCK_NUMBER=<latest - 20> \
  npx hardhat test test/integration/PancakeSwapFork.test.js
```

Deployment requires a `.env` file — see `.env.example`. Never share or commit it.
