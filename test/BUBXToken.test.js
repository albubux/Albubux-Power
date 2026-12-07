const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, setBalance } = require("@nomicfoundation/hardhat-network-helpers");

const SUPPLY = ethers.parseUnits("1000000000", 18); // 1,000,000,000 BUBX
const DEAD = "0x000000000000000000000000000000000000dEaD";
const CHECKPOINT_INTERVAL = 30 * 60;
const DAY = 86400;

// Client-specified tiers: <25k -> 5%, 25-50k -> 4%, 50-100k -> 3%,
// 100-250k -> 2%, 250-500k -> 1%, >=500k -> 0%
const TIERS = [
  [ethers.parseUnits("25000", 18), 500],
  [ethers.parseUnits("50000", 18), 400],
  [ethers.parseUnits("100000", 18), 300],
  [ethers.parseUnits("250000", 18), 200],
  [ethers.parseUnits("500000", 18), 100],
  [ethers.MaxUint256, 0],
];

describe("BUBXToken", function () {
  let owner, alice, bob, carol;
  let usdt, factory, router, token, pair;

  async function deployFixture() {
    [owner, alice, bob, carol] = await ethers.getSigners();

    usdt = await (await ethers.getContractFactory("MockERC20")).deploy("Tether USD", "USDT", 18);
    factory = await (await ethers.getContractFactory("MockPancakeFactory")).deploy();
    router = await (await ethers.getContractFactory("MockPancakeRouter")).deploy(await factory.getAddress());

    token = await (await ethers.getContractFactory("BUBXToken")).deploy(
      await router.getAddress(),
      await usdt.getAddress(),
      TIERS,
      SUPPLY
    );

    await token.initializePair();
    pair = await ethers.getContractAt("MockPancakePair", await token.pancakePair());

    // Router needs USDT on hand to pay out swaps.
    await usdt.mint(await router.getAddress(), ethers.parseUnits("100000000", 18));
  }

  // Drives the mock pair's reserves so the contract reads `usdTotal` of pooled liquidity.
  // _spotLiquidityUsd() = pairedReserve * 2, so pairedReserve = usdTotal / 2.
  async function setLiquidityUsd(usdTotal) {
    const pairedReserve = usdTotal / 2n;
    const bubxReserve = ethers.parseUnits("1000000", 18);
    const token0 = await pair.token0();
    if (token0.toLowerCase() === (await usdt.getAddress()).toLowerCase()) {
      await pair.setReserves(pairedReserve, bubxReserve);
    } else {
      await pair.setReserves(bubxReserve, pairedReserve);
    }
  }

  // Commit a new liquidity checkpoint: reserves only take effect after the interval
  // elapses AND some transfer pokes the contract.
  async function commitCheckpoint() {
    await time.increase(CHECKPOINT_INTERVAL + 1);
    await token.transfer(carol.address, 1n); // owner is tax-exempt; harmless poke
  }

  beforeEach(deployFixture);

  describe("deployment and configuration", function () {
    it("mints the full supply to the deployer with correct metadata", async function () {
      expect(await token.name()).to.equal("Albubux Power");
      expect(await token.symbol()).to.equal("BUBXP");
      expect(await token.decimals()).to.equal(18);
      expect(await token.totalSupply()).to.equal(SUPPLY);
      expect(await token.balanceOf(owner.address)).to.equal(SUPPLY);
    });

    it("derives the points ratio from total supply (0.0001% of supply per point-day)", async function () {
      expect(await token.TOKENS_PER_POINT_DAY()).to.equal(SUPPLY / 1000000n);
      expect(await token.TOKENS_PER_POINT_DAY()).to.equal(ethers.parseUnits("1000", 18));
    });

    it("enforces the 5% hard cap on every tier at deploy time", async function () {
      const Token = await ethers.getContractFactory("BUBXToken");
      const bad = [[ethers.parseUnits("25000", 18), 501], [ethers.MaxUint256, 0]];
      await expect(
        Token.deploy(await router.getAddress(), await usdt.getAddress(), bad, SUPPLY)
      ).to.be.revertedWith("tier exceeds 5% cap");
    });

    it("rejects tiers whose floors are not strictly increasing", async function () {
      const Token = await ethers.getContractFactory("BUBXToken");
      const bad = [
        [ethers.parseUnits("50000", 18), 500],
        [ethers.parseUnits("25000", 18), 400],
        [ethers.MaxUint256, 0],
      ];
      await expect(
        Token.deploy(await router.getAddress(), await usdt.getAddress(), bad, SUPPLY)
      ).to.be.revertedWith("floors must strictly increase");
    });

    it("rejects tiers where tax would rise as liquidity rises", async function () {
      const Token = await ethers.getContractFactory("BUBXToken");
      const bad = [
        [ethers.parseUnits("25000", 18), 100],
        [ethers.parseUnits("50000", 18), 400],
        [ethers.MaxUint256, 0],
      ];
      await expect(
        Token.deploy(await router.getAddress(), await usdt.getAddress(), bad, SUPPLY)
      ).to.be.revertedWith("tax must not increase with liquidity");
    });

    it("requires the top tier to be 0%", async function () {
      const Token = await ethers.getContractFactory("BUBXToken");
      const bad = [[ethers.parseUnits("25000", 18), 500], [ethers.MaxUint256, 100]];
      await expect(
        Token.deploy(await router.getAddress(), await usdt.getAddress(), bad, SUPPLY)
      ).to.be.revertedWith("top tier must be 0%");
    });

    it("does not commit a zero-liquidity checkpoint before the pool is seeded", async function () {
      // Regression test: seeding liquidity transfers BUBX to the pair BEFORE the pair syncs
      // its reserves. Committing that reading would record $0 and pin the maximum 5% tier
      // for the first 30 minutes of trading, no matter how much liquidity was actually added.
      expect(await token.lastCheckpointTimestamp()).to.equal(0);
      await token.transfer(alice.address, ethers.parseUnits("1000", 18));
      expect(await token.lastCheckpointTimestamp()).to.equal(0);

      // Once the pool holds real reserves, the very next transfer commits the real value —
      // without having to wait out the interval.
      await setLiquidityUsd(ethers.parseUnits("60000", 18));
      await token.transfer(alice.address, 1n);
      expect(await token.lastCheckpointTimestamp()).to.be.gt(0);
      expect(await token.lastCheckpointLiquidityUsd()).to.be.gt(0);
      expect(await token._currentSellTaxBps()).to.equal(300);
    });

    it("lets anyone refresh the checkpoint, subject to the same interval", async function () {
      await setLiquidityUsd(ethers.parseUnits("60000", 18));
      await token.connect(carol).refreshLiquidityCheckpoint();
      expect(await token.lastCheckpointLiquidityUsd()).to.be.gt(0);

      // A second refresh inside the interval is a no-op, not a way to re-read the pool.
      const committed = await token.lastCheckpointLiquidityUsd();
      await setLiquidityUsd(ethers.parseUnits("1000000", 18));
      await token.connect(carol).refreshLiquidityCheckpoint();
      expect(await token.lastCheckpointLiquidityUsd()).to.equal(committed);
    });

    it("wires the pair exactly once, owner only", async function () {
      await expect(token.initializePair()).to.be.revertedWith("pair already initialized");
      expect(await token.pairInitialized()).to.equal(true);
      expect(await token.isAmmPair(await token.pancakePair())).to.equal(true);
    });
  });

  describe("tax rules", function () {
    beforeEach(async function () {
      await token.transfer(alice.address, ethers.parseUnits("1000000", 18));
      await token.transfer(bob.address, ethers.parseUnits("1000000", 18));
      // Seed the pair so buys can be simulated as pair -> user transfers.
      await token.transfer(await pair.getAddress(), ethers.parseUnits("5000000", 18));
    });

    it("charges 0% on wallet-to-wallet transfers", async function () {
      const amount = ethers.parseUnits("1000", 18);
      const before = await token.balanceOf(bob.address);
      await token.connect(alice).transfer(bob.address, amount);
      expect(await token.balanceOf(bob.address)).to.equal(before + amount);
    });

    it("charges 0% on buys (pair -> wallet)", async function () {
      await setLiquidityUsd(ethers.parseUnits("10000", 18)); // worst tier, would be 5% on a sell
      await commitCheckpoint();

      const amount = ethers.parseUnits("1000", 18);
      await setBalance(await pair.getAddress(), ethers.parseEther("1"));
      const pairSigner = await ethers.getImpersonatedSigner(await pair.getAddress());

      const before = await token.balanceOf(carol.address);
      await token.connect(pairSigner).transfer(carol.address, amount);
      expect(await token.balanceOf(carol.address)).to.equal(before + amount);
    });

    it("applies each liquidity tier to sells, in both directions", async function () {
      const cases = [
        [ethers.parseUnits("10000", 18), 500],
        [ethers.parseUnits("25000", 18), 400],
        [ethers.parseUnits("49999", 18), 400],
        [ethers.parseUnits("50000", 18), 300],
        [ethers.parseUnits("100000", 18), 200],
        [ethers.parseUnits("250000", 18), 100],
        [ethers.parseUnits("500000", 18), 0],
        [ethers.parseUnits("1000000", 18), 0],
        // ...and back down again: tax must rise as liquidity falls
        [ethers.parseUnits("300000", 18), 100],
        [ethers.parseUnits("60000", 18), 300],
        [ethers.parseUnits("1000", 18), 500],
      ];

      for (const [liquidity, expectedBps] of cases) {
        await setLiquidityUsd(liquidity);
        await commitCheckpoint();
        expect(await token._currentSellTaxBps()).to.equal(expectedBps);

        const amount = ethers.parseUnits("10000", 18);
        const pairBefore = await token.balanceOf(await pair.getAddress());
        const contractBefore = await token.balanceOf(await token.getAddress());

        await token.connect(alice).transfer(await pair.getAddress(), amount);

        const expectedTax = (amount * BigInt(expectedBps)) / 10000n;
        expect(await token.balanceOf(await token.getAddress())).to.equal(contractBefore + expectedTax);
        expect(await token.balanceOf(await pair.getAddress())).to.equal(pairBefore + amount - expectedTax);
      }
    });

    it("never charges more than the 5% ceiling even at zero liquidity", async function () {
      await setLiquidityUsd(0n);
      await commitCheckpoint();
      expect(await token._currentSellTaxBps()).to.be.lte(await token.MAX_SELL_TAX_BPS());
      expect(await token._currentSellTaxBps()).to.equal(500);
    });

    it("ignores reserve manipulation inside the same transaction (checkpoint lag)", async function () {
      await setLiquidityUsd(ethers.parseUnits("1000", 18)); // 5% tier
      await commitCheckpoint();

      // Attacker inflates reserves right before selling, hoping for the 0% tier.
      await setLiquidityUsd(ethers.parseUnits("10000000", 18));

      const amount = ethers.parseUnits("10000", 18);
      const contractBefore = await token.balanceOf(await token.getAddress());
      await token.connect(alice).transfer(await pair.getAddress(), amount);

      // Still taxed at the committed (pre-manipulation) 5% tier.
      expect(await token.balanceOf(await token.getAddress())).to.equal(
        contractBefore + (amount * 500n) / 10000n
      );
    });

    it("reports the exact rate it charged in the SellTaxApplied event", async function () {
      await setLiquidityUsd(ethers.parseUnits("60000", 18)); // 3% tier
      await commitCheckpoint();

      const amount = ethers.parseUnits("10000", 18);
      await expect(token.connect(alice).transfer(await pair.getAddress(), amount))
        .to.emit(token, "SellTaxApplied")
        .withArgs((amount * 300n) / 10000n, 300, await token.lastCheckpointLiquidityUsd());
    });

    it("exposes no function that can change tax tiers", async function () {
      const names = token.interface.fragments
        .filter((f) => f.type === "function")
        .map((f) => f.name.toLowerCase());
      for (const forbidden of ["settax", "setfee", "settiers", "updatetax", "setselltax"]) {
        expect(names).to.not.include(forbidden);
      }
    });

    it("exposes no blacklist, pause, mint or confiscation function", async function () {
      const names = token.interface.fragments
        .filter((f) => f.type === "function")
        .map((f) => f.name.toLowerCase());
      for (const forbidden of [
        "blacklist", "setblacklist", "ban", "pause", "unpause", "freeze",
        "mint", "seize", "confiscate", "withdrawtoken", "rescue", "settradingenabled",
      ]) {
        expect(names).to.not.include(forbidden);
      }
    });
  });

  describe("holding points", function () {
    it("accrues 1 point for 0.0001% of supply held one day", async function () {
      const oneUnit = SUPPLY / 1000000n; // 1,000 BUBX
      await token.transfer(alice.address, oneUnit);
      await time.increase(DAY);
      const points = await token.pointsOf(alice.address);
      // 1 point at POINTS_SCALE precision, allowing for 1-second block drift
      expect(points).to.be.closeTo(ethers.parseUnits("1", 18), ethers.parseUnits("0.001", 18));
    });

    it("accrues linearly in both balance and time", async function () {
      const unit = SUPPLY / 1000000n;
      await token.transfer(alice.address, unit);
      await token.transfer(bob.address, unit * 3n);
      await time.increase(DAY * 2);

      const a = await token.pointsOf(alice.address);
      const b = await token.pointsOf(bob.address);
      expect(b).to.be.closeTo(a * 3n, ethers.parseUnits("0.01", 18));
      expect(a).to.be.closeTo(ethers.parseUnits("2", 18), ethers.parseUnits("0.01", 18));
    });

    it("does not let a wallet-to-wallet transfer duplicate points", async function () {
      const amount = SUPPLY / 100000n;
      await token.transfer(alice.address, amount);
      await time.increase(DAY);

      const beforeTotal = (await token.pointsOf(alice.address)) + (await token.pointsOf(bob.address));
      await token.connect(alice).transfer(bob.address, amount);
      const afterTotal = (await token.pointsOf(alice.address)) + (await token.pointsOf(bob.address));

      // Moving the tokens neither creates nor destroys already-earned points.
      expect(afterTotal).to.be.closeTo(beforeTotal, ethers.parseUnits("0.01", 18));
    });

    it("gains nothing by splitting a balance across many wallets", async function () {
      const amount = SUPPLY / 100000n;
      await token.transfer(alice.address, amount);
      await token.transfer(bob.address, amount);
      await time.increase(DAY);

      // Bob splits into two wallets and keeps holding for another day.
      await token.connect(bob).transfer(carol.address, amount / 2n);
      await time.increase(DAY);

      const single = await token.pointsOf(alice.address);
      const split = (await token.pointsOf(bob.address)) + (await token.pointsOf(carol.address));
      expect(split).to.be.closeTo(single, ethers.parseUnits("0.05", 18));
    });

    it("stops accruing on the portion sold and keeps accruing on the remainder", async function () {
      const amount = SUPPLY / 100000n;
      await token.transfer(alice.address, amount);
      await time.increase(DAY);
      const afterOneDay = await token.pointsOf(alice.address);

      await token.connect(alice).transfer(await pair.getAddress(), amount / 2n); // partial sell
      await time.increase(DAY);
      const afterTwoDays = await token.pointsOf(alice.address);

      // Second day accrued at roughly half the rate of the first.
      const secondDay = afterTwoDays - afterOneDay;
      expect(secondDay).to.be.closeTo(afterOneDay / 2n, ethers.parseUnits("0.05", 18));
    });

    it("awards no points to the pair or the token contract itself", async function () {
      await token.transfer(await pair.getAddress(), SUPPLY / 1000n);
      await time.increase(DAY * 5);
      expect(await token.pointsOf(await pair.getAddress())).to.equal(0);
      expect(await token.pointsOf(await token.getAddress())).to.equal(0);
    });

    it("never blocks a transfer or a full-balance sell", async function () {
      const amount = SUPPLY / 100000n;
      await token.transfer(alice.address, amount);
      await time.increase(DAY * 30);
      await expect(token.connect(alice).transfer(await pair.getAddress(), amount)).to.not.be.reverted;
      expect(await token.balanceOf(alice.address)).to.equal(0);
    });
  });

  describe("auto-liquidity", function () {
    beforeEach(async function () {
      await token.transfer(alice.address, ethers.parseUnits("50000000", 18));
      await token.transfer(await pair.getAddress(), ethers.parseUnits("5000000", 18));
      await setLiquidityUsd(ethers.parseUnits("1000", 18)); // 5% tier, generates tax quickly
      await commitCheckpoint();
    });

    it("does not fire during the sell transaction itself", async function () {
      const before = await router.addLiquidityCalls();
      // Big enough sell that the collected tax clears the threshold.
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));
      expect(await router.addLiquidityCalls()).to.equal(before);
      expect(await token.balanceOf(await token.getAddress())).to.be.gt(await token.swapThreshold());
    });

    it("converts collected tax to burned LP on a later wallet-to-wallet transfer", async function () {
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));
      expect(await token.balanceOf(await token.getAddress())).to.be.gt(await token.swapThreshold());

      await token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18));

      expect(await router.addLiquidityCalls()).to.equal(1n);
      expect(await router.lastLiquidityRecipient()).to.equal(DEAD);
      expect(await token.balanceOf(await token.getAddress())).to.equal(0);
    });

    it("can be triggered permissionlessly by anyone", async function () {
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));
      await expect(token.connect(carol).triggerLiquidityConversion()).to.not.be.reverted;
      expect(await router.addLiquidityCalls()).to.equal(1n);
      expect(await router.lastLiquidityRecipient()).to.equal(DEAD);
    });

    it("reverts the permissionless trigger below threshold (and nothing else)", async function () {
      await expect(token.connect(carol).triggerLiquidityConversion()).to.be.revertedWith("below threshold");
    });

    it("never sends any tax proceeds to the owner or any wallet", async function () {
      const ownerUsdtBefore = await usdt.balanceOf(owner.address);
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));
      await token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18));

      expect(await usdt.balanceOf(owner.address)).to.equal(ownerUsdtBefore);
      expect(await usdt.balanceOf(await token.getAddress())).to.equal(0);
      expect(await router.lastLiquidityRecipient()).to.equal(DEAD);
    });

    for (const [label, failures] of [
      ["quote", [true, false, false]],
      ["swap", [false, true, false]],
      ["addLiquidity", [false, false, true]],
    ]) {
      it(`does not break a user's sell when the router's ${label} call fails`, async function () {
        await router.setFailures(...failures);
        // Push the contract over the threshold first.
        await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));

        // A subsequent transfer would attempt auto-liquify; it must not revert.
        await expect(token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18))).to.not.be.reverted;
        // And a further sell must still go through.
        await expect(
          token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("1000", 18))
        ).to.not.be.reverted;
      });
    }

    it("converts exactly once per transaction and never re-enters itself", async function () {
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));

      // The conversion itself moves tokens (contract -> pair twice). Neither of those inner
      // transfers may trigger a nested conversion.
      const tx = await token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18));
      const receipt = await tx.wait();
      const added = receipt.logs
        .map((log) => {
          try {
            return token.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .filter((e) => e && e.name === "LiquidityAutoAdded");

      expect(added).to.have.lengthOf(1);
      expect(await router.addLiquidityCalls()).to.equal(1n);
    });

    it("retries conversion on a later transfer after a failure", async function () {
      await router.setFailures(false, true, false);
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("10000000", 18));
      await token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18));
      expect(await router.addLiquidityCalls()).to.equal(0n);

      await router.setFailures(false, false, false);
      await token.connect(alice).transfer(bob.address, ethers.parseUnits("1", 18));
      expect(await router.addLiquidityCalls()).to.equal(1n);
    });
  });

  describe("ownership and admin surface", function () {
    it("limits setSwapThreshold to the owner and to 1% of supply", async function () {
      await expect(token.connect(alice).setSwapThreshold(1)).to.be.revertedWithCustomError(
        token,
        "OwnableUnauthorizedAccount"
      );
      await expect(token.setSwapThreshold(SUPPLY / 10n)).to.be.revertedWith("threshold too large");
      await token.setSwapThreshold(SUPPLY / 1000n);
      expect(await token.swapThreshold()).to.equal(SUPPLY / 1000n);
    });

    it("rejects a zero swap threshold", async function () {
      await expect(token.setSwapThreshold(0)).to.be.revertedWith("threshold zero");
    });

    it("permanently renounces the deployer tax exemption, once", async function () {
      expect(await token.isExcludedFromTax(owner.address)).to.equal(true);
      await token.renounceDeployerTaxExemption();
      expect(await token.isExcludedFromTax(owner.address)).to.equal(false);
      expect(await token.deployerExemptionRenounced()).to.equal(true);
      await expect(token.renounceDeployerTaxExemption()).to.be.revertedWith("already renounced");
    });

    it("cannot be front-run: only the owner may renounce the exemption", async function () {
      // Regression test: while this was permissionless, anyone could call it in the window
      // between initializePair() and the deployer seeding liquidity. The seeding transfer
      // would then count as a sell, diverting 5% of the intended liquidity and opening the
      // pool mispriced — and the one-shot flag meant it could not be undone.
      await expect(
        token.connect(carol).renounceDeployerTaxExemption()
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");

      expect(await token.isExcludedFromTax(owner.address)).to.equal(true);
      expect(await token.deployerExemptionRenounced()).to.equal(false);

      // The deployer can still seed liquidity tax-free, as the launch sequence intends.
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      const seed = ethers.parseUnits("100000", 18);
      const contractBefore = await token.balanceOf(await token.getAddress());
      await token.transfer(await pair.getAddress(), seed);
      expect(await token.balanceOf(await token.getAddress())).to.equal(contractBefore);
    });

    it("taxes the ex-deployer's sells like anyone else after renouncement", async function () {
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      await token.renounceDeployerTaxExemption();

      const amount = ethers.parseUnits("10000", 18);
      const contractBefore = await token.balanceOf(await token.getAddress());
      await token.transfer(await pair.getAddress(), amount);
      expect(await token.balanceOf(await token.getAddress())).to.equal(
        contractBefore + (amount * 500n) / 10000n
      );
    });

    it("removes the deployer's exemption even if ownership was transferred first", async function () {
      // Regression test: the renouncement used to clear isExcludedFromTax[owner()]. Because
      // ownership is handed to the client as the LAST launch step, calling renounce afterwards
      // would clear the client's (never-granted) exemption, permanently burn the one-shot
      // flag, and leave the deployer tax-exempt forever with no way to remove it.
      await token.transferOwnership(alice.address);
      expect(await token.owner()).to.equal(alice.address);

      await token.connect(alice).renounceDeployerTaxExemption();

      expect(await token.isExcludedFromTax(owner.address)).to.equal(false);

      // And the ex-deployer is now taxed like anybody else.
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      const amount = ethers.parseUnits("10000", 18);
      const contractBefore = await token.balanceOf(await token.getAddress());
      await token.transfer(await pair.getAddress(), amount);
      expect(await token.balanceOf(await token.getAddress())).to.equal(
        contractBefore + (amount * 500n) / 10000n
      );
    });

    it("leaves nobody tax-exempt after the full launch sequence, in either order", async function () {
      // Renounce first, then hand over ownership (the documented order).
      await token.renounceDeployerTaxExemption();
      await token.transferOwnership(alice.address);

      expect(await token.isExcludedFromTax(owner.address)).to.equal(false); // ex-deployer
      expect(await token.isExcludedFromTax(alice.address)).to.equal(false); // new owner
      expect(await token.deployerExemptionRenounced()).to.equal(true);

      // Neither party can restore it, and it cannot be replayed.
      await expect(
        token.connect(alice).renounceDeployerTaxExemption()
      ).to.be.revertedWith("already renounced");
      await expect(
        token.renounceDeployerTaxExemption()
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");

      // And both are taxed on a real sell, like anyone else.
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      const amount = ethers.parseUnits("10000", 18);
      await token.transfer(alice.address, amount);

      for (const seller of [owner, alice]) {
        const contractBefore = await token.balanceOf(await token.getAddress());
        await token.connect(seller).transfer(await pair.getAddress(), amount);
        expect(await token.balanceOf(await token.getAddress())).to.equal(
          contractBefore + (amount * 500n) / 10000n
        );
      }
    });

    it("lets a launchpad seed liquidity untaxed while exempted", async function () {
      // Without this, PinkSale/DexSale adding the initial liquidity from its own contract is
      // classified as a sell and taxed at the top tier, so the pool opens short.
      await setLiquidityUsd(ethers.parseUnits("1000", 18)); // 5% tier
      await commitCheckpoint();

      const launchpad = bob;
      const amount = ethers.parseUnits("1000000", 18);
      await token.transfer(launchpad.address, amount);

      // Not exempt yet -> taxed.
      let contractBefore = await token.balanceOf(await token.getAddress());
      await token.connect(launchpad).transfer(await pair.getAddress(), ethers.parseUnits("10000", 18));
      expect(await token.balanceOf(await token.getAddress())).to.be.gt(contractBefore);

      // Designated -> untaxed, full amount reaches the pool.
      await token.setExemption(launchpad.address, true);
      expect(await token.isExcludedFromTax(launchpad.address)).to.equal(true);

      contractBefore = await token.balanceOf(await token.getAddress());
      const seed = ethers.parseUnits("500000", 18);
      const pairBefore = await token.balanceOf(await pair.getAddress());
      await token.connect(launchpad).transfer(await pair.getAddress(), seed);

      expect(await token.balanceOf(await token.getAddress())).to.equal(contractBefore);
      expect(await token.balanceOf(await pair.getAddress())).to.equal(pairBefore + seed);
    });

    it("caps the exempt list and lets the owner add and remove freely", async function () {
      await token.setExemption(bob.address, true);
      await token.setExemption(carol.address, true);
      expect(Array.from(await token.exemptAddresses())).to.have.members([bob.address, carol.address]);

      await token.setExemption(bob.address, false);
      expect(await token.isExcludedFromTax(bob.address)).to.equal(false);
      expect(Array.from(await token.exemptAddresses())).to.have.members([carol.address]);

      // The cap is enforced in code and the owner cannot raise it.
      const wallets = await ethers.getSigners();
      for (let i = 4; i < 4 + 4; i++) await token.setExemption(wallets[i].address, true);
      expect((await token.exemptAddresses()).length).to.equal(5);
      await expect(token.setExemption(wallets[9].address, true)).to.be.revertedWith("exempt list full");
    });

    it("cannot touch the contract's own permanent exemption", async function () {
      // Regression test: clearing this would make the contract tax its own swap-and-liquify
      // leg against itself, and locking exemptions afterwards would make it unrecoverable.
      const self = await token.getAddress();
      await expect(token.setExemption(self, false)).to.be.revertedWith(
        "contract exemption is permanent"
      );
      expect(await token.isExcludedFromTax(self)).to.equal(true);
    });

    it("cannot re-grant the deployer exemption through the exempt list", async function () {
      await token.renounceDeployerTaxExemption();
      expect(await token.isExcludedFromTax(owner.address)).to.equal(false);

      await expect(token.setExemption(owner.address, true)).to.be.revertedWith(
        "use renounceDeployerTaxExemption"
      );
      expect(await token.isExcludedFromTax(owner.address)).to.equal(false);
    });

    it("restricts exemptions to the owner", async function () {
      await expect(
        token.connect(carol).setExemption(carol.address, true)
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
      await expect(
        token.connect(carol).lockExemptionsForever()
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
    });

    it("kills the exemption mechanism permanently once locked", async function () {
      await token.setExemption(bob.address, true);
      expect(await token.isExcludedFromTax(bob.address)).to.equal(true);

      await token.lockExemptionsForever();

      // The slot is cleared, not just frozen.
      expect(await token.isExcludedFromTax(bob.address)).to.equal(false);
      expect(Array.from(await token.exemptAddresses())).to.have.lengthOf(0);
      expect(await token.exemptionsLocked()).to.equal(true);

      // And it can never be reopened — not by the owner, not by a new owner.
      await expect(token.setExemption(bob.address, true)).to.be.revertedWith("exemptions locked");
      await expect(token.lockExemptionsForever()).to.be.revertedWith("already locked");
      await token.transferOwnership(alice.address);
      await expect(
        token.connect(alice).setExemption(alice.address, true)
      ).to.be.revertedWith("exemptions locked");

      // The ex-launchpad is taxed like anyone else now.
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      const amount = ethers.parseUnits("10000", 18);
      await token.transfer(bob.address, amount);
      const contractBefore = await token.balanceOf(await token.getAddress());
      await token.connect(bob).transfer(await pair.getAddress(), amount);
      expect(await token.balanceOf(await token.getAddress())).to.equal(
        contractBefore + (amount * 500n) / 10000n
      );
    });

    it("leaves only the contract itself exempt after the full lockdown", async function () {
      await token.setExemption(bob.address, true);
      await token.lockExemptionsForever();
      await token.renounceDeployerTaxExemption();

      for (const addr of [owner.address, alice.address, bob.address, carol.address, await pair.getAddress()]) {
        expect(await token.isExcludedFromTax(addr)).to.equal(false);
      }
      expect(await token.isExcludedFromTax(await token.getAddress())).to.equal(true);
    });

    it("exposes no unbounded exemption setter", async function () {
      const names = token.interface.fragments
        .filter((f) => f.type === "function")
        .map((f) => f.name.toLowerCase());
      for (const forbidden of [
        "setexcludedfromtax", "excludefromtax", "excludefromfee", "setfeeexempt",
        "settaxexempt", "setexcluded",
      ]) {
        expect(names).to.not.include(forbidden);
      }
    });

    it("will not let ownership be renounced while the deployer is still exempt", async function () {
      // Otherwise owner() becomes address(0) with the deployer still tax-exempt, and nobody
      // could ever remove it — the exact privilege renouncing ownership is meant to end.
      await expect(token.renounceOwnership()).to.be.revertedWith(
        "renounce deployer exemption first"
      );

      await token.renounceDeployerTaxExemption();
      await token.renounceOwnership();
      expect(await token.owner()).to.equal(ethers.ZeroAddress);
      expect(await token.isExcludedFromTax(owner.address)).to.equal(false);
    });

    it("transfers ownership in a single step", async function () {
      await token.transferOwnership(alice.address);
      expect(await token.owner()).to.equal(alice.address);

      // The old owner has no powers left at all.
      await expect(
        token.setSwapThreshold(SUPPLY / 1000n)
      ).to.be.revertedWithCustomError(token, "OwnableUnauthorizedAccount");
    });

    it("keeps total supply fixed forever", async function () {
      await token.transfer(alice.address, ethers.parseUnits("1000", 18));
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      await token.connect(alice).transfer(await pair.getAddress(), ethers.parseUnits("500", 18));
      expect(await token.totalSupply()).to.equal(SUPPLY);
    });
  });

  describe("edge cases", function () {
    it("handles zero-value transfers", async function () {
      await expect(token.transfer(alice.address, 0)).to.not.be.reverted;
    });

    it("handles a self-transfer without inflating points or balance", async function () {
      const amount = SUPPLY / 100000n;
      await token.transfer(alice.address, amount);
      await time.increase(DAY);
      const pointsBefore = await token.pointsOf(alice.address);
      await token.connect(alice).transfer(alice.address, amount);
      expect(await token.balanceOf(alice.address)).to.equal(amount);
      expect(await token.pointsOf(alice.address)).to.be.closeTo(
        pointsBefore,
        ethers.parseUnits("0.01", 18)
      );
    });

    it("lets a holder sell their entire balance", async function () {
      const amount = ethers.parseUnits("100000", 18);
      await token.transfer(alice.address, amount);
      await setLiquidityUsd(ethers.parseUnits("1000", 18));
      await commitCheckpoint();
      await expect(token.connect(alice).transfer(await pair.getAddress(), amount)).to.not.be.reverted;
      expect(await token.balanceOf(alice.address)).to.equal(0);
    });

    it("rejects a supply too small for the points ratio", async function () {
      const Token = await ethers.getContractFactory("BUBXToken");
      await expect(
        Token.deploy(await router.getAddress(), await usdt.getAddress(), TIERS, 999999n)
      ).to.be.revertedWith("supply too small for points ratio");
    });
  });
});
