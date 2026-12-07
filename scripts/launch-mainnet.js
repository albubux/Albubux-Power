/**
 * Mainnet launch for Albubux Power (BUBXP): deploy → wire pair → verify on BscScan →
 * hand everything to the client (full supply, deployer exemption closed, ownership).
 *
 * Every step is checked on-chain before the next runs, and the script is resumable: state is
 * saved after each transaction, and each step is skipped if the chain shows it already done.
 *
 * Dry run on a mainnet fork:
 *   FORK_BSC=1 FORK_BLOCK_NUMBER=<recent> npx hardhat run scripts/launch-mainnet.js
 * Live (requires explicit confirmation):
 *   LAUNCH_CONFIRM="ALBUBUX POWER" npx hardhat run scripts/launch-mainnet.js --network bsc
 */
const fs = require("fs");
const path = require("path");
const { ethers, network, run } = require("hardhat");

const CLIENT = ethers.getAddress("0x8f1FD9a05bE1291Adb62E4EA1D068c03C057fd16");
const ROUTER = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
const FACTORY = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const SUPPLY = ethers.parseUnits("1000000000", 18);
const TIERS = [
  [ethers.parseUnits("25000", 18), 500],
  [ethers.parseUnits("50000", 18), 400],
  [ethers.parseUnits("100000", 18), 300],
  [ethers.parseUnits("250000", 18), 200],
  [ethers.parseUnits("500000", 18), 100],
  [ethers.MaxUint256, 0],
];
const ARGS = [ROUTER, USDT, TIERS, SUPPLY];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

