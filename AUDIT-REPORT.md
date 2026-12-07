# Albubux Power (BUBXP) — Security Review, Findings and Fixes

**Contract:** `BUBXToken` (BEP-20, BNB Smart Chain)  
**Deployed (mainnet):** [`0xE90AdaB34AD3e494e1391959cb6d18c468f2648C`](https://bscscan.com/address/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C#code) — source verified  
**Review period:** 1–17 September 2026  
**Scope:** full line-by-line review of the supplied Solidity source against the written
specification, correction of defects found, automated unit tests, integration testing against
real PancakeSwap V2 on a BNB Smart Chain mainnet fork, a full on-chain proof run on BSC Testnet,
and mainnet deployment with ownership handover.

> This is a developer security review and remediation report, not a certification by a
> third-party audit firm. An independent audit (CertiK / Hacken / PeckShield) is still
> recommended before large amounts of capital rely on the contract.

---

## 1. Summary

The original contract had the right architecture but was **not deployable**: it contained two
unfinished stubs that would have taken the token completely out of service roughly 30 minutes
after launch, and its auto-liquidity mechanism could not have worked at all on a BUBX/USDT
pair. Seventeen issues were found and fixed. Three of them were critical.

Testing:

- **56 automated unit tests.**
- **13 integration tests** against the real PancakeSwap V2 router, factory and USDT contracts, on
  a fork of BNB Smart Chain mainnet.
- **50 of 50 checks passed in an on-chain proof run on BSC Testnet** — 87 real transactions from
  11 separate wallets, each result linked to its BscScan transaction (see the Testnet proof
  report).

| ID | Severity | Issue | Status |
|----|----------|-------|--------|
| C-1 | Critical | All transfers revert ~30 minutes after deploy (unfinished pair + price-feed stubs) | Fixed |
| C-2 | Critical | Auto-liquidity ran inside sell transactions and could make a user's sell revert | Fixed |
| C-3 | Critical | Auto-liquidity could never succeed — `Pancake: INVALID_TO` | Fixed |
| H-1 | High | A failed price quote reverted the user's entire transfer | Fixed |
| H-2 | High | Slippage bound made liquidity conversion permanently impossible in thin pools | Fixed |
| M-1 | Medium | No on-chain guarantee that tax falls as liquidity rises | Fixed |
| M-2 | Medium | `address(0)` registered as an AMM pair | Fixed |
| M-3 | Medium | Wrong OpenZeppelin v5 import path — contract would not compile | Fixed |
| M-4 | Medium | Maximum 5% tax charged for the first 30 minutes after launch | Fixed |
| M-5 | Medium | Deployer could keep a permanent tax exemption if renouncement ran after the ownership transfer | Fixed |
| M-6 | Medium | Exemption renouncement could be front-run to sabotage the launch | Fixed |
| M-7 | Medium | Renouncing ownership could lock in the deployer's tax exemption forever | Fixed |
| L-1 | Low | Points ratio was a fixed constant, unrelated to total supply | Fixed |
| L-2 | Low | No visibility when a liquidity conversion fails | Fixed |
| L-3 | Low | `setSwapThreshold(0)` was accepted | Fixed |
| L-4 | Low | Tax rate read twice; charged rate and reported rate could diverge | Fixed |
| L-5 | Info | Dead code (`isBuy`) | Fixed |

Requirements verified as already correct in the original design are listed in section 4.

---

## 2. Critical findings

### C-1 — The token would have stopped working about 30 minutes after launch

**What was wrong.** Two functions were left as unfinished placeholders:

```solidity
function _computePair(...) private view returns (address) {
    return address(0);            // placeholder — see deployment notes
}

function _getFeedPriceUsd(address feed) private view returns (uint256) {
    revert("wire real price feed before deploy");
}
```

`pancakePair` was `immutable` and assigned from `_computePair()`, so the contract would have
been permanently convinced the liquidity pool lived at `address(0)`.

The damage was not limited to the tax being wrong. `_update()` — the function every single
transfer passes through — called `_refreshLiquidityCheckpoint()` unconditionally, which after
`LIQUIDITY_CHECKPOINT_INTERVAL` (30 minutes) called `_spotLiquidityUsd()`, which read reserves
from `address(0)` and then hit the reverting price-feed stub. There was no `try/catch` anywhere
on that path.

**Consequence.** For the first 30 minutes after deployment everything appears to work. From the
first transfer after that, **every buy, every sell and every wallet-to-wallet transfer reverts,
permanently**. There is no owner function that could have repaired it — `pancakePair` was
immutable. The token would have been irrecoverably frozen with holders unable to sell.

**Fix.**
1. `pancakePair` is no longer immutable and is no longer guessed. A one-time, owner-only
   `initializePair()` asks the real PancakeSwap factory for the pair (creating it if it does
   not exist yet) and records it. Deliberately *not* implemented as a hardcoded CREATE2
   init-code-hash prediction, which silently points at the wrong address if the hash differs.
2. The Chainlink price feed was removed entirely. Because the pool is BUBX/**USDT**, the paired
   reserve is already denominated in USD — no oracle, no feed staleness, no external
   dependency, and one fewer thing that can break.
3. `_refreshLiquidityCheckpoint()` and `_spotLiquidityUsd()` return early until the pair is
   wired, so no transfer can revert on that path even between deployment and initialization.

### C-2 — Auto-liquidity ran inside sell transactions and could make sells revert

**What was wrong.** The trigger condition excluded buys but not sells:

```solidity
if (!_inSwap && !isAmmPair[from] && balanceOf(address(this)) >= swapThreshold)
```

On a sell, PancakeSwap's router calls `transferFrom(user, pair, amount)` **before** it executes
the pool swap. That transfer runs this contract's `_update()`, which — under the old condition —
re-entered the router to perform its own swap and `addLiquidity` against the very same pair,
changing the pair's balances and reserves mid-flight.

The router's fee-on-transfer path then computes how much it actually received as
`balanceOf(pair) - reserveInput`. With the reserves already resynced by the nested calls, that
subtraction can underflow and revert.

**Consequence.** A user's ordinary sell could fail — a direct violation of *"auto-liquidity
cannot cause a user's normal sell transaction to fail"*, and the failure mode gets worse
exactly when the pool is thin, which is when holders most want to exit.

**Fix.** Auto-liquidity is now excluded from **both** legs of a DEX trade
(`!isAmmPair[from] && !isAmmPair[to]`), so it only ever runs on plain wallet-to-wallet
transfers and never inside a buy or sell. To ensure conversion does not depend on incidental
transfers, a permissionless `triggerLiquidityConversion()` was added: anyone (a keeper bot, the
team, any holder) can convert collected tax at any time, and it can never interfere with
someone else's trade.

### C-3 — Auto-liquidity could never have worked at all (`Pancake: INVALID_TO`)

**What was wrong.** The swap sent its output to `address(this)`. PancakeSwap's pair enforces:

```solidity
require(to != _token0 && to != _token1, 'Pancake: INVALID_TO');
```

BUBX *is* one of the pair's two tokens, so the pair rejects it as a recipient. Tokens paired
against WBNB never hit this, because the router (not the token) receives the WBNB before
unwrapping — which is why the pattern looks fine in most published tax-token code.

**Consequence.** Every liquidity conversion would have silently failed forever. Sell tax would
accumulate in the contract and never become liquidity — quietly defeating the entire purpose of
the tax while looking, on-chain, like nothing was wrong.

This was found by the mainnet-fork integration test, not by code reading or unit tests with a
mocked router — which is precisely why real PancakeSwap testing was in scope.

**Fix.** Added `BUBXSwapReceiver`: a minimal, ownerless helper deployed by the token itself
that receives the USDT leg and hands it straight back. Its only function, `sweep()`, is callable
solely by the token and can only move the paired asset to the token. It holds no privileges and
nothing can be extracted from it by anyone.

---

## 3. Other findings

### H-1 — A failed price quote reverted the user's whole transfer
`pancakeRouter.getAmountsOut(...)` sat *outside* the `try/catch`. If quoting reverted (zero or
near-zero reserves, an unusual pool state), the whole conversion reverted — and because it is
called from inside `_update()`, it took the user's transfer down with it. Now wrapped: a
failed quote just leaves the tax for the next attempt.

### H-2 — Slippage bound made conversion permanently impossible in thin pools
The `addLiquidity` call required both sides to land within 3% of the desired amounts. But
selling half the batch a moment earlier *deliberately* moves the pool ratio, so the router's
optimal counter-amount is always below the amount received. Whenever that gap exceeded 3% —
i.e. exactly in thin or imbalanced pools — `addLiquidity` reverted every time and tax would
accumulate forever without ever becoming liquidity. (Observed in fork testing.)

Fixed by setting the minimums to zero **on that leg only**, with the protection kept where value
can actually be extracted — the swap leg still enforces the 3% cap. Nothing is at risk on the
add-liquidity leg: the LP tokens go straight to the burn address, and anything the router does
not consume stays in the contract and rolls into the next conversion.

### M-1 — No on-chain guarantee that tax falls as liquidity rises
The constructor checked the 5% ceiling and that the top tier was 0%, but never that the
liquidity floors were sorted or that the tax was non-increasing as liquidity rises. A tier array
supplied in the wrong order would have produced a tax that *rose* as liquidity grew, and nothing
would have rejected it. The constructor now enforces strictly increasing floors and
non-increasing tax, so the specified behaviour is a property of the contract rather than of the
deployment script.

### M-2 — `address(0)` registered as an AMM pair
A consequence of C-1: `isAmmPair[pancakePair] = true` with `pancakePair == address(0)` marked
the zero address as a liquidity pool. Resolved by C-1's redesign; `isAmmPair` now has no
entries until the real pair is wired.

### M-3 — Contract did not compile against OpenZeppelin v5
`ReentrancyGuard` was imported from `@openzeppelin/contracts/security/`, which no longer exists
in v5 (it moved to `utils/`), while the rest of the code used v5-only APIs such as
`Ownable(msg.sender)`. Corrected.

### M-4 — Maximum 5% tax charged for the first 30 minutes after launch

Seeding the pool calls `addLiquidity`, which transfers BUBX to the pair **before** the pair
syncs its reserves. The checkpoint taken during that transfer therefore read `getReserves()`
as `(0, 0)` and committed **$0 of liquidity** — and because refreshes are rate-limited to once
every 30 minutes, that $0 reading was then held for the first half hour of trading.

**Consequence.** Every seller in the first 30 minutes after launch paid the maximum **5%**
instead of the tier their liquidity actually earned (4% at a $40,000 launch pool). Not
exploitable and it fails in the safe direction, but it overcharges exactly the earliest holders
and contradicts the specified behaviour.

**Fix.** A zero reading is no longer committed before the pool has ever been checkpointed, so
the first transfer after the pair holds real reserves commits the correct value immediately.
A permissionless `refreshLiquidityCheckpoint()` was also added so the launch sequence can
commit a correct checkpoint the moment liquidity is seeded, rather than waiting for organic
activity. It respects the same 30-minute interval and commits the same value any transfer
would, so it grants no new capability to anyone.

**Verified:** the regression test was confirmed to fail (charging 500 bps instead of 400) when
the fix is removed, and pass with it in place.

### M-5 — Deployer could keep a permanent tax exemption

The constructor granted the bootstrap exemption to `msg.sender` (the deployer), but the
renouncement cleared it from `owner()`:

```solidity
isExcludedFromTax[owner()] = false;   // wrong address once ownership moves
```

Because ownership is handed to the client as the **last**
step of launch, `owner()` is not necessarily the deployer when the renouncement runs.

**Consequence.** If `renounceDeployerTaxExemption()` were called after the ownership transfer —
a plausible ordering, and one the client would reasonably ask for — it would clear the
*client's* exemption (which was never granted, so a no-op), permanently set
`deployerExemptionRenounced = true`, and leave **the deployer tax-exempt forever**. The
function is one-shot, so there would be no way to correct it: a permanent tax-free sell lane
for the deployer, with the contract reporting that renouncement had completed.

**Fix.** The deployer address is now captured in an `immutable` at construction, and the
renouncement clears that address rather than `owner()`. The guarantee no longer depends on the
order the launch steps are performed in.

**Verified:** the regression test was confirmed to fail against the original `owner()` version
(the deployer stayed exempt) and pass with the fix.

### M-6 — Exemption renouncement could be front-run to sabotage the launch

`renounceDeployerTaxExemption()` was deliberately permissionless, so that the community could
trigger the removal rather than having to trust the deployer to do it. That created a window:

1. Deploy, then `initializePair()` — the pair is now a registered AMM pair.
2. The deployer has not yet seeded liquidity, and is still tax-exempt.
3. **Anyone** calls `renounceDeployerTaxExemption()`, for the price of gas.
4. The deployer seeds liquidity. That transfer now satisfies
   `isAmmPair[to] && !isExcludedFromTax[from]` — it is classified as a **sell**.

**Consequence.** 5% of the intended initial liquidity is diverted into the contract, and the
pool opens at a ratio ~5% off the intended launch price. No funds are stolen, but the flag is
one-shot, so the sabotage is permanent and cannot be corrected before launch. Cost to the
attacker: a single transaction.

**Fix.** Restricted to `onlyOwner`. Nothing meaningful is lost by doing so:

- The renouncement remains publicly **verifiable** by reading `deployerExemptionRenounced()`
  and `isExcludedFromTax(deployer)` — third parties never needed call rights to check it.
- Ownership is transferred to the project at the end of launch, so the project can always
  perform the renouncement itself and is never dependent on the deployer to do it.
- Combined with the immutable `deployer` binding from M-5, it now behaves correctly whether it
  is called before or after the ownership transfer. Both orderings are covered by tests.

**Verified:** the regression test was confirmed to fail (a non-owner successfully renounced)
when the restriction is removed.

### M-7 — Renouncing ownership could lock in the deployer's tax exemption forever

The contract inherits `renounceOwnership()` from OpenZeppelin, which sets the owner to the zero
address. Nothing prevented it being called while the deployer still held its bootstrap tax
exemption. Once ownership is renounced, no one can ever call the owner-only
`renounceDeployerTaxExemption()` again.

**Consequence.** A single call in the wrong order would leave the deployer permanently able to
sell tax-free, with no way for anyone to remove it — the exact developer privilege the client
required to be impossible.

**Fix.** `renounceOwnership()` is overridden to require that the deployer exemption has already
been renounced. Ownership can still be renounced, but only after the developer privilege is gone.

**Verified:** covered by a unit test, and on BSC Testnet a stranger's attempt to renounce
ownership is refused on-chain.

### L-1 — Points ratio was unrelated to total supply

`TOKENS_PER_POINT_DAY` was the fixed constant `1,000 ether` regardless of the supply chosen,
so with a large supply a dust holding would still farm meaningful points. It is now derived at
deployment: `initialSupply / 1,000,000`, i.e. **0.0001% of total supply held for one day =
1 point**, as agreed. At the chosen 1,000,000,000 supply this equals 1,000 BUBXP per point-day.

### L-2 — No visibility when a conversion fails

Failures were swallowed silently (correctly — they must not revert user transactions) but left
no trace. A `LiquidityConversionFailed(stage, reason)` event is now emitted instead, so a stuck
conversion is diagnosable on-chain rather than invisible.

### L-3 — `setSwapThreshold(0)` was accepted

A zero threshold makes every qualifying transfer attempt a conversion, spending the transferring
user's gas for no benefit. Now bounded on both ends: greater than zero, at most 1% of supply.
Separately, a dust balance that rounds the conversion batch to zero now simply waits instead of
attempting a zero-amount swap.

### L-4 — Charged rate and reported rate could diverge

`_currentSellTaxBps()` was called twice — once to compute the tax and again inside the
`SellTaxApplied` event. The two calls return the same value in practice, but reading once and
reusing it makes it structurally impossible for the reported rate to differ from the rate
actually charged.

### L-5 — Dead code

The unused `isBuy` variable was removed.

---

## 4. Requirements verified as correct

Confirmed by reading the code, by 56 unit tests and 13 mainnet-fork integration tests, and by the
50-check on-chain proof run on BSC Testnet:

- **Buy tax is 0%** — verified with a real PancakeSwap buy on a mainnet fork.
- **Wallet-to-wallet transfer tax is 0%** — verified.
- **Sell tax is dynamic and capped at 5%** — the cap is enforced per-tier at construction and
  cannot be exceeded by any code path.
- **The owner cannot change the tax** — tiers are written once in the constructor. There is no
  setter, and no function anywhere can alter them. Verified by asserting the ABI contains no
  such function.
- **Tax moves in both directions** — verified across all six tiers, rising again as liquidity
  falls, both in unit tests and against a real pool.
- **100% of tax goes to liquidity, 0% to team/marketing/treasury** — the only destination in the
  contract is `addLiquidity(...)` with LP sent to `0x…dEaD`. Verified that the owner's balance is
  untouched by conversions and that nothing is left parked anywhere retrievable.
- **LP is permanently locked** — LP tokens are minted directly to the burn address; the contract
  never holds them, and no function can withdraw liquidity.
- **No blacklist, no pause, no trading lock, no hidden mint, no confiscation** — verified by
  reading and by asserting no such function exists in the ABI. Supply is fixed at construction.
- **Holding points are linear and cannot be duplicated by moving tokens** — accrual is
  finalized on both sides *before* balances change, so a transfer neither creates nor destroys
  earned points, and splitting a balance across wallets yields exactly the same total rate.
  Verified for transfers, partial sells, self-transfers and full exits.
- **Points never lock tokens** — the points system has no hook that can block a transfer; a
  holder can always sell their entire balance. Verified.
- **Liquidity measurement resists in-transaction manipulation** — the tax tier is read from the
  previous committed checkpoint, so nothing a transaction does to the reserves can affect its
  own tax. Verified by manipulating reserves immediately before a sell.

---

## 5. Remaining owner permissions (full disclosure)

Ownership was transferred to the client's wallet `0x8f1FD9a05bE1291Adb62E4EA1D068c03C057fd16` at
launch. The developer retains no ownership, no tokens and no tax exemption.

The owner **can**:

- **`setExemption(address, bool)`** — exempt an address from the sell tax, or remove its
  exemption. Hard-capped at **5 addresses** at any time, and every exempt address is publicly
  listed by `exemptAddresses()`. Needed for the presale launchpad (which adds liquidity from its
  own contract) and for future platform contracts. An exemption only changes whether *that*
  address pays the sell tax — it cannot stop anyone else from buying, selling or transferring.
  It can never be used on the token contract itself or to re-grant the deployer's exemption.
- **`setSwapThreshold(uint256)`** — how much collected tax accumulates before it is converted to
  liquidity. Bounded between 1 wei and 1% of supply. It changes batching only.
- **`transferOwnership(address)`** — single-step, effective immediately.

One-way functions that can only give powers up:

- **`lockExemptionsForever()`** — clears every exempt address and permanently disables
  `setExemption()`. Irreversible; deliberately not used at launch, because the project intends
  to exempt its own platform contracts later.
- **`renounceDeployerTaxExemption()`** — already executed at launch.
- **`renounceOwnership()`** — permitted only once the deployer exemption has been renounced (M-7).
- **`initializePair()`** — already executed at launch; cannot run again.

The owner **cannot**: change or raise the tax (the tiers and the 5% ceiling are fixed at
deployment), pause or restrict trading, blacklist an address, mint, burn or seize anyone's
tokens, withdraw liquidity or LP tokens, redirect the collected tax, or change the router, the
USDT address or the pair.

All of this is publicly verifiable on BscScan at any time through the contract's read functions:
`owner()`, `exemptAddresses()`, `exemptionsLocked()`, `deployerExemptionRenounced()`,
`swapThreshold()`.

---

## 6. Residual risks and operational notes

1. **Checkpoint manipulation window.** The tax tier is refreshed at most every 30 minutes. A
   well-funded actor could distort the reserves at the moment a refresh happens and influence
   that one checkpoint for up to ~30 minutes. This is bounded, costs real capital, is publicly
   visible on-chain, and can never affect the manipulator's own transaction. Tightening it
   further would require a full cumulative-price TWAP; the current design is a deliberate,
   documented trade-off appropriate for a tax-tier decision.

   Note that `refreshLiquidityCheckpoint()` being permissionless does **not** widen this. Any
   holder could already commit a checkpoint at a moment of their choosing simply by making a
   transfer — the function adds convenience, not capability, and it is subject to the same
   30-minute interval.

   The economics are also unfavourable. Inflating the reading by donating USDT to the pair
   hands that USDT to the liquidity providers permanently — paying the project in order to
   lower the tax. Doing it by adding and then removing real liquidity requires acquiring BUBXP
   first, paying price impact in both directions, and the resulting lower tier benefits every
   seller, not just the manipulator.

2. **The contract does not distinguish "official" liquidity from any other liquidity.** The
   rule it implements is exactly: *whatever reserves exist when a checkpoint is committed
   determine the tier until the next refresh.* It does not, and is not intended to, treat the
   deployer's initial liquidity as privileged. This is the intended semantic rather than an
   oversight — but it is stated here explicitly, because a reader could reasonably assume the
   first checkpoint is meant to be established solely by the launch liquidity.
3. **Lazy refresh.** The checkpoint only updates when someone transacts. In a period of no
   activity the tier can be stale; it self-corrects on the next transfer after the interval.
4. **Conversion cadence.** Auto-liquidity now fires on wallet-to-wallet transfers, or whenever
   anyone calls `triggerLiquidityConversion()`. Running a small keeper that calls it when the
   threshold is met is recommended, though not required.
5. **Tier boundaries are lower-inclusive for the lower tax.** Liquidity of exactly $25,000 pays
   4%, not 5%; exactly $500,000 pays 0%.
6. **Presale liquidity needs an exemption.** A launchpad (PinkSale/DexSale) adds liquidity from
   its own contract, so the owner must call `setExemption(presaleAddress, true)` *before* the
   presale finalises — otherwise that liquidity add is taxed as a sell. Remove the exemption
   afterwards, and call `refreshLiquidityCheckpoint()` once liquidity is in, so the correct tier
   applies from the first trade.
7. **The exemption power is a trust assumption.** While exemptions are unlocked, the owner can
   exempt up to 5 addresses from the sell tax. This is bounded and fully public, and cannot
   affect anyone else's ability to trade, but holders are trusting the owner to use it only for
   infrastructure. `lockExemptionsForever()` removes the power permanently once it is no longer
   needed.
8. **Single-step ownership has no undo.** A mistyped destination loses ownership permanently.
   The launch transfer was checksum-validated against the client's address before sending.
9. **"100% to liquidity" is exact in aggregate, not per conversion.** The router consumes the
   pool's optimal ratio, so each conversion leaves a small remainder — measured at well under
   1% of the batch in fork testing. That remainder is not lost, not extractable by anyone, and
   is spent by the next conversion. No portion is ever routed to any wallet.
10. **The paired asset is fixed at deployment and cannot be verified on-chain.** The contract
   trusts that the address supplied for USDT is genuinely BSC-USDT
   (`0x55d398326f99059fF775485246999027B3197955`). This is a deployment-time concern rather
   than a code defect — it is hardcoded in the deployment script and is publicly checkable on
   BscScan once deployed, and it is immutable thereafter.
11. **Liquidity is measured from the USDT side of the pool only** (`reserve × 2`). This is an
   approximation for an imbalanced pool, and a deliberate one: valuing the pool from the
   stablecoin side cannot be inflated by pushing BUBXP into the pair, whereas counting the BUBXP
   side could be. Errors also fall in the safe direction — dumping BUBXP shrinks the USDT side,
   which *raises* the tax.
12. An independent third-party audit is still recommended before the project scales.

---

## 7. Design decisions agreed with the client

These are deliberate changes to the supplied contract made on the client's instruction or with
the client's approval. They are not vulnerabilities.

| Decision | Implemented as |
|---|---|
| Token name and symbol | **Albubux Power / BUBXP** — distinct from the earlier BUBX token |
| Total supply | **1,000,000,000** BUBXP, 18 decimals, fixed — no mint function |
| Trading pair | **BUBXP / USDT** on PancakeSwap V2. Pairing against a stablecoin removed the Chainlink price-feed dependency entirely |
| Sell tax tiers | <$25k 5% · $25k–$50k 4% · $50k–$100k 3% · $100k–$250k 2% · $250k–$500k 1% · ≥$500k 0% |
| Holding points ratio | Tied to supply: 0.0001% of supply held for one day = 1 point (1,000 BUBXP/day) |
| Tax exemptions | Owner-managed list, hard cap of 5 addresses, publicly listed; required for the presale launchpad and future platform contracts. Cannot touch the contract's own exemption or re-grant the deployer's. Permanent lock available but not applied at launch |
| Ownership transfer | Single-step (`Ownable`), matching the most common token pattern |

---

## 8. Deployment record

### BSC Testnet

| | |
|---|---|
| Token (source verified) | [`0x029B97c5F5500B178DdE78f5859acF7003AbDFaf`](https://testnet.bscscan.com/address/0x029B97c5F5500B178DdE78f5859acF7003AbDFaf#code) |
| PancakeSwap pair | [`0x38409d9B3426C87CFb18a7Dc2bC50B2757a3746E`](https://testnet.bscscan.com/address/0x38409d9B3426C87CFb18a7Dc2bC50B2757a3746E) |
| Result | 50 / 50 on-chain checks passed — see the Testnet proof report |

### BNB Chain mainnet — 17 September 2026

The mainnet contract was compiled from source identical to the tested testnet contract. The
launch was first dry-run end to end on a mainnet fork, then executed live with an on-chain check
after every step.

| | |
|---|---|
| Token (source verified) | [`0xE90AdaB34AD3e494e1391959cb6d18c468f2648C`](https://bscscan.com/address/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C#code) |
| Swap receiver helper (source verified) | [`0xAd4e8522974f533757cd130Eb45426f5d8673486`](https://bscscan.com/address/0xAd4e8522974f533757cd130Eb45426f5d8673486#code) |
| PancakeSwap BUBXP/USDT pair | [`0xc9775cA7Bf459F64cf7a3f3eface55145E769aeF`](https://bscscan.com/address/0xc9775cA7Bf459F64cf7a3f3eface55145E769aeF) |
| PancakeSwap V2 Router | `0x10ED43C718714eb63d5aA57B78B54704E256024E` |
| USDT (BSC-USD) | `0x55d398326f99059fF775485246999027B3197955` |
| Owner | `0x8f1FD9a05bE1291Adb62E4EA1D068c03C057fd16` (client) |
| Compiler | Solidity 0.8.24, optimizer 200 runs, EVM paris · OpenZeppelin Contracts 5.6.1 |

| Step | Transaction |
|---|---|
| 1. Contract deployed | [0x5a3b7462…17dbf](https://bscscan.com/tx/0x5a3b7462d9d56674ff2fbf684468d5dc4f224666aa8ac06aaaa539fef1617dbf) |
| 2. PancakeSwap pair created | [0x4fca791d…33272](https://bscscan.com/tx/0x4fca791d19debbf90455d3bf9c73a04d7196d723074ac1ff2ef33e9c56e33272) |
| 3. Full 1,000,000,000 BUBXP transferred to client | [0x60632916…12052](https://bscscan.com/tx/0x60632916384d195c15b7d03b4d85ca7b194e379bc5dfdf315584aefd1ed12052) |
| 4. Deployer tax exemption permanently renounced | [0xe88ff17e…f2cdf](https://bscscan.com/tx/0xe88ff17e6c07582c2fa7a281dfb5c45c9156cc80e65e45618f2e219d61df2cdf) |
| 5. Ownership transferred to client | [0x2997efa7…cf77b](https://bscscan.com/tx/0x2997efa76b62310bf7a0d7ffb7f777c0a34583ae74f82134875e6619247cf77b) |

Final state confirmed on mainnet after launch: the client is the owner and holds the full supply;
the deployer holds no tokens, no ownership and no tax exemption; no addresses are exempt.
