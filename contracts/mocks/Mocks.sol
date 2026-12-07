// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Plain mintable ERC20 with configurable decimals — stands in for USDT in unit tests.
contract MockERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Minimal pair stand-in with settable reserves, so tests can drive tax tiers directly.
contract MockPancakePair {
    address public token0;
    address public token1;
    uint112 private _reserve0;
    uint112 private _reserve1;

    constructor(address tokenA, address tokenB) {
        (token0, token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
    }

    function setReserves(uint112 r0, uint112 r1) external {
        _reserve0 = r0;
        _reserve1 = r1;
    }

    function getReserves() external view returns (uint112, uint112, uint32) {
        return (_reserve0, _reserve1, uint32(block.timestamp));
    }
}

contract MockPancakeFactory {
    mapping(address => mapping(address => address)) private _pairs;

    function getPair(address tokenA, address tokenB) external view returns (address) {
        return _pairs[tokenA][tokenB];
    }

    function createPair(address tokenA, address tokenB) external returns (address) {
        require(_pairs[tokenA][tokenB] == address(0), "pair exists");
        address pair = address(new MockPancakePair(tokenA, tokenB));
        _pairs[tokenA][tokenB] = pair;
        _pairs[tokenB][tokenA] = pair;
        return pair;
    }
}

/// @dev Router stand-in. Swaps at a fixed configurable rate out of its own paired-asset
/// balance, and can be told to fail at each stage so tests can prove that a failing
/// auto-liquify never reverts the user's own transfer.
contract MockPancakeRouter {
    address public immutable factoryAddress;
    uint256 public rateNumerator = 1;
    uint256 public rateDenominator = 1;

    bool public failQuote;
    bool public failSwap;
    bool public failAddLiquidity;

    uint256 public addLiquidityCalls;
    uint256 public lastLiquidityTokenAmount;
    uint256 public lastLiquidityPairedAmount;
    address public lastLiquidityRecipient;

    constructor(address factory_) {
        factoryAddress = factory_;
    }

    function factory() external view returns (address) {
        return factoryAddress;
    }

    function setRate(uint256 numerator, uint256 denominator) external {
        rateNumerator = numerator;
        rateDenominator = denominator;
    }

    function setFailures(bool quote_, bool swap_, bool addLiquidity_) external {
        failQuote = quote_;
        failSwap = swap_;
        failAddLiquidity = addLiquidity_;
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory) {
        require(!failQuote, "MockRouter: quote failed");
        uint256[] memory amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        amounts[path.length - 1] = (amountIn * rateNumerator) / rateDenominator;
        return amounts;
    }

    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256
    ) external {
        require(!failSwap, "MockRouter: swap failed");
        IERC20(path[0]).transferFrom(msg.sender, address(this), amountIn);
        uint256 out = (amountIn * rateNumerator) / rateDenominator;
        require(out >= amountOutMin, "MockRouter: INSUFFICIENT_OUTPUT_AMOUNT");
        IERC20(path[path.length - 1]).transfer(to, out);
    }

    function addLiquidity(
        address tokenA,
        address tokenB,
        uint256 amountADesired,
        uint256 amountBDesired,
        uint256,
        uint256,
        address to,
        uint256
    ) external returns (uint256, uint256, uint256) {
        require(!failAddLiquidity, "MockRouter: addLiquidity failed");
        IERC20(tokenA).transferFrom(msg.sender, address(this), amountADesired);
        IERC20(tokenB).transferFrom(msg.sender, address(this), amountBDesired);
        addLiquidityCalls += 1;
        lastLiquidityTokenAmount = amountADesired;
        lastLiquidityPairedAmount = amountBDesired;
        lastLiquidityRecipient = to;
        return (amountADesired, amountBDesired, amountADesired);
    }
}

/// @dev Reentrancy probe: tries to re-enter the token during a transfer it receives.
contract ReentrancyAttacker {
    IERC20 public immutable token;
    bool public attacked;

    constructor(address token_) {
        token = IERC20(token_);
    }

    function attack(address victim, uint256 amount) external {
        attacked = true;
        token.transfer(victim, amount);
    }
}
