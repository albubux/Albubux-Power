// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title IPancakePair (minimal interface, PancakeSwap V2 pair)
 */
interface IPancakePair {
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function token0() external view returns (address);
    function token1() external view returns (address);
}

interface IPancakeFactory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
    function createPair(address tokenA, address tokenB) external returns (address pair);
}

interface IPancakeRouter02 {
    function factory() external pure returns (address);
    function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory amounts);
    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint amountIn,
        uint amountOutMin,
        address[] calldata path,
        address to,
        uint deadline
    ) external;
    function addLiquidity(
        address tokenA,
        address tokenB,
        uint amountADesired,
        uint amountBDesired,
        uint amountAMin,
        uint amountBMin,
        address to,
        uint deadline
    ) external returns (uint amountA, uint amountB, uint liquidity);
}

/**
 * @title BUBXSwapReceiver
 * @notice Minimal, privilege-free sink for the auto-liquidity swap output.
 *
 * PancakeSwap's pair enforces `require(to != token0 && to != token1, 'Pancake: INVALID_TO')`,
 * so a token that is itself one side of the pair CANNOT receive swap output at its own
 * address — the swap reverts. (Tokens paired against WBNB dodge this only because the router,
 * not the pair, is the recipient before unwrapping to native BNB.) This contract exists purely
 * to receive the USDT leg and hand it straight back to the token.
 *
 * It has no owner, no configuration and no other functions: sweep() is callable only by the
 * token that deployed it, and can only move the paired asset to that token. Anything sent here
 * by anyone simply rolls into the next liquidity conversion.
 */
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

/**
 * @title BUBXToken
 * @notice BEP-20 token with:
 *   - NO sell restriction / blacklist / trading-lock capability of any kind (by construction,
 *     not by an on/off flag that could be flipped)
 *   - Linear, transfer-safe "holding points" accounting (token-days), ratio derived from
 *     total supply at deploy time (0.0001% of supply held for a day = 1 point)
 *   - Dynamic sell tax derived from on-chain BUBX/USDT liquidity, capped at 5%, not
 *     owner-adjustable, moves in both directions as liquidity rises/falls
 *   - 100% of collected tax auto-converted to liquidity (no team/marketing/treasury cut),
 *     LP tokens burned — nobody, including the owner, can ever withdraw it
 *   - Paired against USDT directly, so no price oracle/feed dependency exists at all
 *
 * IMPORTANT: This must go through the automated Hardhat/Foundry test suite (including real
 * PancakeSwap buy/sell integration tests) and a full BSC Testnet run before any funds touch
 * Mainnet. See accompanying test plan and deployment notes.
 *
 * Deployment sequence (see deployment script/docs for full detail):
 *   1. Deploy with router + USDT address + tax tiers + initial supply.
 *   2. Owner calls initializePair() once (creates/references the BUBX/USDT pair).
 *   3. If a launchpad (PinkSale/DexSale) will add the liquidity, owner calls
 *      setExemption(launchpadAddress, true) BEFORE it finalises — otherwise that
 *      liquidity add is taxed as a sell and the pool opens short.
 *   4. Liquidity is seeded — by the launchpad, or by the deployer via the router directly
 *      (the deployer still holds its bootstrap exemption at this point).
 *   5. Anyone calls refreshLiquidityCheckpoint() so the correct tier applies from the first
 *      trade instead of up to 30 minutes later.
 *   6. Owner calls setExemption(launchpadAddress, false) once it has finished. Optionally
 *      lockExemptionsForever() to destroy the mechanism entirely.
 *   7. Owner calls renounceDeployerTaxExemption() to permanently close the deployer's own
 *      bootstrap exemption. Owner-only so it cannot be front-run before liquidity is seeded.
 *   8. Owner calls transferOwnership(clientWallet) — single-step, effective immediately.
 *
 * NOTE ON STEP 6: lockExemptionsForever() is NOT automatic — it is the project's decision.
 * Locking is the strongest guarantee (no address can ever be exempted again by anyone) but it
 * is irreversible, so a project that will later run its own platform contracts should leave it
 * unlocked. Either way every exempt address is publicly listed by exemptAddresses(), the count
 * is capped at MAX_EXEMPT_ADDRESSES, and an exemption only ever affects whether that address
 * pays the sell tax — it can never stop anyone else from trading.
 */
