/**
 * BUBX deployment script.
 *
 * Performs the full launch sequence in the correct order:
 *   1. Deploy BUBXToken (mints supply to the deployer).
 *   2. initializePair()  — creates/wires the real BUBX/USDT PancakeSwap pair.
 *   3. Writes deployment metadata + constructor args for BscScan verification.
 *
 * Steps that MUST follow, once liquidity is ready (see README):
 *   4. Seed initial liquidity via the router (deployer is still tax-exempt for this).
 *   5. renounceDeployerTaxExemption()  — permanently closes the bootstrap exemption.
 *      Must happen before renounceOwnership() — the contract enforces this.
 *   6. transferOwnership(clientWallet) — single-step, effective immediately.
 *
 * Usage:
 *   npx hardhat run scripts/deploy.js --network bscTestnet
 *   npx hardhat run scripts/deploy.js --network bsc
 */
const fs = require("fs");
const path = require("path");
const { ethers, network, run } = require("hardhat");

const SUPPLY = ethers.parseUnits("1000000000", 18); // 1,000,000,000 BUBX

// Client-specified dynamic sell-tax tiers (USD value of pooled liquidity, 18 decimals).
// Read as: "liquidity below this floor -> this tax". Constructor enforces that floors
// strictly increase, that tax never increases as liquidity rises, and the 5% ceiling.
const TIERS = [
  [ethers.parseUnits("25000", 18), 500], // < $25k        -> 5%
  [ethers.parseUnits("50000", 18), 400], // $25k - $50k   -> 4%
  [ethers.parseUnits("100000", 18), 300], // $50k - $100k  -> 3%
  [ethers.parseUnits("250000", 18), 200], // $100k - $250k -> 2%
  [ethers.parseUnits("500000", 18), 100], // $250k - $500k -> 1%
  [ethers.MaxUint256, 0], // >= $500k      -> 0%
];

const NETWORKS = {
  56: {
    name: "BNB Smart Chain mainnet",
    router: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
    usdt: "0x55d398326f99059fF775485246999027B3197955",
  },
  // Local BSC mainnet fork — lets the exact deployment sequence be rehearsed before
  // spending real gas. Run with: FORK_BSC=1 npx hardhat run scripts/deploy.js
  31337: {
    name: "local BSC mainnet fork",
    router: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
    usdt: "0x55d398326f99059fF775485246999027B3197955",
  },
  97: {
    name: "BNB Smart Chain testnet",
    router: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
    // Testnet USDT deployments are unreliable; set TESTNET_USDT to use a specific one,
    // otherwise the script deploys a mock stablecoin so the testnet run is self-contained.
    usdt: process.env.TESTNET_USDT || null,
  },
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const config = NETWORKS[chainId];

  if (!config) {
    throw new Error(`Unsupported chainId ${chainId}. Use --network bsc or --network bscTestnet.`);
  }

  console.log(`\nDeploying BUBX to ${config.name} (chainId ${chainId})`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Balance:   ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} BNB\n`);

  let usdtAddress = config.usdt;
  if (!usdtAddress) {
    console.log("No USDT address configured for this network — deploying a mock stablecoin...");
    const mock = await (await ethers.getContractFactory("MockERC20")).deploy("Test USDT", "USDT", 18);
    await mock.waitForDeployment();
    usdtAddress = await mock.getAddress();
    await (await mock.mint(deployer.address, ethers.parseUnits("10000000", 18))).wait();
    console.log(`Mock USDT: ${usdtAddress} (10,000,000 minted to deployer)\n`);
  }

  const constructorArgs = [config.router, usdtAddress, TIERS, SUPPLY];

  console.log("Deploying BUBXToken...");
  const token = await (await ethers.getContractFactory("BUBXToken")).deploy(...constructorArgs);
  await token.waitForDeployment();
  const tokenAddress = await token.getAddress();
  console.log(`BUBXToken: ${tokenAddress}`);

  console.log("Wiring the PancakeSwap pair (initializePair)...");
  await (await token.initializePair()).wait();
  const pairAddress = await token.pancakePair();
  console.log(`Pair:      ${pairAddress}`);
  console.log(`Receiver:  ${await token.swapReceiver()}`);

  const deployment = {
    network: config.name,
    chainId,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    token: tokenAddress,
    pair: pairAddress,
    swapReceiver: await token.swapReceiver(),
    router: config.router,
    usdt: usdtAddress,
    totalSupply: SUPPLY.toString(),
    tokensPerPointDay: (await token.TOKENS_PER_POINT_DAY()).toString(),
    swapThreshold: (await token.swapThreshold()).toString(),
    tiers: TIERS.map(([floor, bps]) => ({ liquidityUsdFloor: floor.toString(), sellTaxBps: bps })),
  };

  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, `${chainId}.json`),
    JSON.stringify(deployment, null, 2)
  );

  // Constructor args in the form `hardhat verify --constructor-args` expects.
  const argsFile = path.join(outDir, `${chainId}-args.js`);
  fs.writeFileSync(
    argsFile,
    `module.exports = ${JSON.stringify(
      [config.router, usdtAddress, TIERS.map(([f, b]) => [f.toString(), b]), SUPPLY.toString()],
      null,
      2
    )};\n`
  );

  console.log(`\nDeployment metadata written to deployments/${chainId}.json`);

  if (process.env.BSCSCAN_API_KEY) {
    console.log("\nWaiting for block confirmations before verification...");
    await token.deploymentTransaction().wait(5);
    try {
      await run("verify:verify", { address: tokenAddress, constructorArguments: constructorArgs });
      console.log("Verified on BscScan.");
    } catch (err) {
      console.log(`Verification failed (${err.message}). Verify manually with:`);
      console.log(`  npx hardhat verify --network ${network.name} --constructor-args deployments/${chainId}-args.js ${tokenAddress}`);
    }
  } else {
    console.log("\nBSCSCAN_API_KEY not set — skipping verification. Verify later with:");
    console.log(`  npx hardhat verify --network ${network.name} --constructor-args deployments/${chainId}-args.js ${tokenAddress}`);
  }

  console.log(`
Next steps (in this order):
  1. Seed initial liquidity through the PancakeSwap router while the deployer is still
     tax-exempt:  addLiquidity(BUBX, USDT, ...)
  2. token.refreshLiquidityCheckpoint()     <- commits the correct tier immediately, so the
     first sellers are not charged the maximum tier while waiting for the first refresh
  3. token.setExemption(launchpad, true) BEFORE a PinkSale/DexSale finalisation, then
     token.setExemption(launchpad, false) once it has finished. lockExemptionsForever()
     destroys the mechanism entirely - only if the project will NEVER need an exempt
     address again (not the case here: the game platform will need it).
  4. token.renounceDeployerTaxExemption()   <- owner-only; closes the bootstrap exemption
  5. token.transferOwnership(<client wallet>)   <- single-step, effective immediately
     VERIFY THE ADDRESS CAREFULLY — there is no second confirmation step.
`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
