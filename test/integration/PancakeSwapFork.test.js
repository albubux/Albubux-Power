/**
 * Integration tests against a BNB Smart Chain mainnet fork, using the real PancakeSwap V2
 * router/factory and the real BSC USDT contract. These exercise actual BUY and SELL flows
 * through the router — not just ERC20 unit behaviour.
 *
 * Run with:  FORK_BSC=1 npx hardhat test test/integration/PancakeSwapFork.test.js
 */
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time, setStorageAt } = require("@nomicfoundation/hardhat-network-helpers");

const PANCAKE_ROUTER = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
const PANCAKE_FACTORY = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
const USDT = "0x55d398326f99059fF775485246999027B3197955"; // BSC-USDT, 18 decimals
const DEAD = "0x000000000000000000000000000000000000dEaD";

const SUPPLY = ethers.parseUnits("1000000000", 18);
const CHECKPOINT_INTERVAL = 30 * 60;

const TIERS = [
  [ethers.parseUnits("25000", 18), 500],
  [ethers.parseUnits("50000", 18), 400],
  [ethers.parseUnits("100000", 18), 300],
  [ethers.parseUnits("250000", 18), 200],
  [ethers.parseUnits("500000", 18), 100],
  [ethers.MaxUint256, 0],
];

const ROUTER_ABI = [
  "function addLiquidity(address tokenA, address tokenB, uint amountADesired, uint amountBDesired, uint amountAMin, uint amountBMin, address to, uint deadline) external returns (uint,uint,uint)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint amountIn, uint amountOutMin, address[] calldata path, address to, uint deadline) external",
  "function getAmountsOut(uint amountIn, address[] calldata path) external view returns (uint[] memory)",
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
];

const forking = network.config.forking && network.config.forking.enabled !== false && network.config.forking.url;

