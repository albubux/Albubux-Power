# Albubux Power (BUBXP) — Line-by-line code changes

Historical changes made to the supplied contract, shown as before → after, with the original internal review finding IDs. These IDs are retained for traceability and should not be confused with the independent auditor's finding IDs.

The official Block Solutions security audit is available at [Albubux Power (BUBXP) — official audit profile](https://blocksolutions.tech/audits/albubux-power-bubxp). See [AUDIT-REPORT.md](./AUDIT-REPORT.md) for the current audit summary and report links.

Original file: 365 lines. Final deployed file: 637 lines.

---

## 1. Imports — M-3 (would not compile)

**Before**
```solidity
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";   // original
import "@openzeppelin/contracts/security/ReentrancyGuard.sol";
```

**After**
```solidity
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
```

`security/ReentrancyGuard.sol` does not exist in OpenZeppelin v5 — it moved to `utils/`. The
rest of the contract already used v5-only APIs (`Ownable(msg.sender)`), so the file could not
compile against any single OZ version. The three added imports support the USDT pairing.

---

## 2. Router interface — rewritten for a token/token pair (C-1 follow-on)

**Before** — BNB-based
```solidity
interface IPancakeRouter02 {
    function factory() external pure returns (address);
    function WETH() external pure returns (address); // WBNB on BSC
    function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory amounts);
    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint amountIn, uint amountOutMin, address[] calldata path, address to, uint deadline
    ) external;
    function addLiquidityETH(
        address token, uint amountTokenDesired, uint amountTokenMin,
        uint amountETHMin, address to, uint deadline
    ) external payable returns (uint amountToken, uint amountETH, uint liquidity);
}
```

**After** — USDT-based, plus the factory interface needed to wire the pair
```solidity
interface IPancakeFactory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
    function createPair(address tokenA, address tokenB) external returns (address pair);
}

interface IPancakeRouter02 {
    function factory() external pure returns (address);
    function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory amounts);
    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint amountIn, uint amountOutMin, address[] calldata path, address to, uint deadline
    ) external;
    function addLiquidity(
        address tokenA, address tokenB, uint amountADesired, uint amountBDesired,
        uint amountAMin, uint amountBMin, address to, uint deadline
    ) external returns (uint amountA, uint amountB, uint liquidity);
}
```

The pool is BUBX/USDT, so both sides are ERC20 — the BNB-specific router functions no longer
apply. `receive() external payable {}` was also removed from the token: no native BNB ever
touches the contract now.

---

## 3. New contract: `BUBXSwapReceiver` — C-3 (auto-liquidity could never work)

**Before** — did not exist.

**After**
```solidity
contract BUBXSwapReceiver {
    using SafeERC20 for IERC20;

    address public immutable token;
    IERC20 public immutable pairedAsset;

    constructor(address pairedAsset_) {
        token = msg.sender;
        pairedAsset = IERC20(pairedAsset_);
    }

    function sweep() external returns (uint256 amount) {
        require(msg.sender == token, "only token");
        amount = pairedAsset.balanceOf(address(this));
        if (amount > 0) pairedAsset.safeTransfer(token, amount);
    }
}
```

PancakeSwap's pair enforces `require(to != token0 && to != token1, 'Pancake: INVALID_TO')`.
BUBX is one of the pair's two tokens, so it cannot receive its own swap output — every
conversion would have reverted forever. This helper receives the USDT and hands it straight
back. It has no owner, no configuration, and nothing can be extracted from it.

---

## 4. Points ratio — L-1 (tied to supply instead of a fixed number)

**Before**
```solidity
uint256 public constant TOKENS_PER_POINT_DAY = 1_000 ether;
```

**After**
```solidity
uint256 public constant POINTS_SUPPLY_DIVISOR = 1_000_000;
uint256 public immutable TOKENS_PER_POINT_DAY; // = initialSupply_ / POINTS_SUPPLY_DIVISOR
```
set in the constructor as
```solidity
require(initialSupply_ / POINTS_SUPPLY_DIVISOR > 0, "supply too small for points ratio");
TOKENS_PER_POINT_DAY = initialSupply_ / POINTS_SUPPLY_DIVISOR;
```

A fixed 1,000-token constant means a dust holding farms full points if the supply is large.
Now 1 point = 0.0001% of supply held for a day, as agreed. At 1,000,000,000 supply this equals
1,000 BUBX/day — the same number, but now it scales if the supply ever changes.

---

## 5. DEX wiring — C-1, M-2

**Before**
```solidity
IPancakeRouter02 public immutable pancakeRouter;
address public immutable pancakePair;    // fixed at deploy
address public immutable pairedAsset;
address public immutable priceFeed;      // Chainlink-style feed
```

**After**
```solidity
IPancakeRouter02 public immutable pancakeRouter;
address public immutable pairedAsset;
BUBXSwapReceiver public immutable swapReceiver;

address public pancakePair;      // no longer immutable — set once by initializePair()
bool public pairInitialized;
```

`priceFeed` is gone entirely (USDT is already USD-denominated, so no oracle is needed).
`pancakePair` cannot be `immutable` because the real address is only knowable after the
contract exists.

---

## 6. New state: `deployer` — M-5

**Before** — did not exist.

**After**
```solidity
address public immutable deployer;
```
set in the constructor before the exemption is granted:
```solidity
deployer = msg.sender;
isExcludedFromTax[msg.sender] = true;
```

Needed because the renouncement used to clear the exemption from `owner()`, which is a
different address once ownership is handed over. See change 16.

---

## 7. Constructor signature — one fewer parameter

**Before**
```solidity
constructor(
    address router_,
    address pairedAsset_,
    address priceFeed_,
    TaxTier[] memory tiers_,
    uint256 initialSupply_
) ERC20("BUBX", "BUBX") Ownable(msg.sender) {
```

**After**
```solidity
constructor(
    address router_,
    address pairedAsset_,
    TaxTier[] memory tiers_,
    uint256 initialSupply_
) ERC20("Albubux Power", "BUBXP") Ownable(msg.sender) {
    require(router_ != address(0), "router required");
    require(pairedAsset_ != address(0), "paired asset required");
```

---

## 8. Tier validation — M-1 (the "tax falls as liquidity rises" guarantee)

**Before**
```solidity
require(tiers_.length > 0, "tiers required");
require(tiers_[tiers_.length - 1].sellTaxBps == 0, "top tier must be 0%");
for (uint256 i = 0; i < tiers_.length; i++) {
    require(tiers_[i].sellTaxBps <= MAX_SELL_TAX_BPS, "tier exceeds 5% cap");
    _taxTiers.push(tiers_[i]);
}
```

**After**
```solidity
require(tiers_.length > 0, "tiers required");
require(tiers_[tiers_.length - 1].sellTaxBps == 0, "top tier must be 0%");
for (uint256 i = 0; i < tiers_.length; i++) {
    require(tiers_[i].sellTaxBps <= MAX_SELL_TAX_BPS, "tier exceeds 5% cap");
    if (i > 0) {
        require(tiers_[i].liquidityUsdFloor > tiers_[i - 1].liquidityUsdFloor, "floors must strictly increase");
        require(tiers_[i].sellTaxBps <= tiers_[i - 1].sellTaxBps, "tax must not increase with liquidity");
    }
    _taxTiers.push(tiers_[i]);
}
```

Previously, a tier array supplied in the wrong order would produce a tax that *rose* as
liquidity grew, and nothing would reject it. The promised behaviour depended entirely on the
deploy script being written correctly; now the contract enforces it.

---

## 9. `_computePair()` removed, `initializePair()` added — C-1 (the 30-minute freeze)

**Before**
```solidity
pancakePair = _computePair(router_, pairedAsset_);
isAmmPair[pancakePair] = true;

// ...

function _computePair(address router_, address pairedAsset_) private view returns (address) {
    router_; pairedAsset_;
    return address(0); // placeholder — see deployment notes
}
```

**After** — removed from the constructor entirely, replaced by
```solidity
function initializePair() external onlyOwner {
    require(!pairInitialized, "pair already initialized");
    IPancakeFactory factory = IPancakeFactory(pancakeRouter.factory());
    address pair = factory.getPair(address(this), pairedAsset);
    if (pair == address(0)) {
        pair = factory.createPair(address(this), pairedAsset);
    }
    pancakePair = pair;
    isAmmPair[pair] = true;
    pairInitialized = true;
    emit PairInitialized(pair);
}
```

The stub permanently set the pool address to `address(0)` and marked the zero address as an AMM
pair (M-2). Combined with the reverting price-feed stub, this froze every transfer roughly 30
minutes after launch, unrecoverably.

Deliberately uses the factory rather than a hardcoded CREATE2 init-code-hash prediction, which
silently points at a wrong address if the hash differs by compiler version.

---

## 10. Tax calculation in `_update()` — L-4, L-5

**Before**
```solidity
uint256 taxAmount = 0;
bool isSell = isAmmPair[to] && !isExcludedFromTax[from];
bool isBuy = isAmmPair[from] && !isExcludedFromTax[to];   // never used

if (isSell && amount > 0) {
    uint16 bps = _currentSellTaxBps();
    taxAmount = (amount * bps) / 10_000;
}

if (taxAmount > 0) {
    super._update(from, address(this), taxAmount);
    amount -= taxAmount;
    emit SellTaxApplied(taxAmount, _currentSellTaxBps(), lastCheckpointLiquidityUsd);
}
```

**After**
```solidity
uint256 taxAmount = 0;
uint16 bps = 0;
bool isSell = isAmmPair[to] && !isExcludedFromTax[from];

if (isSell && amount > 0) {
    bps = _currentSellTaxBps();
    taxAmount = (amount * bps) / 10_000;
}

if (taxAmount > 0) {
    super._update(from, address(this), taxAmount);
    amount -= taxAmount;
    emit SellTaxApplied(taxAmount, bps, lastCheckpointLiquidityUsd);
}
```

`isBuy` was dead code. The rate is now read once and reused, so the reported rate cannot
structurally differ from the rate charged.

**Unchanged and correct:** buys and wallet-to-wallet transfers are still untaxed, and the tax is
still computed *before* `_refreshLiquidityCheckpoint()` runs — so a transaction can never
influence its own tax tier.

---

## 11. Auto-liquidity trigger — C-2 (sells could revert)

**Before**
```solidity
if (!_inSwap && !isAmmPair[from] && balanceOf(address(this)) >= swapThreshold) {
    _swapCollectedTaxForLiquidity();
}
```

**After**
```solidity
if (!_inSwap && !isAmmPair[from] && !isAmmPair[to] && balanceOf(address(this)) >= swapThreshold) {
    _swapCollectedTaxForLiquidity();
}
```

One added condition, but it is the difference between working and broken. The original excluded
buys (`from == pair`) but not sells (`to == pair`), so during a sell the contract re-entered the
router mid-trade and could make the user's own sell revert.

---

## 12. New: `triggerLiquidityConversion()` — supports C-2

**Before** — did not exist.

**After**
```solidity
function triggerLiquidityConversion() external {
    require(!_inSwap, "swap in progress");
    require(balanceOf(address(this)) >= swapThreshold, "below threshold");
    _swapCollectedTaxForLiquidity();
}
```

Because conversion no longer runs during trades, it would otherwise depend on incidental
wallet-to-wallet transfers. Anyone — a keeper bot, the team, any holder — can now convert
collected tax at any time without ever touching someone else's trade.

---

## 13. Liquidity checkpoint — C-1, M-4 (launch charged 5% instead of 4%)

**Before**
```solidity
function _refreshLiquidityCheckpoint() private {
    if (block.timestamp < lastCheckpointTimestamp + LIQUIDITY_CHECKPOINT_INTERVAL) return;
    lastCheckpointLiquidityUsd = _spotLiquidityUsd();
    lastCheckpointTimestamp = block.timestamp;
}
```

**After**
```solidity
function refreshLiquidityCheckpoint() external {
    _refreshLiquidityCheckpoint();
}

function _refreshLiquidityCheckpoint() private {
    if (!pairInitialized) return;
    if (block.timestamp < lastCheckpointTimestamp + LIQUIDITY_CHECKPOINT_INTERVAL) return;

    uint256 liq = _spotLiquidityUsd();
    if (liq == 0 && lastCheckpointTimestamp == 0) return;

    lastCheckpointLiquidityUsd = liq;
    lastCheckpointTimestamp = block.timestamp;
}
```

Three changes: it no longer runs before the pair is wired (part of the C-1 freeze fix); it
refuses to record a `$0` reading before the first real checkpoint; and a permissionless refresh
was added for the launch sequence.

The `$0` guard matters because seeding liquidity transfers BUBX to the pair *before* the pair
syncs its reserves — so the checkpoint taken during seeding recorded `$0`, and the 30-minute
rate limit then held it. Every seller in the first half hour paid **5% instead of 4%**.

The public refresh grants no new capability: any holder could already commit a checkpoint by
making a transfer, and it obeys the same 30-minute interval.

---

## 14. Liquidity valuation — C-1 (oracle removed)

**Before**
```solidity
function _spotLiquidityUsd() public view returns (uint256) {
    (uint112 r0, uint112 r1,) = IPancakePair(pancakePair).getReserves();
    address token0 = IPancakePair(pancakePair).token0();
    uint256 pairedReserve = token0 == pairedAsset ? r0 : r1;

    uint256 pairedUsdPrice = priceFeed == address(0)
        ? 1e18
        : _getFeedPriceUsd(priceFeed);

    return (pairedReserve * pairedUsdPrice * 2) / 1e18;
}

function _getFeedPriceUsd(address feed) private view returns (uint256) {
    feed;
    revert("wire real price feed before deploy");   // <-- froze the token
}
```

**After**
```solidity
function _spotLiquidityUsd() public view returns (uint256) {
    if (!pairInitialized) return 0;
    (uint112 r0, uint112 r1,) = IPancakePair(pancakePair).getReserves();
    address token0 = IPancakePair(pancakePair).token0();
    uint256 pairedReserve = token0 == pairedAsset ? r0 : r1;

    uint8 pairedDecimals = IERC20Metadata(pairedAsset).decimals();
    uint256 normalized = pairedDecimals >= 18
        ? pairedReserve / (10 ** (pairedDecimals - 18))
        : pairedReserve * (10 ** (18 - pairedDecimals));

    return normalized * 2;
}
```

`_getFeedPriceUsd()` was deleted outright. Pairing against USDT means the paired reserve *is*
the USD value — no oracle, no feed address per network, no staleness risk, one less external
dependency that can break.

---

## 15. Auto-liquidity conversion — C-3, H-1, H-2, L-2, L-3

**Before**
```solidity
uint256 half = contractBal / 2;
uint256 otherHalf = contractBal - half;

uint256 bnbBefore = address(this).balance;
_approve(address(this), address(pancakeRouter), half);

address[] memory path = new address[](2);
path[0] = address(this);
path[1] = pancakeRouter.WETH();

uint256[] memory quoted = pancakeRouter.getAmountsOut(half, path);   // outside try/catch
uint256 expectedBnb = quoted[1];
uint256 minBnbOut = expectedBnb - (expectedBnb * MAX_SWAP_SLIPPAGE_BPS) / 10_000;

try pancakeRouter.swapExactTokensForETHSupportingFeeOnTransferTokens(
    half, minBnbOut, path, address(this), block.timestamp    // <-- INVALID_TO
) {
    uint256 bnbReceived = address(this).balance - bnbBefore;
    if (bnbReceived > 0) {
        _approve(address(this), address(pancakeRouter), otherHalf);
        uint256 tokenMin = otherHalf - (otherHalf * MAX_SWAP_SLIPPAGE_BPS) / 10_000;   // <-- deadlock
        uint256 ethMin = bnbReceived - (bnbReceived * MAX_SWAP_SLIPPAGE_BPS) / 10_000;
        pancakeRouter.addLiquidityETH{value: bnbReceived}(          // not wrapped
            address(this), otherHalf, tokenMin, ethMin, LP_BURN_ADDRESS, block.timestamp
        );
        emit LiquidityAutoAdded(otherHalf, bnbReceived);
    }
} catch {
    // silent
}
```

**After**
```solidity
uint256 half = contractBal / 2;
uint256 otherHalf = contractBal - half;

if (half == 0) return;                                    // L-3: dust / tiny threshold

address[] memory path = new address[](2);
path[0] = address(this);
path[1] = pairedAsset;

uint256 minPairedOut;
try pancakeRouter.getAmountsOut(half, path) returns (uint256[] memory quoted) {   // H-1
    uint256 expected = quoted[1];
    minPairedOut = expected - (expected * MAX_SWAP_SLIPPAGE_BPS) / 10_000;
} catch (bytes memory reason) {
    emit LiquidityConversionFailed("quote", reason);      // L-2
    return;
}

_approve(address(this), address(pancakeRouter), half);

try pancakeRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(
    half, minPairedOut, path, address(swapReceiver), block.timestamp    // C-3
) {
    swapReceiver.sweep();
    uint256 pairedReceived = IERC20(pairedAsset).balanceOf(address(this));
    if (pairedReceived > 0) {
        _approve(address(this), address(pancakeRouter), otherHalf);
        IERC20(pairedAsset).forceApprove(address(pancakeRouter), pairedReceived);
        try pancakeRouter.addLiquidity(
            address(this), pairedAsset, otherHalf, pairedReceived, 0, 0,   // H-2: mins now 0
            LP_BURN_ADDRESS, block.timestamp
        ) returns (uint256 tokenUsed, uint256 pairedUsed, uint256) {
            emit LiquidityAutoAdded(tokenUsed, pairedUsed);
        } catch (bytes memory reason) {
            emit LiquidityConversionFailed("addLiquidity", reason);
        }
    }
} catch (bytes memory reason) {
    emit LiquidityConversionFailed("swap", reason);
}
```

Five fixes in one function:

- **C-3** — output goes to `swapReceiver`, not `address(this)`, or the pair rejects it.
- **H-1** — `getAmountsOut` is inside a `try`. Previously a failed quote reverted the *user's*
  transfer.
- **H-2** — the `addLiquidity` minimums are now `0`. Selling half deliberately moves the pool
  ratio, so demanding both sides land within 3% made conversion revert forever in thin pools.
  The 3% cap is kept on the swap leg, which is where value could actually be extracted; on this
  leg the LP goes to the burn address and any unused remainder rolls into the next conversion.
- **L-2** — failures emit a diagnosable event instead of vanishing silently.
- **L-3** — a zero `half` returns early instead of making the router reject a zero-amount quote.

**Unchanged:** LP tokens still go to `LP_BURN_ADDRESS`, and there is still no other recipient
anywhere in the contract.

---

## 16. `setSwapThreshold()` — L-3

**Before**
```solidity
function setSwapThreshold(uint256 newThreshold) external onlyOwner {
    require(newThreshold <= totalSupply() / 100, "threshold too large");
    swapThreshold = newThreshold;
}
```

**After**
```solidity
function setSwapThreshold(uint256 newThreshold) external onlyOwner {
    require(newThreshold > 0, "threshold zero");
    require(newThreshold <= totalSupply() / 100, "threshold too large");
    swapThreshold = newThreshold;
}
```

---

## 17. `renounceDeployerTaxExemption()` — M-5 and M-6

**Before**
```solidity
function renounceDeployerTaxExemption() external {
    require(!deployerExemptionRenounced, "already renounced");
    deployerExemptionRenounced = true;
    isExcludedFromTax[owner()] = false;
}
```

**After**
```solidity
function renounceDeployerTaxExemption() external onlyOwner {
    require(!deployerExemptionRenounced, "already renounced");
    deployerExemptionRenounced = true;
    isExcludedFromTax[deployer] = false;
}
```

Two words changed, two separate bugs closed:

- **`owner()` → `deployer` (M-5).** The exemption was granted to `msg.sender` at deploy but
  cleared from `owner()`. Since ownership is handed to the project as the *last* launch step,
  calling this afterwards would clear the project's never-granted exemption, permanently burn
  the one-shot flag, and leave **the deployer tax-exempt forever**.
- **`external` → `external onlyOwner` (M-6).** While permissionless, anyone could call this in
  the window before liquidity was seeded — for the price of gas. The seeding transfer would then
  count as a sell, diverting 5% of the intended liquidity and opening the pool mispriced, with
  no way to undo it.

Restricting it costs nothing: the result is publicly verifiable via `deployerExemptionRenounced()`
and `isExcludedFromTax(deployer)`, and the project ends up as owner, so it can always perform the
renouncement without the deployer.

---

## 18. Token name and symbol — client specification

**Before**
```solidity
) ERC20("BUBX", "BUBX") Ownable(msg.sender) {
```

**After**
```solidity
) ERC20("Albubux Power", "BUBXP") Ownable(msg.sender) {
```

The client specified the name **Albubux Power** and chose the symbol **BUBXP**, so the new token
cannot be confused with the earlier BUBX token. Both are shown on BscScan, PancakeSwap and in
every wallet, and both are permanent once deployed.

---

## 19. `receive()` removed

**Before**
```solidity
receive() external payable {}
```

**After** — removed. No native BNB path exists now that the pair is BUBXP/USDT.

---

## 20. Single-step ownership transfer — client request

**Before**
```solidity
import "@openzeppelin/contracts/access/Ownable2Step.sol";
contract BUBXToken is ERC20, Ownable2Step, ReentrancyGuard {
```

**After**
```solidity
import "@openzeppelin/contracts/access/Ownable.sol";
contract BUBXToken is ERC20, Ownable, ReentrancyGuard {
```

Changed at the client's request to the pattern most commonly used in token contracts.
`transferOwnership` moves ownership immediately, with no `acceptOwnership` step. The tradeoff is
that a mistyped destination loses ownership permanently, so the launch transfer was
checksum-validated against the client's address before sending.

---

## 21. Tax exemption list — client request

**Before** — no exemption setter existed. A launchpad adds initial liquidity from its own
contract, so a PinkSale/DexSale launch would have been taxed at the top tier and opened short.

**After**
```solidity
uint256 public constant MAX_EXEMPT_ADDRESSES = 5;   // hard cap, not owner-changeable
address[] private _exemptList;                      // publicly enumerable
bool public exemptionsLocked;                       // one-way

function setExemption(address account, bool exempt) external onlyOwner {
    require(!exemptionsLocked, "exemptions locked");
    require(account != address(0), "zero address");
    require(account != address(this), "contract exemption is permanent");
    require(account != deployer, "use renounceDeployerTaxExemption");
    require(isExcludedFromTax[account] != exempt, "no change");

    if (exempt) {
        require(_exemptList.length < MAX_EXEMPT_ADDRESSES, "exempt list full");
        isExcludedFromTax[account] = true;
        _exemptList.push(account);
    } else {
        isExcludedFromTax[account] = false;
        // swap-and-pop removal from _exemptList
    }
    emit ExemptionSet(account, exempt);
}

function exemptAddresses() external view returns (address[] memory) { return _exemptList; }

function lockExemptionsForever() external onlyOwner {
    require(!exemptionsLocked, "already locked");
    exemptionsLocked = true;
    // clears every address in _exemptList
    emit ExemptionsLocked();
}
```

Needed for the presale launchpad and, as the client confirmed, for platform contracts that will
later use BUBXP as a payment method. Deliberately bounded:

- **At most 5 addresses** at any time, enforced in code.
- **Fully public.** `exemptAddresses()` lists every exempt address.
- **Cannot reach the protected exemptions.** The token contract's own exemption can never be
  removed (that would make it tax its own liquidity conversion), and the deployer's exemption can
  never be re-granted once renounced.
- **Cannot affect anyone else.** An exemption only decides whether that address pays the sell
  tax; it cannot block any holder from buying, selling or transferring.
- **Permanently closable.** `lockExemptionsForever()` clears the list and disables the setter for
  the life of the contract. Not applied at launch, because the platform will need exemptions.

---

## 22. `renounceOwnership()` guarded — M-7

**Before** — inherited from OpenZeppelin unchanged, callable at any time.

**After**
```solidity
function renounceOwnership() public override onlyOwner {
    require(deployerExemptionRenounced, "renounce deployer exemption first");
    super.renounceOwnership();
}
```

Without this, renouncing ownership before closing the deployer's exemption would have left the
deployer permanently tax-exempt, because the owner-only renouncement could never be called again.

---

## What was NOT changed

These were reviewed and left as they were, because they were already correct:

- Buy tax and wallet-to-wallet transfer tax are 0%.
- The 5% ceiling, enforced per tier at construction.
- No blacklist, pause, trading lock, mint, or confiscation function — none existed, none added.
- The points accrual algorithm itself (finalizing both sides *before* balances change), which is
  what makes points non-duplicable across wallet transfers.
- LP tokens burned to `0x…dEaD`.
- Tax computed before the checkpoint refresh, so a transaction cannot set its own tier.
- The points multiplication order — reviewed for overflow and found to have ~23 orders of
  magnitude of headroom at this supply, so `mulDiv` would add gas for no benefit.