async function main() {
  const provider = ethers.provider;
  const chainId = Number((await provider.getNetwork()).chainId);
  const live = chainId === 56;
  if (!live && chainId !== 31337) throw new Error(`Refusing to run on chainId ${chainId}`);
  if (live && process.env.LAUNCH_CONFIRM !== "ALBUBUX POWER") {
    throw new Error('Live mainnet launch requires LAUNCH_CONFIRM="ALBUBUX POWER"');
  }
  // A fresh fork can't execute calls at the forked block itself; one local block avoids that.
  if (!live) await network.provider.send("evm_mine", []);
  const scan = live ? "https://bscscan.com" : "(fork)";
  const stateFile = path.join(__dirname, "..", "deployments", `${chainId}-launch.json`);
  const S = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile)) : { chainId, txs: {} };
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(S, null, 2));

  const [deployer] = await ethers.getSigners();
  S.deployer = deployer.address;
  S.client = CLIENT;
  log(`${live ? "MAINNET" : "FORK DRY RUN"} — deployer ${deployer.address}, client ${CLIENT}`);

  // Reads that verify a write are pinned to that write's block.
  const at = async (block, fn) => {
    for (let i = 0; ; i++) {
      try { return await fn({ blockTag: block }); } catch (e) { if (i >= 14) throw e; await sleep(2500); }
    }
  };
  const must = (cond, msg) => { if (!cond) throw new Error(`CHECK FAILED: ${msg}`); log(`ok  ${msg}`); };

  // ---------------------------------------------------------------- pre-flight
  const router = new ethers.Contract(ROUTER, ["function factory() view returns (address)"], provider);
  const usdt = new ethers.Contract(USDT, ["function symbol() view returns (string)", "function decimals() view returns (uint8)"], provider);
  must((await router.factory()) === FACTORY, "router's factory is PancakeSwap V2");
  must((await usdt.symbol()) === "USDT" && (await usdt.decimals()) === 18n, "USDT contract is USDT with 18 decimals");

  // ---------------------------------------------------------------- 1. deploy
  let token;
  if (S.token) {
    token = await ethers.getContractAt("BUBXToken", S.token, deployer);
    log(`resuming with existing token ${S.token}`);
  } else {
    log("deploying BUBXToken...");
    const Token = await ethers.getContractFactory("BUBXToken", deployer);
    token = await Token.deploy(...ARGS);
    const dtx = token.deploymentTransaction();
    S.txs.deploy = dtx.hash;
    S.token = await token.getAddress();
    save();
    const r = await dtx.wait();
    S.deployBlock = r.blockNumber;
    save();
    log(`deployed ${S.token} in block ${r.blockNumber}`);
  }
  const b0 = S.deployBlock || "latest";
  must((await at(b0, (t) => token.name(t))) === "Albubux Power", "name is Albubux Power");
  must((await at(b0, (t) => token.symbol(t))) === "BUBXP", "symbol is BUBXP");
  must((await at(b0, (t) => token.decimals(t))) === 18n, "decimals is 18");
  must((await at(b0, (t) => token.totalSupply(t))) === SUPPLY, "total supply is 1,000,000,000");
  must((await at(b0, (t) => token.MAX_SELL_TAX_BPS(t))) === 500n, "5% ceiling in place");
  must((await at(b0, (t) => token.pancakeRouter(t))) === ROUTER, "router is PancakeSwap V2 (immutable)");
  must((await at(b0, (t) => token.pairedAsset(t))) === USDT, "paired asset is USDT (immutable)");
  S.swapReceiver = await at(b0, (t) => token.swapReceiver(t));
  save();

  // ---------------------------------------------------------------- 2. pair
  if (!(await token.pairInitialized())) {
    log("initializePair()...");
    const tx = await token.initializePair();
    S.txs.initializePair = tx.hash; save();
    const r = await tx.wait();
    S.pairBlock = r.blockNumber; save();
  }
  const pb = S.pairBlock || "latest";
  const factory = new ethers.Contract(FACTORY, ["function getPair(address,address) view returns (address)"], provider);
  S.pair = await at(pb, (t) => token.pancakePair(t));
  save();
  must(S.pair === (await at(pb, (t) => factory.getPair(S.token, USDT, t))), "pair is the official PancakeSwap BUBXP/USDT pair");
  must(await at(pb, (t) => token.isAmmPair(S.pair, t)), "pair registered for buy/sell detection");

  // ---------------------------------------------------------------- 3. verify
  if (live && !S.verified) {
    log("waiting for confirmations before BscScan verification...");
    while ((await provider.getBlockNumber()) < S.deployBlock + 5) await sleep(3000);
    for (let i = 1; i <= 8 && !S.verified; i++) {
      try {
        await run("verify:verify", { address: S.token, contract: "contracts/BUBXToken.sol:BUBXToken", constructorArguments: ARGS });
        S.verified = true;
      } catch (e) {
        const m = String(e.message || e);
        if (/already verified/i.test(m)) { S.verified = true; break; }
        log(`verification attempt ${i} failed: ${m.split("\n")[0]}`);
        await sleep(20000);
      }
    }
    save();
    if (!S.verified) throw new Error("BscScan verification did not succeed — stopping before handover. Re-run to retry.");
    try {
      await run("verify:verify", { address: S.swapReceiver, contract: "contracts/BUBXToken.sol:BUBXSwapReceiver", constructorArguments: [USDT] });
      S.receiverVerified = true;
    } catch (e) {
      S.receiverVerified = /already verified/i.test(String(e.message));
      if (!S.receiverVerified) log(`receiver verification skipped: ${String(e.message).split("\n")[0]}`);
    }
    save();
  }

  // ---------------------------------------------------------------- 4. full supply → client
  const depBal = await token.balanceOf(deployer.address);
  if (depBal > 0n) {
    log(`transferring ${ethers.formatUnits(depBal, 18)} BUBXP to client...`);
    const tx = await token.transfer(CLIENT, depBal);
    S.txs.supplyTransfer = tx.hash; save();
    const r = await tx.wait();
    S.supplyBlock = r.blockNumber; save();
  }
  const sb = S.supplyBlock || "latest";
  must((await at(sb, (t) => token.balanceOf(CLIENT, t))) === SUPPLY, "client holds the full 1,000,000,000 BUBXP");
  must((await at(sb, (t) => token.balanceOf(deployer.address, t))) === 0n, "deployer holds zero BUBXP");

  // ---------------------------------------------------------------- 5. close deployer exemption
  if (!(await token.deployerExemptionRenounced())) {
    log("renounceDeployerTaxExemption()...");
    const tx = await token.renounceDeployerTaxExemption();
    S.txs.renounceExemption = tx.hash; save();
    const r = await tx.wait();
    S.renounceBlock = r.blockNumber; save();
  }
  const rb = S.renounceBlock || "latest";
  must(await at(rb, (t) => token.deployerExemptionRenounced(t)), "deployer exemption permanently renounced");
  must(!(await at(rb, (t) => token.isExcludedFromTax(deployer.address, t))), "deployer is no longer tax-exempt");

  // ---------------------------------------------------------------- 6. ownership → client
  const owner = await token.owner();
  if (owner === deployer.address) {
    log(`transferOwnership(${CLIENT})...`);
    const tx = await token.transferOwnership(CLIENT);
    S.txs.transferOwnership = tx.hash; save();
    const r = await tx.wait();
    S.ownerBlock = r.blockNumber; save();
  }
  const ob = S.ownerBlock || "latest";
  must((await at(ob, (t) => token.owner(t))) === CLIENT, "client is the owner");
  must((await at(ob, (t) => token.exemptAddresses(t))).length === 0, "no exempt addresses");
  must(await at(ob, (t) => token.isExcludedFromTax(S.token, t)), "contract's own exemption intact");

  S.completedAt = new Date().toISOString();
  save();

  log("");
  log("LAUNCH COMPLETE");
  log(`token:    ${live ? `${scan}/address/${S.token}#code` : S.token}`);
  log(`pair:     ${live ? `${scan}/address/${S.pair}` : S.pair}`);
  for (const [k, h] of Object.entries(S.txs)) log(`${k.padEnd(18)} ${live ? `${scan}/tx/${h}` : h}`);
}

main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