(forking ? describe : describe.skip)("BUBXToken — PancakeSwap mainnet fork", function () {
  let owner, buyer, seller;
  let token, usdt, router, pair;

  // Write a USDT balance directly into the forked state, so tests don't depend on a
  // particular whale still holding funds at the forked block.
  async function fundUsdt(account, amount) {
    for (let slot = 0; slot < 12; slot++) {
      const index = ethers.solidityPackedKeccak256(["uint256", "uint256"], [account, slot]);
      const previous = await network.provider.send("eth_getStorageAt", [USDT, index, "latest"]);
      await setStorageAt(USDT, index, ethers.toBeHex(amount, 32));
      if ((await usdt.balanceOf(account)) === amount) return;
      await setStorageAt(USDT, index, previous);
    }
    throw new Error("could not locate USDT balance storage slot");
  }

  async function buy(signer, usdtAmount) {
    await usdt.connect(signer).approve(PANCAKE_ROUTER, usdtAmount);
    await router
      .connect(signer)
      .swapExactTokensForTokensSupportingFeeOnTransferTokens(
        usdtAmount,
        0,
        [USDT, await token.getAddress()],
        signer.address,
        (await time.latest()) + 600
      );
  }

  async function sell(signer, tokenAmount) {
    await token.connect(signer).approve(PANCAKE_ROUTER, tokenAmount);
    return router
      .connect(signer)
      .swapExactTokensForTokensSupportingFeeOnTransferTokens(
        tokenAmount,
        0,
        [await token.getAddress(), USDT],
        signer.address,
        (await time.latest()) + 600
      );
  }

  async function commitCheckpoint() {
    await time.increase(CHECKPOINT_INTERVAL + 1);
    await token.transfer(owner.address, 1n); // poke; owner-to-owner, no balance effect
  }

  before(async function () {
    [owner, buyer, seller] = await ethers.getSigners();
    usdt = new ethers.Contract(USDT, ERC20_ABI, owner);
    router = new ethers.Contract(PANCAKE_ROUTER, ROUTER_ABI, owner);

    token = await (await ethers.getContractFactory("BUBXToken")).deploy(
      PANCAKE_ROUTER,
      USDT,
      TIERS,
      SUPPLY
    );

    // --- deployment sequence, exactly as the deploy script performs it ---
    await token.initializePair();
    pair = new ethers.Contract(await token.pancakePair(), ERC20_ABI, owner);

    // Seed initial liquidity: 10,000,000 BUBX + 20,000 USDT => ~$40,000 pool (4% tier)
    await fundUsdt(owner.address, ethers.parseUnits("2000000", 18));
    await token.approve(PANCAKE_ROUTER, ethers.parseUnits("10000000", 18));
    await usdt.approve(PANCAKE_ROUTER, ethers.parseUnits("20000", 18));
    await router.addLiquidity(
      await token.getAddress(),
      USDT,
      ethers.parseUnits("10000000", 18),
      ethers.parseUnits("20000", 18),
      0,
      0,
      owner.address,
      (await time.latest()) + 600
    );

    await token.renounceDeployerTaxExemption();

    // Tune the auto-liquify batch size down so conversion is exercised at realistic test
    // trade sizes (the owner may tune this amount; it has no effect on tax logic).
    await token.setSwapThreshold(ethers.parseUnits("1000", 18));

    await fundUsdt(buyer.address, ethers.parseUnits("100000", 18));
    await fundUsdt(seller.address, ethers.parseUnits("100000", 18));
  });

  it("creates the real BUBX/USDT pair through the PancakeSwap factory", async function () {
    const factory = new ethers.Contract(
      PANCAKE_FACTORY,
      ["function getPair(address,address) view returns (address)"],
      owner
    );
    expect(await token.pancakePair()).to.equal(
      await factory.getPair(await token.getAddress(), USDT)
    );
    expect(await token.isAmmPair(await token.pancakePair())).to.equal(true);
  });

  it("reads pooled liquidity in USD from the real reserves", async function () {
    const liq = await token._spotLiquidityUsd();
    expect(liq).to.be.closeTo(ethers.parseUnits("40000", 18), ethers.parseUnits("500", 18));
  });

  it("applies the real tier during the launch window, not the maximum", async function () {
    // Regression test: seeding liquidity transfers BUBX to the pair before the pair syncs
    // its reserves, so a checkpoint taken during seeding would record $0 and charge the
    // maximum 5% on every sell for the first 30 minutes of trading.
    expect(await token._currentSellTaxBps()).to.equal(400n); // ~$40k pool, not the 5% floor tier

    // The launch sequence commits a correct checkpoint immediately, without waiting 30 minutes.
    await token.refreshLiquidityCheckpoint();
    expect(await token.lastCheckpointLiquidityUsd()).to.be.gt(0n);
    expect(await token._currentSellTaxBps()).to.equal(400n);

    // A real sell in that window is charged the real tier.
    const amount = ethers.parseUnits("5000", 18);
    await token.transfer(seller.address, amount);
    const contractBefore = await token.balanceOf(await token.getAddress());
    await expect(sell(seller, amount)).to.not.be.reverted;
    expect(await token.balanceOf(await token.getAddress())).to.equal(
      contractBefore + (amount * 400n) / 10000n
    );
  });

  it("charges 0% on a real PancakeSwap BUY", async function () {
    const contractBefore = await token.balanceOf(await token.getAddress());
    const quoted = await router.getAmountsOut(ethers.parseUnits("1000", 18), [USDT, await token.getAddress()]);

    await buy(buyer, ethers.parseUnits("1000", 18));

    // Buyer receives the full quoted output — no tax skimmed off the buy.
    expect(await token.balanceOf(buyer.address)).to.be.closeTo(quoted[1], quoted[1] / 1000n);
    expect(await token.balanceOf(await token.getAddress())).to.equal(contractBefore);
  });

  it("charges 0% on a real wallet-to-wallet transfer", async function () {
    const amount = ethers.parseUnits("1000", 18);
    const before = await token.balanceOf(seller.address);
    await token.connect(buyer).transfer(seller.address, amount);
    expect(await token.balanceOf(seller.address)).to.equal(before + amount);
  });

  it("charges the correct tier tax on a real PancakeSwap SELL and the sell succeeds", async function () {
    await commitCheckpoint();
    const bps = await token._currentSellTaxBps();
    expect(bps).to.equal(400n); // ~$40k pool => 4% tier

    const amount = ethers.parseUnits("50000", 18);
    await token.transfer(seller.address, amount);

    const contractBefore = await token.balanceOf(await token.getAddress());
    const usdtBefore = await usdt.balanceOf(seller.address);

    await expect(sell(seller, amount)).to.not.be.reverted;

    // Exactly the tier tax was retained by the contract, and the seller got USDT out.
    expect(await token.balanceOf(await token.getAddress())).to.equal(
      contractBefore + (amount * bps) / 10000n
    );
    expect(await usdt.balanceOf(seller.address)).to.be.gt(usdtBefore);
  });

  it("does not fail a sell when collected tax is over the auto-liquify threshold", async function () {
    // This is the regression test for the auto-liquify-during-sell bug: the contract is
    // holding more than swapThreshold in tax, and consecutive real sells must still work.
    expect(await token.balanceOf(await token.getAddress())).to.be.gt(await token.swapThreshold());

    const amount = ethers.parseUnits("25000", 18);
    await token.transfer(seller.address, amount * 3n);

    await expect(sell(seller, amount)).to.not.be.reverted;
    await expect(sell(seller, amount)).to.not.be.reverted;
    await expect(sell(seller, amount)).to.not.be.reverted;
  });

  it("converts collected tax into permanently burned LP", async function () {
    const deadLpBefore = await pair.balanceOf(DEAD);
    const collectedBefore = await token.balanceOf(await token.getAddress());
    const ownerUsdtBaseline = await usdt.balanceOf(owner.address);
    expect(collectedBefore).to.be.gt(await token.swapThreshold());

    const tx = await token.triggerLiquidityConversion();
    const receipt = await tx.wait();
    const failures = receipt.logs
      .map((log) => {
        try {
          return token.interface.parseLog(log);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === "LiquidityConversionFailed");
    for (const f of failures) {
      let decoded = f.args.reason;
      try {
        decoded = ethers.AbiCoder.defaultAbiCoder().decode(
          ["string"],
          "0x" + f.args.reason.slice(10)
        )[0];
      } catch {}
      console.log(`      conversion failed at stage "${f.args.stage}": ${decoded}`);
    }
    expect(failures, "conversion should not fail at any stage").to.have.lengthOf(0);

    expect(await pair.balanceOf(DEAD)).to.be.gt(deadLpBefore);

    // Effectively everything collected was converted. addLiquidity consumes the pool's
    // optimal ratio, so a small remainder is expected by design — it stays in the contract
    // and rolls into the next conversion rather than being stranded or extractable.
    const leftover = await token.balanceOf(await token.getAddress());
    expect(leftover).to.be.lt(collectedBefore / 100n);

    // Nothing went to the owner, and no paired asset is parked anywhere it could be taken.
    expect(await usdt.balanceOf(owner.address)).to.equal(ownerUsdtBaseline);
    expect(await usdt.balanceOf(await token.swapReceiver())).to.equal(0);
  });

  it("lowers the sell tax when liquidity grows past a tier boundary", async function () {
    // Push the pool above $500k so the 0% tier applies.
    await fundUsdt(owner.address, ethers.parseUnits("1000000", 18));
    await token.approve(PANCAKE_ROUTER, ethers.parseUnits("200000000", 18));
    await usdt.approve(PANCAKE_ROUTER, ethers.parseUnits("400000", 18));
    await router.addLiquidity(
      await token.getAddress(),
      USDT,
      ethers.parseUnits("200000000", 18),
      ethers.parseUnits("400000", 18),
      0,
      0,
      owner.address,
      (await time.latest()) + 600
    );

    await commitCheckpoint();
    expect(await token._spotLiquidityUsd()).to.be.gt(ethers.parseUnits("500000", 18));
    expect(await token._currentSellTaxBps()).to.equal(0n);

    const amount = ethers.parseUnits("10000", 18);
    await token.transfer(seller.address, amount);
    const contractBefore = await token.balanceOf(await token.getAddress());
    await expect(sell(seller, amount)).to.not.be.reverted;
    expect(await token.balanceOf(await token.getAddress())).to.equal(contractBefore); // 0% tax
  });

  it("raises the sell tax again when liquidity falls back below a tier boundary", async function () {
    // Simulate liquidity leaving the pool by selling a large amount of BUBX into it,
    // draining the USDT side below the $500k / $250k boundaries.
    const drain = ethers.parseUnits("150000000", 18);
    await token.transfer(seller.address, drain);
    await sell(seller, drain);

    await commitCheckpoint();
    const liq = await token._spotLiquidityUsd();
    const bps = await token._currentSellTaxBps();

    expect(liq).to.be.lt(ethers.parseUnits("500000", 18));
    expect(bps).to.be.gt(0n);
    expect(bps).to.be.lte(await token.MAX_SELL_TAX_BPS());
  });

  it("charges the exact tier tax on a partial sell and leaves the rest untouched", async function () {
    await commitCheckpoint();
    const bps = await token._currentSellTaxBps();

    const held = ethers.parseUnits("60000", 18);
    await token.transfer(seller.address, held);
    const balanceBefore = await token.balanceOf(seller.address);

    const portion = held / 3n; // sell a third, keep the rest
    const contractBefore = await token.balanceOf(await token.getAddress());
    await expect(sell(seller, portion)).to.not.be.reverted;

    expect(await token.balanceOf(await token.getAddress())).to.equal(
      contractBefore + (portion * bps) / 10000n
    );
    expect(await token.balanceOf(seller.address)).to.equal(balanceBefore - portion);
  });

  it("still converts liquidity after the pool has been heavily drained", async function () {
    // The pool is thin and imbalanced at this point (the previous test dumped 150M BUBX into
    // it). This is the condition under which the original slippage bound made addLiquidity
    // revert on every attempt, deadlocking conversion permanently.
    const amount = ethers.parseUnits("500000", 18);
    await token.transfer(seller.address, amount);
    await sell(seller, amount);

    expect(await token.balanceOf(await token.getAddress())).to.be.gt(await token.swapThreshold());

    const deadLpBefore = await pair.balanceOf(DEAD);
    const tx = await token.triggerLiquidityConversion();
    const receipt = await tx.wait();
    const failures = receipt.logs
      .map((log) => {
        try {
          return token.interface.parseLog(log);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === "LiquidityConversionFailed");

    expect(failures, "conversion should not deadlock in a thin pool").to.have.lengthOf(0);
    expect(await pair.balanceOf(DEAD)).to.be.gt(deadLpBefore);
  });

  it("still lets a holder sell their entire balance at any time", async function () {
    const balance = await token.balanceOf(seller.address);
    if (balance > 0n) {
      await expect(sell(seller, balance)).to.not.be.reverted;
      expect(await token.balanceOf(seller.address)).to.equal(0);
    }
  });
});