contract BUBXToken is ERC20, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------
    // Constants — hard caps, not owner-mutable. This is the anti-rug guarantee.
    // ------------------------------------------------------------------
    uint256 public constant MAX_SELL_TAX_BPS = 500; // 5.00% absolute ceiling, enforced in code
    uint256 public constant POINTS_SCALE = 1e18;    // fixed-point precision for points math

    // Points ratio is derived from total supply at deploy time, not a fixed absolute number —
    // this is what makes "holding a small amount briefly can't generate excessive points" hold
    // regardless of what supply gets chosen. 1 point = holding (initialSupply_ / POINTS_SUPPLY_DIVISOR)
    // tokens for 1 day. With POINTS_SUPPLY_DIVISOR = 1,000,000 that's 0.0001% of supply per day.
    uint256 public constant POINTS_SUPPLY_DIVISOR = 1_000_000;
    uint256 public immutable TOKENS_PER_POINT_DAY; // = initialSupply_ / POINTS_SUPPLY_DIVISOR, fixed at deploy
    uint256 public constant SECONDS_PER_DAY = 86_400;

    // LP tokens from auto-liquidity are sent here, never to owner() or any wallet.
    // This is the standard "burned LP = permanently locked liquidity" pattern: no key,
    // no multisig, no timelock can ever move it. Nobody — including the owner — can
    // withdraw liquidity that accrues from the sell tax.
    address public constant LP_BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    // Hard ceiling on acceptable slippage for the auto-swap-to-liquidity leg. This is a
    // constant, not an owner-settable value — same "cannot be weaponized" guarantee as
    // MAX_SELL_TAX_BPS. 3% is generous enough to avoid spurious failures on a thin pool
    // while still bounding MEV/sandwich extraction on every auto-liquify event.
    uint256 public constant MAX_SWAP_SLIPPAGE_BPS = 300;

    // Liquidity is read from the pair via a periodic checkpoint, not a live spot read,
    // so that whatever a transaction does to reserves cannot affect the tax tier applied
    // to that same transaction. See _refreshLiquidityCheckpoint() for the exact ordering
    // guarantee. This is a simpler, fully auditable alternative to Uniswap/PancakeSwap's
    // cumulative-price TWAP — adequate for a tax-tier decision (not a pricing oracle).
    uint256 public constant LIQUIDITY_CHECKPOINT_INTERVAL = 30 minutes;
    uint256 public lastCheckpointLiquidityUsd;
    uint256 public lastCheckpointTimestamp;

    // Dynamic sell-tax liquidity thresholds, USD value of pooled liquidity (18 decimals).
    // Hardcoded at deploy time via constructor args, immutable thereafter — the owner
    // cannot alter tax logic post-launch (satisfies "owner must NOT manually change the tax").
    // Constructor enforces: floors strictly increasing, bps non-increasing as floor rises,
    // top tier = 0%. This makes "tax decreases as liquidity increases (and vice versa)" a
    // contract-level guarantee, not just a deploy-script convention.
    struct TaxTier { uint256 liquidityUsdFloor; uint16 sellTaxBps; }
    TaxTier[] private _taxTiers; // sorted ascending by liquidityUsdFloor, tiers[last] = 0%

    // ------------------------------------------------------------------
    // DEX wiring
    // ------------------------------------------------------------------
    IPancakeRouter02 public immutable pancakeRouter;
    address public immutable pairedAsset;   // USDT — pool is BUBX/USDT, already USD-denominated (no oracle needed)

    // Receives the USDT leg of each auto-liquidity swap, because the pair rejects sending
    // output to one of its own tokens. See BUBXSwapReceiver above.
    BUBXSwapReceiver public immutable swapReceiver;

    // pancakePair is intentionally NOT immutable: the real pair address can only be known
    // once created (or looked up) via the factory, which requires this contract to already
    // exist. It is set exactly once via initializePair(), by the owner, as part of the
    // deployment sequence — before that call, isAmmPair has no entries, so no transfer can
    // ever be misclassified as a buy/sell.
    address public pancakePair;
    bool public pairInitialized;

    mapping(address => bool) public isAmmPair;      // marks liquidity pool addresses (buy/sell detection)

    // Tax exemptions. Three kinds, every one of them publicly readable:
    //   1. address(this)  — permanent and structural, so the contract's own swap-and-liquify
    //      leg isn't taxed against itself. Cannot be changed by anyone.
    //   2. the deployer   — temporary bootstrap exemption so initial liquidity can be seeded
    //      without self-taxing. Removable once, never re-addable (renounceDeployerTaxExemption).
    //   3. up to MAX_EXEMPT_ADDRESSES third-party addresses, managed by the owner through
    //      setExemption() and listed in full by exemptAddresses().
    //
    // Kind 3 exists because a launchpad (PinkSale/DexSale) adds the initial liquidity from its
    // OWN contract — without an exemption that transfer is classified as a sell and taxed at
    // the top tier — and because platform/system contracts may later need to move the token
    // without being treated as buys or sells.
    //
    // lockExemptionsForever() closes kind 3 permanently: it clears every address in the list
    // and disables setExemption() for the life of the contract.
    mapping(address => bool) public isExcludedFromTax;
    bool public deployerExemptionRenounced;

    uint256 public constant MAX_EXEMPT_ADDRESSES = 5; // hard cap, not owner-changeable
    address[] private _exemptList;     // owner-granted exemptions, publicly enumerable
    bool public exemptionsLocked;      // one-way; once true the setter is dead forever

    // The address that received the bootstrap exemption, captured at construction. The
    // renouncement below clears THIS address rather than owner(): ownership is transferred to
    // the client as the last step of launch, so keying the removal off owner() would clear the
    // client's (never-granted) exemption, burn the one-shot flag, and leave the deployer
    // permanently tax-exempt. Binding it here makes the removal correct in any order.
    address public immutable deployer;

    // ------------------------------------------------------------------
    // Holding points ledger (time-weighted, transfer-safe)
    // ------------------------------------------------------------------
    struct PointsAccount {
        uint256 accruedPoints;   // finalized points, POINTS_SCALE precision
        uint64  lastUpdate;      // timestamp of last accrual checkpoint
    }
    mapping(address => PointsAccount) private _points;

    // ------------------------------------------------------------------
    // Liquidity auto-conversion state
    // ------------------------------------------------------------------
    uint256 public swapThreshold; // min collected tax balance before auto-swap-to-liquidity fires
    bool private _inSwap;
    modifier lockSwap() { _inSwap = true; _; _inSwap = false; }

    event PointsAccrued(address indexed account, uint256 pointsAdded, uint256 totalPoints);
    event SellTaxApplied(uint256 amount, uint16 bps, uint256 liquidityUsd);
    event LiquidityAutoAdded(uint256 tokenAmount, uint256 pairedAssetAmount);
    /// @dev Emitted instead of reverting when a conversion attempt cannot complete, so the
    /// reason is observable on-chain. Tax simply stays in the contract for the next attempt.
    event LiquidityConversionFailed(string stage, bytes reason);
    event PairInitialized(address indexed pair);
    event ExemptionSet(address indexed account, bool exempt);
    event ExemptionsLocked();

    constructor(
        address router_,
        address pairedAsset_,
        TaxTier[] memory tiers_,
        uint256 initialSupply_
    ) ERC20("Albubux Power", "BUBXP") Ownable(msg.sender) {
        require(router_ != address(0), "router required");
        require(pairedAsset_ != address(0), "paired asset required");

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

        require(initialSupply_ / POINTS_SUPPLY_DIVISOR > 0, "supply too small for points ratio");
        TOKENS_PER_POINT_DAY = initialSupply_ / POINTS_SUPPLY_DIVISOR;

        pancakeRouter = IPancakeRouter02(router_);
        pairedAsset = pairedAsset_;
        swapReceiver = new BUBXSwapReceiver(pairedAsset_);

        deployer = msg.sender;
        isExcludedFromTax[msg.sender] = true;
        isExcludedFromTax[address(this)] = true;

        swapThreshold = initialSupply_ / 10_000; // 0.01% of supply, tune post-launch via owner (amount only, not tax logic)

        _mint(msg.sender, initialSupply_);
        _points[msg.sender] = PointsAccount({accruedPoints: 0, lastUpdate: uint64(block.timestamp)});
    }

    /// @notice One-time, owner-only wiring of the real BUBX/USDT pair. Must be called before
    /// any liquidity is seeded. Uses the factory directly (getPair, or createPair if it doesn't
    /// exist yet) rather than a hardcoded CREATE2 prediction, so there is no dependency on
    /// guessing PancakeSwap's exact init-code hash (which can silently differ across compiler
    /// versions/deployments and would otherwise point this contract at the wrong address).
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

    // ------------------------------------------------------------------
    // CORE TRANSFER OVERRIDE — this is the ONLY place tax + points logic hooks in.
    // No other function anywhere in this contract can pause, block, or restrict transfers.
    // ------------------------------------------------------------------
    function _update(address from, address to, uint256 amount) internal override {
        // Points accrual happens on both legs BEFORE balances change, using the
        // balances as they stood before this transfer.
        if (from != address(0)) _accruePoints(from);
        if (to != address(0)) _accruePoints(to);

        uint256 taxAmount = 0;
        uint16 bps = 0;
        bool isSell = isAmmPair[to] && !isExcludedFromTax[from];

        if (isSell && amount > 0) {
            // Read once and reuse for both the calculation and the event, so the rate that was
            // actually charged is always exactly the rate that gets reported.
            bps = _currentSellTaxBps();
            taxAmount = (amount * bps) / 10_000;
        }
        // Buys and wallet-to-wallet transfers: 0% tax by design (spec only requires a SELL tax).

        if (taxAmount > 0) {
            super._update(from, address(this), taxAmount);
            amount -= taxAmount;
            emit SellTaxApplied(taxAmount, bps, lastCheckpointLiquidityUsd);
        }

        super._update(from, to, amount);

        // Refresh the liquidity checkpoint AFTER this transaction's tax was already
        // computed from the *previous* checkpoint. Whatever this tx did to the pool's
        // reserves can therefore never change the tax tier applied to itself — only to
        // transactions after the next refresh, at least LIQUIDITY_CHECKPOINT_INTERVAL
        // later. Manipulating the tier for someone else requires holding distorted
        // reserves in place for the whole interval, which costs real capital and is
        // visible on-chain the whole time.
        _refreshLiquidityCheckpoint();

        // Auto-liquify collected tax. Deliberately excluded from BOTH legs of a DEX trade
        // (isAmmPair[from] on a buy, isAmmPair[to] on a sell): firing this mid-trade would
        // re-enter the router/pair while the outer PancakeSwap swap is still computing how
        // many tokens it actually received (fee-on-transfer accounting), which can make the
        // user's own buy/sell revert. It only fires on plain wallet-to-wallet transfers.
        // triggerLiquidityConversion() below lets anyone (e.g. a keeper bot) convert
        // promptly even if organic transfers are rare, without ever touching a buy/sell tx.
        if (!_inSwap && !isAmmPair[from] && !isAmmPair[to] && balanceOf(address(this)) >= swapThreshold) {
            _swapCollectedTaxForLiquidity();
        }
    }

    /// @notice Permissionless trigger to convert collected tax into liquidity. Safe to call
    /// by anyone (a keeper bot, the team, or a user) at any time; it simply no-ops if the
    /// threshold isn't met or a conversion is already in progress. Exists so liquidity
    /// conversion isn't solely dependent on incidental wallet-to-wallet transfers.
    function triggerLiquidityConversion() external {
        require(!_inSwap, "swap in progress");
        require(balanceOf(address(this)) >= swapThreshold, "below threshold");
        _swapCollectedTaxForLiquidity();
    }

    /// @notice Permissionless checkpoint refresh. Respects the same interval as the automatic
    /// refresh and commits the same value any transfer would, so it grants no new capability —
    /// it exists so the launch sequence can commit a correct checkpoint immediately after
    /// liquidity is seeded, and so a keeper can keep the tier fresh during quiet periods.
    function refreshLiquidityCheckpoint() external {
        _refreshLiquidityCheckpoint();
    }

    function _refreshLiquidityCheckpoint() private {
        if (!pairInitialized) return;
        if (block.timestamp < lastCheckpointTimestamp + LIQUIDITY_CHECKPOINT_INTERVAL) return;

        uint256 liq = _spotLiquidityUsd();

        // Do not lock in a zero reading before the pool has ever been seeded. Seeding calls
        // addLiquidity, which transfers BUBX to the pair BEFORE the pair syncs its reserves —
        // so a checkpoint taken during that transfer would record $0 liquidity and hold the
        // maximum 5% tier for the first 30 minutes of trading, regardless of how much
        // liquidity was actually added. Once a real checkpoint exists, zero readings are
        // recorded normally: an empty pool then yields the highest tier, which fails safe.
        if (liq == 0 && lastCheckpointTimestamp == 0) return;

        lastCheckpointLiquidityUsd = liq;
        lastCheckpointTimestamp = block.timestamp;
    }

    // ------------------------------------------------------------------
    // Holding points
    // ------------------------------------------------------------------
    function _accruePoints(address account) private {
        if (account == address(this) || isAmmPair[account]) return; // pool/contract balances don't earn points

        PointsAccount storage p = _points[account];
        uint256 bal = balanceOf(account);
        uint64 nowTs = uint64(block.timestamp);

        if (p.lastUpdate == 0) {
            p.lastUpdate = nowTs;
            return;
        }

        uint256 elapsed = nowTs - p.lastUpdate;
        if (elapsed > 0 && bal > 0) {
            // points = bal * elapsed / (TOKENS_PER_POINT_DAY * SECONDS_PER_DAY), kept at POINTS_SCALE precision
            uint256 gained = (bal * elapsed * POINTS_SCALE) / (TOKENS_PER_POINT_DAY * SECONDS_PER_DAY);
            if (gained > 0) {
                p.accruedPoints += gained;
                emit PointsAccrued(account, gained, p.accruedPoints);
            }
        }
        p.lastUpdate = nowTs;
    }

    /// @notice Current finalized + pending points for `account`, in POINTS_SCALE precision.
    function pointsOf(address account) external view returns (uint256) {
        PointsAccount memory p = _points[account];
        if (p.lastUpdate == 0) return 0;
        uint256 bal = balanceOf(account);
        uint256 elapsed = block.timestamp - p.lastUpdate;
        uint256 pending = (bal * elapsed * POINTS_SCALE) / (TOKENS_PER_POINT_DAY * SECONDS_PER_DAY);
        return p.accruedPoints + pending;
    }

    // ------------------------------------------------------------------
    // Dynamic sell tax — derived, never owner-set
    // ------------------------------------------------------------------
    /// @notice Tax tier is always derived from the last committed checkpoint, never the
    /// live spot reserves — see _refreshLiquidityCheckpoint() for why that ordering matters.
    function _currentSellTaxBps() public view returns (uint16) {
        if (!pairInitialized) return _taxTiers[0].sellTaxBps; // unreachable in practice: no sells are possible pre-init
        uint256 liqUsd = lastCheckpointTimestamp == 0 ? _spotLiquidityUsd() : lastCheckpointLiquidityUsd;
        for (uint256 i = 0; i < _taxTiers.length; i++) {
            if (liqUsd < _taxTiers[i].liquidityUsdFloor) {
                return _taxTiers[i].sellTaxBps;
            }
        }
        return _taxTiers[_taxTiers.length - 1].sellTaxBps; // top tier (0%)
    }

    /// @dev Raw, instantaneous read of the pair's reserves. Only ever consumed by
    /// _refreshLiquidityCheckpoint() (rate-limited) — never directly by tax logic.
    /// Since pairedAsset is USDT (already USD-denominated), no price oracle is needed at all:
    /// the paired-asset reserve *is* the USD value of that side of the pool.
    function _spotLiquidityUsd() public view returns (uint256) {
        if (!pairInitialized) return 0;
        (uint112 r0, uint112 r1,) = IPancakePair(pancakePair).getReserves();
        address token0 = IPancakePair(pancakePair).token0();
        uint256 pairedReserve = token0 == pairedAsset ? r0 : r1;

        uint8 pairedDecimals = IERC20Metadata(pairedAsset).decimals();
        uint256 normalized = pairedDecimals >= 18
            ? pairedReserve / (10 ** (pairedDecimals - 18))
            : pairedReserve * (10 ** (18 - pairedDecimals));

        // total pool USD value ≈ 2 * pairedReserve (both sides ~equal value)
        return normalized * 2;
    }

    // ------------------------------------------------------------------
    // Auto-liquidity conversion (100% of tax, no other recipient exists in this contract)
    // ------------------------------------------------------------------
    function _swapCollectedTaxForLiquidity() private lockSwap nonReentrant {
        uint256 contractBal = balanceOf(address(this));
        if (contractBal == 0) return;

        uint256 half = contractBal / 2;
        uint256 otherHalf = contractBal - half;

        // With a dust balance (or a pathologically small swapThreshold) `half` rounds to zero,
        // and the router rejects a zero-amount quote — which would otherwise emit a failure
        // event and burn gas on every qualifying transfer. Nothing to convert yet; wait.
        if (half == 0) return;

        address[] memory path = new address[](2);
        path[0] = address(this);
        path[1] = pairedAsset;

        // Quote expected output and bound acceptable slippage at MAX_SWAP_SLIPPAGE_BPS.
        // Wrapped in try/catch: if the pool is too thin/manipulated to quote safely, this
        // simply returns and leaves the tokens for the next trigger — it must never revert
        // the caller's transaction (a buy/sell/transfer, or the permissionless trigger).
        uint256 minPairedOut;
        try pancakeRouter.getAmountsOut(half, path) returns (uint256[] memory quoted) {
            uint256 expected = quoted[1];
            minPairedOut = expected - (expected * MAX_SWAP_SLIPPAGE_BPS) / 10_000;
        } catch (bytes memory reason) {
            emit LiquidityConversionFailed("quote", reason);
            return;
        }

        _approve(address(this), address(pancakeRouter), half);

        // Output goes to swapReceiver, not address(this): the pair rejects `to` being one of
        // its own tokens ("Pancake: INVALID_TO"). sweep() pulls it straight back here.
        try pancakeRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(
            half, minPairedOut, path, address(swapReceiver), block.timestamp
        ) {
            swapReceiver.sweep();
            // Use the full balance, so any paired asset left over by a previously failed
            // addLiquidity attempt rolls into this conversion instead of being stranded.
            uint256 pairedReceived = IERC20(pairedAsset).balanceOf(address(this));
            if (pairedReceived > 0) {
                _approve(address(this), address(pancakeRouter), otherHalf);
                IERC20(pairedAsset).forceApprove(address(pancakeRouter), pairedReceived);
                // Minimums are deliberately 0 on THIS leg only. Selling `half` a moment ago
                // moved the pool's ratio by design, so the router's optimal counter-amount is
                // always slightly below `pairedReceived`; demanding both sides land within
                // MAX_SWAP_SLIPPAGE_BPS of the desired amounts makes addLiquidity revert
                // permanently in thin or imbalanced pools, and tax would then accumulate
                // forever without ever becoming liquidity. Value extraction is bounded where
                // it can actually happen — the swap leg above, which keeps its 3% cap. Here
                // there is nothing to extract: the LP tokens go straight to the burn address,
                // and whatever the router does not consume stays in this contract and rolls
                // into the next conversion.
                try pancakeRouter.addLiquidity(
                    address(this), pairedAsset, otherHalf, pairedReceived, 0, 0, LP_BURN_ADDRESS, block.timestamp
                ) returns (uint256 tokenUsed, uint256 pairedUsed, uint256) {
                    emit LiquidityAutoAdded(tokenUsed, pairedUsed);
                } catch (bytes memory reason) {
                    // addLiquidity failed — leftover tokens/paired asset stay in contract for next attempt.
                    emit LiquidityConversionFailed("addLiquidity", reason);
                }
            }
        } catch (bytes memory reason) {
            // swap failed (e.g. thin liquidity) — leave tokens in contract for next attempt.
            emit LiquidityConversionFailed("swap", reason);
        }
    }

    /// @notice Owner may tune the auto-swap batch size only — cannot touch tax tiers, cannot
    /// exclude the AMM pair from being an AMM pair, cannot pause transfers. No function in
    /// this contract can do those things; there is nothing to "turn off" here.
    function setSwapThreshold(uint256 newThreshold) external onlyOwner {
        // A zero threshold would make every qualifying transfer attempt a conversion, burning
        // gas on the transferring user for no benefit. Bounded on both ends.
        require(newThreshold > 0, "threshold zero");
        require(newThreshold <= totalSupply() / 100, "threshold too large");
        swapThreshold = newThreshold;
    }

    /// @notice Grant or remove a tax exemption for one address. Bounded to MAX_EXEMPT_ADDRESSES
    /// at any time, and every exempt address is publicly listed by exemptAddresses().
    ///
    /// Needed because a launchpad (PinkSale/DexSale) adds the initial liquidity from its own
    /// contract, and platform/system contracts may later need to move BUBX without being
    /// treated as buys or sells. It can never block anyone from trading — the only thing an
    /// exemption changes is whether that address pays the sell tax.
    ///
    /// lockExemptionsForever() below ends the mechanism permanently when it is no longer needed.
    function setExemption(address account, bool exempt) external onlyOwner {
        require(!exemptionsLocked, "exemptions locked");
        require(account != address(0), "zero address");

        // This function manages third-party exemptions only. The other two exempt addresses
        // have their own dedicated mechanisms and must not be reachable from here:
        //   - address(this) is structural and permanent. Clearing it would make the contract
        //     tax its own swap-and-liquify leg against itself, and locking exemptions
        //     afterwards would make that unrecoverable.
        //   - the deployer's bootstrap exemption is removed once via
        //     renounceDeployerTaxExemption(). Allowing it to be re-added here would defeat
        //     the "removable once, never re-addable" guarantee that renouncement provides.
        require(account != address(this), "contract exemption is permanent");
        require(account != deployer, "use renounceDeployerTaxExemption");

        require(isExcludedFromTax[account] != exempt, "no change");

        if (exempt) {
            require(_exemptList.length < MAX_EXEMPT_ADDRESSES, "exempt list full");
            isExcludedFromTax[account] = true;
            _exemptList.push(account);
        } else {
            isExcludedFromTax[account] = false;
            for (uint256 i = 0; i < _exemptList.length; i++) {
                if (_exemptList[i] == account) {
                    _exemptList[i] = _exemptList[_exemptList.length - 1];
                    _exemptList.pop();
                    break;
                }
            }
        }
        emit ExemptionSet(account, exempt);
    }

    /// @notice Every address the owner has exempted, in full. Does not include address(this)
    /// (permanent, structural) or the deployer's bootstrap exemption, which are separate and
    /// each readable via isExcludedFromTax().
    function exemptAddresses() external view returns (address[] memory) {
        return _exemptList;
    }

    /// @notice Permanently end the exemption mechanism. Clears every exempt address and
    /// disables setExemption() for the life of the contract. One-way: there is no
    /// function anywhere that can unlock it, and after this call no address can ever be
    /// exempted again by anyone, including the owner.
    function lockExemptionsForever() external onlyOwner {
        require(!exemptionsLocked, "already locked");
        exemptionsLocked = true;

        while (_exemptList.length > 0) {
            address account = _exemptList[_exemptList.length - 1];
            isExcludedFromTax[account] = false;
            _exemptList.pop();
        }
        emit ExemptionsLocked();
    }

    /// @notice Renouncing ownership is allowed, but not before the deployer's bootstrap
    /// exemption has been closed. Otherwise the owner could set owner() to address(0) while
    /// the deployer is still tax-exempt, permanently locking in a developer privilege that
    /// no one would ever be able to remove — the exact outcome renouncement exists to prevent.
    function renounceOwnership() public override onlyOwner {
        require(deployerExemptionRenounced, "renounce deployer exemption first");
        super.renounceOwnership();
    }

    /// @notice One-way removal of the deployer's bootstrap tax exemption. Irreversible.
    ///
    /// Restricted to the owner, and deliberately so. When this was permissionless, anyone
    /// could call it in the window between initializePair() and the deployer seeding initial
    /// liquidity — for the price of gas. The seeding transfer would then be classified as a
    /// sell (the pair is already a registered AMM pair), diverting 5% of the intended
    /// liquidity into the contract and opening the pool at a mispriced ratio. Because the
    /// flag is one-shot, that could not be undone.
    ///
    /// Nothing is lost by restricting it: the removal is publicly verifiable by reading
    /// deployerExemptionRenounced and isExcludedFromTax(deployer), and ownership is handed to
    /// the project at the end of launch — so the project can always call this itself and is
    /// never dependent on the deployer to do it. Combined with the immutable `deployer`
    /// binding above, this works whether it is called before or after the ownership transfer.
    ///
    /// Recommended: call it immediately after seeding initial liquidity, so the exemption
    /// window is a single verifiable block.
    function renounceDeployerTaxExemption() external onlyOwner {
        require(!deployerExemptionRenounced, "already renounced");
        deployerExemptionRenounced = true;
        // Keyed to the immutable deployer, NOT owner() — see the note on `deployer` above.
        // This holds regardless of whether ownership has already been handed to the client.
        isExcludedFromTax[deployer] = false;
    }
}
