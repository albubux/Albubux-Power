/**
 * Runs the real launch sequence and real PancakeSwap trading against a deployed BUBXP token
 * on BSC Testnet, checking every result on-chain. Reads addresses from deployments/97.json.
 *
 * Trades are made from a freshly generated wallet, because the deployer is tax-exempt until
 * renounceDeployerTaxExemption() and would make every tax check pass trivially.
 *
 * Usage:  npx hardhat run scripts/testnet-exercise.js --network bscTestnet
 */
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

const DEAD = "0x000000000000000000000000000000000000dEaD";
const ROUTER_ABI = [
  "function addLiquidity(address,address,uint,uint,uint,uint,address,uint) returns (uint,uint,uint)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint,uint,address[],address,uint)",
  "function getAmountsOut(uint,address[]) view returns (uint[])",
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function mint(address,uint256)",
];

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

async function expectRevert(promise, reason) {
  try {
    await promise;
    return false;
  } catch (e) {
    const msg = `${e.shortMessage || ""} ${e.message || ""} ${e.reason || ""}`;
    return msg.includes(reason);
  }
}

// Public RPC endpoints load-balance across nodes, so a read issued right after a transaction
// can land on a node that hasn't seen that block yet and return stale state. Reads that verify
// a write are therefore pinned to the write's block; a node that doesn't have the block yet
// errors instead of answering, and we retry until one does.
async function atBlock(receipt, readFn) {
  const tag = { blockTag: receipt.blockNumber };
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await readFn(tag);
    } catch (e) {
      if (attempt === 9) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

const u = (n) => ethers.parseUnits(String(n), 18);
const f = (n) => Number(ethers.formatUnits(n, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 });

async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "97.json")));
  const [deployer] = await ethers.getSigners();
  const provider = ethers.provider;
  const deadline = async () => (await provider.getBlock("latest")).timestamp + 1200;

  const token = await ethers.getContractAt("BUBXToken", d.token, deployer);
  const usdt = new ethers.Contract(d.usdt, ERC20_ABI, deployer);
  const router = new ethers.Contract(d.router, ROUTER_ABI, deployer);
  const pair = new ethers.Contract(d.pair, ERC20_ABI, deployer);
  const tokenAddr = d.token;

  console.log(`\nToken ${tokenAddr}\nPair  ${d.pair}\nDeployer ${deployer.address}\n`);

  // ---------------------------------------------------------------- identity
  check("name is Albubux Power", (await token.name()) === "Albubux Power");
  check("symbol is BUBXP", (await token.symbol()) === "BUBXP");
  check("total supply is 1,000,000,000", (await token.totalSupply()) === u(1_000_000_000));
  check("pair wired", (await token.pairInitialized()) && (await token.isAmmPair(d.pair)));

  // ---------------------------------------------------------------- guards (simulated, no gas)
  check(
    "cannot strip the contract's own exemption",
    await expectRevert(token.setExemption.staticCall(tokenAddr, false), "contract exemption is permanent")
  );
  check(
    "cannot renounce ownership while deployer is exempt",
    await expectRevert(token.renounceOwnership.staticCall(), "renounce deployer exemption first")
  );

  // ---------------------------------------------------------------- seed liquidity
  const reservesBefore = await usdt.balanceOf(d.pair);
  if (reservesBefore === 0n) {
    console.log("\nSeeding liquidity: 10,000,000 BUBXP + 20,000 USDT (~$40,000 pool)...");
    await (await token.approve(d.router, u(10_000_000))).wait();
    await (await usdt.approve(d.router, u(20_000))).wait();
    await (
      await router.addLiquidity(tokenAddr, d.usdt, u(10_000_000), u(20_000), 0, 0, deployer.address, await deadline())
    ).wait();
  } else {
    console.log("\nPool already seeded — continuing with existing liquidity.");
  }
  check("seeding liquidity was not taxed", (await token.balanceOf(tokenAddr)) === 0n || reservesBefore > 0n);

  await (await token.refreshLiquidityCheckpoint()).wait();
  const liq = await token.lastCheckpointLiquidityUsd();
  const bps = await token._currentSellTaxBps();
  check("checkpoint committed real liquidity (not $0)", liq > 0n, `$${f(liq)}`);
  check("launch tier is 4% for a ~$40k pool, not the 5% maximum", bps === 400n, `${Number(bps) / 100}%`);

  // ---------------------------------------------------------------- fresh trader
  const trader = ethers.Wallet.createRandom().connect(provider);
  const bystander = ethers.Wallet.createRandom().address;
  await (await deployer.sendTransaction({ to: trader.address, value: ethers.parseEther("0.02") })).wait();
  await (await usdt.connect(trader).mint(trader.address, u(2_000))).wait();
  console.log(`\nTrader ${trader.address} funded with 0.02 tBNB and 2,000 USDT`);

  const tTok = token.connect(trader);
  const tRouter = router.connect(trader);
  const tUsdt = usdt.connect(trader);

  // ---------------------------------------------------------------- BUY
  const buyIn = u(1_000);
  const quote = (await router.getAmountsOut(buyIn, [d.usdt, tokenAddr]))[1];
  const contractBeforeBuy = await token.balanceOf(tokenAddr);
  await (await tUsdt.approve(d.router, buyIn)).wait();
  await (
    await tRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(buyIn, 0, [d.usdt, tokenAddr], trader.address, await deadline())
  ).wait();
  const bought = await token.balanceOf(trader.address);
  const diff = bought > quote ? bought - quote : quote - bought;
  check("BUY: trader received the full quote (0% tax)", diff * 1000n <= quote, `${f(bought)} BUBXP`);
  check("BUY: no tax retained by the contract", (await token.balanceOf(tokenAddr)) === contractBeforeBuy);

  // ---------------------------------------------------------------- wallet to wallet
  const w2w = u(1_000);
  await (await tTok.transfer(bystander, w2w)).wait();
  check("TRANSFER: recipient received exactly the amount (0% tax)", (await token.balanceOf(bystander)) === w2w);

  // ---------------------------------------------------------------- SELL
  const sellAmt = u(100_000);
  const tierNow = await token._currentSellTaxBps();
  const contractBeforeSell = await token.balanceOf(tokenAddr);
  const usdtBeforeSell = await usdt.balanceOf(trader.address);
  await (await tTok.approve(d.router, sellAmt)).wait();
  const sellTx = await tRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(
    sellAmt, 0, [tokenAddr, d.usdt], trader.address, await deadline()
  );
  const sellRcpt = await sellTx.wait();
  const taxTaken = (await token.balanceOf(tokenAddr)) - contractBeforeSell;
  const expectedTax = (sellAmt * tierNow) / 10000n;
  check("SELL: succeeded on real PancakeSwap", sellRcpt.status === 1);
  check(
    `SELL: exactly the ${Number(tierNow) / 100}% tier tax was taken`,
    taxTaken === expectedTax,
    `${f(taxTaken)} BUBXP`
  );
  check("SELL: trader received USDT", (await usdt.balanceOf(trader.address)) > usdtBeforeSell);

  // ---------------------------------------------------------------- consecutive sells
  let consecutiveOk = true;
  for (let i = 0; i < 3; i++) {
    const amt = u(20_000);
    await (await tTok.approve(d.router, amt)).wait();
    const r = await (
      await tRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(amt, 0, [tokenAddr, d.usdt], trader.address, await deadline())
    ).wait();
    consecutiveOk = consecutiveOk && r.status === 1;
  }
  check("three consecutive sells all succeeded", consecutiveOk);

  // ---------------------------------------------------------------- auto-liquidity
  await (await token.setSwapThreshold(u(1_000))).wait();
  const collected = await token.balanceOf(tokenAddr);
  const deadLpBefore = await pair.balanceOf(DEAD);
  const convRcpt = await (await token.triggerLiquidityConversion()).wait();
  const failures = convRcpt.logs
    .map((l) => { try { return token.interface.parseLog(l); } catch { return null; } })
    .filter((e) => e && e.name === "LiquidityConversionFailed");
  const added = convRcpt.logs
    .map((l) => { try { return token.interface.parseLog(l); } catch { return null; } })
    .filter((e) => e && e.name === "LiquidityAutoAdded");
  check("LIQUIDITY: conversion completed with no failures", failures.length === 0 && added.length === 1,
    failures.length ? `failed at ${failures[0].args.stage}` : `${f(collected)} BUBXP converted`);
  check("LIQUIDITY: LP tokens burned to 0x…dEaD", (await pair.balanceOf(DEAD)) > deadLpBefore);
  check("LIQUIDITY: nothing parked in the swap receiver", (await usdt.balanceOf(d.swapReceiver)) === 0n);

  // ---------------------------------------------------------------- exemptions
  const launchpad = ethers.Wallet.createRandom().address;
  const addRcpt = await (await token.setExemption(launchpad, true)).wait();
  check("EXEMPT: address added and publicly listed",
    await atBlock(addRcpt, async (t) => (await token.exemptAddresses(t)).includes(launchpad)));
  const remRcpt = await (await token.setExemption(launchpad, false)).wait();
  check("EXEMPT: address removed and delisted",
    await atBlock(remRcpt, async (t) =>
      !(await token.exemptAddresses(t)).includes(launchpad) && !(await token.isExcludedFromTax(launchpad, t))));

  // ---------------------------------------------------------------- points
  const pts = await token.pointsOf(trader.address);
  check("POINTS: trader is accruing holding points", pts > 0n, `${Number(ethers.formatUnits(pts, 18)).toFixed(6)} points so far`);

  // ---------------------------------------------------------------- full exit
  const rest = await token.balanceOf(trader.address);
  await (await tTok.approve(d.router, rest)).wait();
  const exit = await (
    await tRouter.swapExactTokensForTokensSupportingFeeOnTransferTokens(rest, 0, [tokenAddr, d.usdt], trader.address, await deadline())
  ).wait();
  check("EXIT: trader sold their entire balance", exit.status === 1 && (await token.balanceOf(trader.address)) === 0n);

  // ---------------------------------------------------------------- close bootstrap exemption
  if (!(await token.deployerExemptionRenounced())) {
    await (await token.renounceDeployerTaxExemption()).wait();
  }
  check("LAUNCH: deployer exemption renounced", !(await token.isExcludedFromTax(deployer.address)));
  check(
    "LAUNCH: deployer exemption cannot be re-granted",
    await expectRevert(token.setExemption.staticCall(deployer.address, true), "use renounceDeployerTaxExemption")
  );
  check("supply unchanged after everything", (await token.totalSupply()) === u(1_000_000_000));

  // ---------------------------------------------------------------- summary
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  fs.writeFileSync(
    path.join(__dirname, "..", "deployments", "97-results.json"),
    JSON.stringify({ ranAt: new Date().toISOString(), token: tokenAddr, trader: trader.address, results }, null, 2)
  );
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
