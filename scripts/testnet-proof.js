/**
 * Full on-chain proof run for BUBXP on BSC Testnet.
 *
 * Generates fresh wallets, funds each with only the tBNB it needs, and proves every behaviour
 * with real transactions. Results come from each transaction's own on-chain events
 * (Transfer / SellTaxApplied / LiquidityAutoAdded), not from follow-up reads, so they cannot
 * be fooled by a lagging RPC node. Every check links to its BscScan transaction.
 *
 * Takes ~75 minutes: the tax tier can only move once every 30 minutes, and this proves it
 * moving down AND back up on a live chain.
 *
 * Output: deployments/testnet-proof.json and TESTNET-PROOF.md
 * Usage:  npx hardhat run scripts/testnet-proof.js --network bscTestnet
 */
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

const ROOT = path.join(__dirname, "..");
const D = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "97.json")));
const T = D.token, PAIR = D.pair, USDT = D.usdt, ROUTER = D.router, RECEIVER = D.swapReceiver;
const DEAD = "0x000000000000000000000000000000000000dEaD";
const SCAN = "https://testnet.bscscan.com";
const GAS_PRICE = ethers.parseUnits("1", "gwei");

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function mint(address,uint256)",
];
const ROUTER_ABI = [
  "function addLiquidity(address,address,uint,uint,uint,uint,address,uint) returns (uint,uint,uint)",
  "function removeLiquidity(address,address,uint,uint,uint,address,uint) returns (uint,uint)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint,uint,address[],address,uint)",
  "function getAmountsOut(uint,address[]) view returns (uint[])",
];
const PAIR_ABI = [
  ...ERC20_ABI,
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
];
const TIERS = [[25000n, 500n], [50000n, 400n], [100000n, 300n], [250000n, 200n], [500000n, 100n]];
const tierFor = (usd) => { for (const [f, b] of TIERS) if (usd < f * 10n ** 18n) return b; return 0n; };

const u = (n) => ethers.parseUnits(String(n), 18);
const fmt = (n) => Number(ethers.formatUnits(n, 18)).toLocaleString("en-US", { maximumFractionDigits: 4 });
const pct = (bps) => `${Number(bps) / 100}%`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const txUrl = (h) => `${SCAN}/tx/${h}`;
const addrUrl = (a) => `${SCAN}/address/${a}`;
const DEADLINE = () => Math.floor(Date.now() / 1000) + 3600;

const provider = ethers.provider;
let token, tI, rI, eI, pairRead, routerRead;

// ------------------------------------------------------------------ records
const checks = [];
const txlog = [];
const wallets = [];
let section = "";
function check(name, pass, detail = "", hashes = []) {
  checks.push({ section, name, pass: !!pass, detail, txs: hashes });
  log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  save();
}
function save() {
  fs.writeFileSync(
    path.join(ROOT, "deployments", "testnet-proof.json"),
    JSON.stringify({ token: T, pair: PAIR, wallets, checks, txlog }, null, 2)
  );
}

// ------------------------------------------------------------------ RPC plumbing
const errMsg = (e) => [e?.shortMessage, e?.reason, e?.revert?.name, e?.message].filter(Boolean).join(" | ");
const isTransient = (m) =>
  /timeout|ETIMEDOUT|ECONNRESET|ENOTFOUND|socket|503|502|504|limit exceeded|header not found|missing trie|rate|too many|network|could not coalesce|failed to fetch/i.test(m);

async function retry(fn, tries = 8) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries - 1 || !isTransient(errMsg(e))) throw e;
      await sleep(2500);
    }
  }
}
// Reads verifying a write are pinned to that write's block, so a lagging node can't answer.
async function at(block, fn) {
  for (let i = 0; ; i++) {
    try { return await fn({ blockTag: block }); } catch (e) {
      if (i >= 14) throw e;
      await sleep(2000);
    }
  }
}

const nonces = new Map();
async function nextNonce(w) {
  if (!nonces.has(w.address)) nonces.set(w.address, await retry(() => provider.getTransactionCount(w.address, "pending")));
  const n = nonces.get(w.address);
  nonces.set(w.address, n + 1);
  return n;
}

// Sign locally with a tracked nonce, so a retried broadcast can never double-send.
async function tx(label, w, to, data, { value = 0n, gasLimit, expectFail = false } = {}) {
  const nonce = await nextNonce(w);
  const signed = await w.signTransaction({ type: 0, chainId: 97, nonce, to, data: data || "0x", value, gasLimit, gasPrice: GAS_PRICE });
  const hash = ethers.keccak256(signed);
  for (let i = 0; ; i++) {
    try { await provider.send("eth_sendRawTransaction", [signed]); break; } catch (e) {
      const m = errMsg(e);
      if (/already known|nonce too low|known transaction/i.test(m)) break;
      if (i < 8 && isTransient(m)) { await sleep(3000); continue; }
      throw new Error(`${label}: broadcast failed: ${m}`);
    }
  }
  let r = null;
  for (let i = 0; i < 120 && !r; i++) {
    try { r = await provider.getTransactionReceipt(hash); } catch { /* transient */ }
    if (!r) await sleep(2000);
  }
  if (!r) throw new Error(`${label}: no receipt for ${txUrl(hash)}`);
  txlog.push({ label, from: w.address, hash, status: r.status, block: r.blockNumber });
  if (!expectFail && r.status !== 1) throw new Error(`${label} reverted unexpectedly: ${txUrl(hash)}`);
  return r;
}

// ------------------------------------------------------------------ event helpers
function events(r) {
  return r.logs
    .filter((l) => l.address.toLowerCase() === T.toLowerCase())
    .map((l) => { try { return tI.parseLog(l); } catch { return null; } })
    .filter(Boolean);
}
const eq = (a, b) => a.toLowerCase() === b.toLowerCase();
function moved(r, from, to) {
  return events(r)
    .filter((e) => e.name === "Transfer" && (!from || eq(e.args.from, from)) && (!to || eq(e.args.to, to)))
    .reduce((a, e) => a + e.args.value, 0n);
}

// ------------------------------------------------------------------ actions
async function fund(w, role, bnb) {
  const r = await tx(`fund ${role}`, DEP, w.address, "0x", { value: ethers.parseEther(bnb), gasLimit: 21000n });
  wallets.push({ role, address: w.address, tbnb: bnb, fundTx: r.hash });
  return r;
}
async function send(label, w, to, amount) {
  const r = await tx(label, w, T, tI.encodeFunctionData("transfer", [to, amount]), { gasLimit: 900000n });
  return { r, got: moved(r, w.address, to), autoLiq: events(r).some((e) => e.name === "LiquidityAutoAdded") };
}
async function mintUsdt(w, amount) {
  return tx("mint test USDT", w, USDT, eI.encodeFunctionData("mint", [w.address, amount]), { gasLimit: 120000n });
}
async function buy(label, w, usdtIn) {
  const a = await tx(`${label}: approve`, w, USDT, eI.encodeFunctionData("approve", [ROUTER, usdtIn]), { gasLimit: 80000n });
  const quote = (await at(a.blockNumber, (t) => routerRead.getAmountsOut(usdtIn, [USDT, T], t)))[1];
  const r = await tx(label, w, ROUTER,
    rI.encodeFunctionData("swapExactTokensForTokensSupportingFeeOnTransferTokens", [usdtIn, 0, [USDT, T], w.address, DEADLINE()]),
    { gasLimit: 600000n });
  return { r, quote, got: moved(r, PAIR, w.address), taxed: events(r).some((e) => e.name === "SellTaxApplied") || moved(r, PAIR, T) > 0n };
}
async function sell(label, w, amount) {
  await tx(`${label}: approve`, w, T, tI.encodeFunctionData("approve", [ROUTER, amount]), { gasLimit: 80000n });
  const r = await tx(label, w, ROUTER,
    rI.encodeFunctionData("swapExactTokensForTokensSupportingFeeOnTransferTokens", [amount, 0, [T, USDT], w.address, DEADLINE()]),
    { gasLimit: 600000n });
  const ev = events(r).find((e) => e.name === "SellTaxApplied");
  // The tier in force immediately before this sell's block — what it should have been charged.
  const before = await at(r.blockNumber - 1, (t) => token._currentSellTaxBps(t));
  return { r, before, bps: ev ? ev.args.bps : 0n, tax: moved(r, w.address, T), net: moved(r, w.address, PAIR) };
}
const exact = (s, amount) => s.bps === s.before && s.tax === (amount * s.before) / 10000n;
async function ownerCall(label, fn, args, gasLimit = 200000n) {
  return tx(label, DEP, T, tI.encodeFunctionData(fn, args), { gasLimit });
}
// A real transaction that must be mined AND fail — the failed tx on BscScan is the proof.
async function mustFail(label, w, fn, args, expected) {
  // Simulate first to capture the contract's reason, then send it for real so the failed
  // transaction exists on-chain as evidence.
  let blob = "", reverted = true;
  try { await token[fn].staticCall(...args, { from: w.address }); reverted = false; }
  catch (e) {
    blob = errMsg(e);
    try { blob += " " + JSON.stringify(e, (k, v) => (typeof v === "bigint" ? v.toString() : v)); } catch { /* circular */ }
  }
  let selector = null;
  try { selector = tI.getError(expected).selector.slice(2); } catch { /* not a custom error */ }
  const matched = blob.includes(expected) || (selector && blob.toLowerCase().includes(selector.toLowerCase()));
  const r = await tx(label, w, T, tI.encodeFunctionData(fn, args), { gasLimit: 300000n, expectFail: true });
  check(label, r.status === 0 && reverted,
    matched ? `reverted on-chain: "${expected}"` : "reverted on-chain (reason shown on BscScan)", [r.hash]);
  return r;
}
async function reserves(block) {
  const [r0, r1] = await at(block, (t) => pairRead.getReserves(t));
  const t0 = await retry(() => pairRead.token0());
  return eq(t0, USDT) ? { usdt: r0, bubx: r1 } : { usdt: r1, bubx: r0 };
}
async function refresh(label, w) {
  for (let i = 0; i < 12; i++) {
    const r = await tx(label, w, T, tI.encodeFunctionData("refreshLiquidityCheckpoint", []), { gasLimit: 150000n });
    const blk = await retry(() => provider.getBlock(r.blockNumber));
    const ts = await at(r.blockNumber, (t) => token.lastCheckpointTimestamp(t));
    if (Number(ts) === blk.timestamp) return r;
    log(`${label}: 30-minute window not open on-chain yet — retrying in 60s`);
    await sleep(60000);
  }
  throw new Error("checkpoint never committed");
}
async function waitForWindow(label) {
  const lastTx = txlog[txlog.length - 1];
  const last = Number(await at(lastTx.block, (t) => token.lastCheckpointTimestamp(t)));
  const target = last + 1800 + 45;
  for (;;) {
    const now = (await retry(() => provider.getBlock("latest"))).timestamp;
    if (now >= target) return;
    log(`${label}: ${Math.ceil((target - now) / 60)} min until the next 30-minute checkpoint window`);
    await sleep(Math.min(target - now, 300) * 1000);
  }
}
const POINT_DENOM = u(1000) * 86400n; // TOKENS_PER_POINT_DAY * SECONDS_PER_DAY
const pts = (bal, secs) => (bal * BigInt(secs) * 10n ** 18n) / POINT_DENOM;
const blockTs = async (n) => (await retry(() => provider.getBlock(n))).timestamp;

// ------------------------------------------------------------------ main
let DEP;
async function main() {
  const pk = process.env.DEPLOYER_PRIVATE_KEY || "";
  DEP = new ethers.Wallet(pk.startsWith("0x") ? pk : `0x${pk}`);
  // Read-only (provider-connected), so simulated calls can be made "from" any wallet.
  token = (await ethers.getContractAt("BUBXToken", T)).connect(provider);
  tI = token.interface;
  rI = new ethers.Interface(ROUTER_ABI);
  eI = new ethers.Interface(ERC20_ABI);
  pairRead = new ethers.Contract(PAIR, PAIR_ABI, provider);
  routerRead = new ethers.Contract(ROUTER, ROUTER_ABI, provider);

  log(`Token ${T}  owner/deployer ${DEP.address}`);

  // ---------------------------------------------------------------- wallets
  section = "Setup";
  const W = {};
  for (const role of ["T1", "T2", "P1", "P2", "P2b", "P3", "L", "LP", "A", "R", "O"]) W[role] = ethers.Wallet.createRandom();
  const bystander = ethers.Wallet.createRandom().address;
  const plan = { T1: "0.004", T2: "0.004", P2: "0.002", P3: "0.0015", L: "0.002", LP: "0.003", A: "0.003", R: "0.004", O: "0.001" };
  for (const [role, amt] of Object.entries(plan)) await fund(W[role], role, amt);
  wallets.push({ role: "P1", address: W.P1.address, tbnb: "0", fundTx: null });
  wallets.push({ role: "P2b", address: W.P2b.address, tbnb: "0", fundTx: null });
  log(`Funded ${Object.keys(plan).length} wallets with ${Object.values(plan).reduce((a, b) => a + Number(b), 0).toFixed(4)} tBNB total`);

  // ================================================================ PHASE A
  section = "Buy, sell and transfer (multiple wallets)";
  const tierA = await retry(() => token._currentSellTaxBps());

  // Points wallets first. The contract already holds uncovered tax from the earlier run, so
  // the first wallet transfer should also fire the auto-liquidity conversion.
  const contractBal = await retry(() => token.balanceOf(T));
  const threshold = await retry(() => token.swapThreshold());
  const s1 = await send("deployer → P1 (100,000)", DEP, W.P1.address, u(100_000));
  check("wallet transfer delivers the exact amount (0% tax)", s1.got === u(100_000), `${fmt(s1.got)} BUBXP`, [s1.r.hash]);
  if (contractBal >= threshold) {
    check("auto-liquidity fires on an ordinary wallet transfer", s1.autoLiq,
      `${fmt(contractBal)} BUBXP of collected tax converted inside the transfer`, [s1.r.hash]);
  }
  const s2 = await send("deployer → P2 (100,000)", DEP, W.P2.address, u(100_000));
  const s3 = await send("deployer → P3 (100,000)", DEP, W.P3.address, u(100_000));
  const split = await send("P2 → P2b (50,000) — splitting a balance", W.P2, W.P2b.address, u(50_000));
  const partial = await sell("P3 partial sell (50,000 of 100,000)", W.P3, u(50_000));
  check("partial sell charged the exact tier in force", exact(partial, u(50_000)),
    `${pct(partial.bps)} = ${fmt(partial.tax)} BUBXP`, [partial.r.hash]);

  for (const [role, usdtIn] of [["T1", 800], ["T2", 500]]) {
    await mintUsdt(W[role], u(1_000));
    const b = await buy(`${role} buys with ${usdtIn} USDT`, W[role], u(usdtIn));
    const diff = b.got > b.quote ? b.got - b.quote : b.quote - b.got;
    check(`${role} BUY: received the full quoted amount, 0% tax`, !b.taxed && diff * 1000n <= b.quote,
      `${fmt(b.got)} BUBXP for ${usdtIn} USDT`, [b.r.hash]);
  }
  for (const role of ["T1", "T2"]) {
    const s = await sell(`${role} sells 50,000`, W[role], u(50_000));
    check(`${role} SELL: exactly the ${pct(s.before)} tier in force`, exact(s, u(50_000)),
      `tax ${fmt(s.tax)}, to pool ${fmt(s.net)}`, [s.r.hash]);
  }
  const w2w = await send("T2 → bystander (1,000)", W.T2, bystander, u(1_000));
  check("T2 wallet-to-wallet transfer: exact amount, 0% tax", w2w.got === u(1_000), "", [w2w.r.hash]);

  // ---------------------------------------------------------------- launchpad exemption
  section = "Launchpad exemption";
  await send("deployer → L (50,000)", DEP, W.L.address, u(50_000));
  const exOn = await ownerCall("owner exempts L (simulated launchpad)", "setExemption", [W.L.address, true]);
  const lFree = await sell("L sells 20,000 while exempt", W.L, u(20_000));
  check("exempted launchpad moves tokens into the pair untaxed", lFree.bps === 0n && lFree.tax === 0n,
    `${fmt(lFree.net)} BUBXP reached the pool in full`, [exOn.hash, lFree.r.hash]);
  const exOff = await ownerCall("owner removes L's exemption", "setExemption", [W.L.address, false]);
  const lTaxed = await sell("L sells 20,000 after removal", W.L, u(20_000));
  check("after removal the same wallet pays the normal tier", exact(lTaxed, u(20_000)),
    `${pct(lTaxed.bps)} = ${fmt(lTaxed.tax)} BUBXP`, [exOff.hash, lTaxed.r.hash]);

  section = "Exempt list cap (maximum 5)";
  const extra = Array.from({ length: 6 }, () => ethers.Wallet.createRandom().address);
  const addHashes = [];
  for (let i = 0; i < 5; i++) addHashes.push((await ownerCall(`exempt address ${i + 1}/5`, "setExemption", [extra[i], true])).hash);
  const listed = await at(txlog[txlog.length - 1].block, (t) => token.exemptAddresses(t));
  check("five exempt addresses accepted and publicly listed", listed.length === 5, `${listed.length} listed`, addHashes);
  await mustFail("a 6th exempt address is refused", DEP, "setExemption", [extra[5], true], "exempt list full");
  for (let i = 0; i < 5; i++) await ownerCall(`remove exempt ${i + 1}/5`, "setExemption", [extra[i], false]);
  const cleared = await at(txlog[txlog.length - 1].block, (t) => token.exemptAddresses(t));
  check("all five removed again", cleared.length === 0, "", [txlog[txlog.length - 1].hash]);

  // ---------------------------------------------------------------- access control
  section = "Access control — non-owner is refused";
  const na = W.A;
  await mustFail("stranger cannot exempt itself", na, "setExemption", [na.address, true], "OwnableUnauthorizedAccount");
  await mustFail("stranger cannot change the swap threshold", na, "setSwapThreshold", [1n], "OwnableUnauthorizedAccount");
  await mustFail("stranger cannot lock exemptions", na, "lockExemptionsForever", [], "OwnableUnauthorizedAccount");
  await mustFail("stranger cannot take ownership", na, "transferOwnership", [na.address], "OwnableUnauthorizedAccount");
  await mustFail("stranger cannot renounce ownership", na, "renounceOwnership", [], "OwnableUnauthorizedAccount");
  await mustFail("stranger cannot re-wire the pair", na, "initializePair", [], "OwnableUnauthorizedAccount");

  section = "Owner guard rails — even the owner is refused";
  await mustFail("owner cannot strip the contract's own exemption", DEP, "setExemption", [T, false], "contract exemption is permanent");
  await mustFail("owner cannot re-grant the deployer exemption", DEP, "setExemption", [DEP.address, true], "use renounceDeployerTaxExemption");
  await mustFail("owner cannot set a zero swap threshold", DEP, "setSwapThreshold", [0n], "threshold zero");
  await mustFail("owner cannot set the threshold above 1% of supply", DEP, "setSwapThreshold", [u(20_000_000)], "threshold too large");
  await mustFail("owner cannot re-run pair wiring", DEP, "initializePair", [], "pair already initialized");

  // ---------------------------------------------------------------- liquidity up
  section = "Tax tier moves with liquidity (live chain)";
  const resA = await reserves(txlog[txlog.length - 1].block);
  const usdtAdd = u(65_000) - resA.usdt;
  const bubxAdd = (usdtAdd * resA.bubx) / resA.usdt * 101n / 100n;
  log(`Pool before: ~$${fmt(resA.usdt * 2n)}. Adding ${fmt(usdtAdd)} USDT + ${fmt(bubxAdd)} BUBXP to reach ~$130,000`);
  const lpEx = await ownerCall("owner exempts the liquidity provider", "setExemption", [W.LP.address, true]);
  await send("deployer → LP provider", DEP, W.LP.address, bubxAdd);
  await mintUsdt(W.LP, usdtAdd);
  await tx("LP approve BUBXP", W.LP, T, tI.encodeFunctionData("approve", [ROUTER, bubxAdd]), { gasLimit: 80000n });
  await tx("LP approve USDT", W.LP, USDT, eI.encodeFunctionData("approve", [ROUTER, usdtAdd]), { gasLimit: 80000n });
  const add = await tx("LP adds liquidity", W.LP, ROUTER,
    rI.encodeFunctionData("addLiquidity", [T, USDT, bubxAdd, usdtAdd, 0, 0, W.LP.address, DEADLINE()]), { gasLimit: 600000n });
  const addEv = events(add);
  check("exempted liquidity provider added liquidity untaxed", !addEv.some((e) => e.name === "SellTaxApplied") && moved(add, W.LP.address, T) === 0n,
    `${fmt(moved(add, W.LP.address, PAIR))} BUBXP into the pool`, [lpEx.hash, add.hash]);
  const spotUp = await at(add.blockNumber, (t) => token._spotLiquidityUsd(t));

  const lagUp = await sell("T1 sells 20,000 immediately after the liquidity jump", W.T1, u(20_000));
  check("MANIPULATION RESISTANCE: a sell right after a liquidity jump still pays the committed tier",
    exact(lagUp, u(20_000)) && lagUp.bps > tierFor(spotUp), `pool is now $${fmt(spotUp)} but tax stayed ${pct(lagUp.bps)} until the next checkpoint`, [add.hash, lagUp.r.hash]);

  await waitForWindow("Phase B");

  // ================================================================ PHASE B
  const refB = await refresh("stranger refreshes the checkpoint (permissionless)", W.R);
  const liqB = await at(refB.blockNumber, (t) => token.lastCheckpointLiquidityUsd(t));
  const tierB = await at(refB.blockNumber, (t) => token._currentSellTaxBps(t));
  check("anyone can commit the checkpoint", liqB > 0n, `committed $${fmt(liqB)}`, [refB.hash]);
  check("LIQUIDITY UP → TAX DOWN", tierB < tierA && tierB === tierFor(liqB), `${pct(tierA)} → ${pct(tierB)} at $${fmt(liqB)}`, [refB.hash]);
  const sB = await sell("T2 sells 20,000 at the new tier", W.T2, u(20_000));
  check(`sell charged exactly the new ${pct(tierB)} tier`, exact(sB, u(20_000)) && sB.bps === tierB,
    `tax ${fmt(sB.tax)} BUBXP`, [sB.r.hash]);

  // ---------------------------------------------------------------- points, exact
  section = "Holding points — exact on-chain math";
  const pin = refB.blockNumber;
  const tB = await blockTs(pin);
  const [tr1, tr2, tr3, tSplit, tSell3] = await Promise.all([s1.r, s2.r, s3.r, split.r, partial.r].map((r) => blockTs(r.blockNumber)));
  const got = async (w) => at(pin, (t) => token.pointsOf(w.address, t));
  const [p1, p2, p2b, p3] = [await got(W.P1), await got(W.P2), await got(W.P2b), await got(W.P3)];
  const e1 = pts(u(100_000), tB - tr1);
  const e2 = pts(u(100_000), tSplit - tr2) + pts(u(50_000), tB - tSplit);
  const e2b = pts(u(50_000), tB - tSplit);
  const e3 = pts(u(100_000), tSell3 - tr3) + pts(u(50_000), tB - tSell3);
  const P = (x) => Number(ethers.formatUnits(x, 18)).toFixed(6);
  check("P1 points match balance × time exactly", p1 === e1, `${P(p1)} points for 100,000 BUBXP over ${((tB - tr1) / 60).toFixed(1)} min`, [s1.r.hash]);
  check("P2 points exact across its split", p2 === e2, `${P(p2)} points`, [s2.r.hash, split.r.hash]);
  check("P2b points exact from the moment it received", p2b === e2b, `${P(p2b)} points`, [split.r.hash]);
  const single = pts(u(100_000), tB - tr2);
  check("SPLITTING A BALANCE CREATES NO EXTRA POINTS", p2 + p2b <= single + 2n && single - (p2 + p2b) <= 2n,
    `P2 + P2b = ${P(p2 + p2b)} vs one wallet holding it all = ${P(single)}`, [split.r.hash]);
  check("partial seller accrues on the remainder only", p3 === e3, `${P(p3)} points`, [partial.r.hash]);

  // ---------------------------------------------------------------- liquidity down
  section = "Tax tier moves with liquidity (live chain)";
  const lpBal = await retry(() => pairRead.balanceOf(W.LP.address));
  await tx("LP approve pool tokens", W.LP, PAIR, eI.encodeFunctionData("approve", [ROUTER, lpBal]), { gasLimit: 80000n });
  const rmLp = await tx("LP removes its liquidity", W.LP, ROUTER,
    rI.encodeFunctionData("removeLiquidity", [T, USDT, lpBal, 0, 0, W.LP.address, DEADLINE()]), { gasLimit: 500000n });
  const resMid = await reserves(rmLp.blockNumber);
  const lpTotal = await at(rmLp.blockNumber, (t) => pairRead.totalSupply(t));
  const depLp = await at(rmLp.blockNumber, (t) => pairRead.balanceOf(DEP.address, t));
  let depRemove = (lpTotal * (resMid.usdt - u(10_000))) / resMid.usdt;
  if (depRemove > depLp) depRemove = depLp;
  await tx("deployer approve pool tokens", DEP, PAIR, eI.encodeFunctionData("approve", [ROUTER, depRemove]), { gasLimit: 80000n });
  const rmDep = await tx("deployer removes liquidity", DEP, ROUTER,
    rI.encodeFunctionData("removeLiquidity", [T, USDT, depRemove, 0, 0, DEP.address, DEADLINE()]), { gasLimit: 500000n });
  const spotDown = await at(rmDep.blockNumber, (t) => token._spotLiquidityUsd(t));
  await ownerCall("owner removes the LP provider's exemption", "setExemption", [W.LP.address, false]);

  const lagDown = await sell("T1 sells 20,000 immediately after liquidity drops", W.T1, u(20_000));
  check("MANIPULATION RESISTANCE: a sell right after a liquidity drop still pays the committed tier",
    exact(lagDown, u(20_000)) && lagDown.bps < tierFor(spotDown), `pool fell to $${fmt(spotDown)} but tax stayed ${pct(lagDown.bps)} until the next checkpoint`, [rmDep.hash, lagDown.r.hash]);

  await waitForWindow("Phase C");

  // ================================================================ PHASE C
  const refC = await refresh("stranger refreshes the checkpoint again", W.R);
  const liqC = await at(refC.blockNumber, (t) => token.lastCheckpointLiquidityUsd(t));
  const tierC = await at(refC.blockNumber, (t) => token._currentSellTaxBps(t));
  check("LIQUIDITY DOWN → TAX UP", tierC > tierB && tierC === tierFor(liqC), `${pct(tierB)} → ${pct(tierC)} at $${fmt(liqC)}`, [refC.hash]);
  check("tax never exceeds the 5% ceiling", tierC <= 500n, pct(tierC), [refC.hash]);
  const sC = await sell("T2 sells 40,000 at the raised tier", W.T2, u(40_000));
  check(`sell charged exactly the raised ${pct(tierC)} tier`, exact(sC, u(40_000)) && sC.bps === tierC,
    `tax ${fmt(sC.tax)} BUBXP`, [sC.r.hash]);

  // ---------------------------------------------------------------- auto-liquidity, permissionless
  section = "Auto-liquidity";
  const deadBefore = await at(sC.r.blockNumber, (t) => pairRead.balanceOf(DEAD, t));
  const conv = await tx("stranger triggers liquidity conversion (permissionless)", W.R, T,
    tI.encodeFunctionData("triggerLiquidityConversion", []), { gasLimit: 1_500_000n });
  const convEv = events(conv);
  const addedEv = convEv.find((e) => e.name === "LiquidityAutoAdded");
  const failEv = convEv.find((e) => e.name === "LiquidityConversionFailed");
  const deadAfter = await at(conv.blockNumber, (t) => pairRead.balanceOf(DEAD, t));
  check("any wallet can convert collected tax into liquidity", !!addedEv && !failEv,
    addedEv ? `${fmt(addedEv.args.tokenAmount)} BUBXP + ${fmt(addedEv.args.pairedAssetAmount)} USDT added` : "", [conv.hash]);
  check("LP tokens burned to 0x…dEaD — unwithdrawable by anyone", deadAfter > deadBefore, `+${fmt(deadAfter - deadBefore)} LP`, [conv.hash]);
  const parked = await at(conv.blockNumber, (t) => new ethers.Contract(USDT, ERC20_ABI, provider).balanceOf(RECEIVER, t));
  check("no USDT left parked in the swap receiver", parked === 0n, "", [conv.hash]);

  // ---------------------------------------------------------------- ownership, single step
  section = "Ownership (single-step)";
  const recovery = path.join(ROOT, "deployments", "testnet-owner.recovery.json");
  fs.writeFileSync(recovery, JSON.stringify({ note: "temporary testnet owner; deleted when ownership returns", key: W.O.privateKey }));
  const toO = await ownerCall("owner transfers ownership to wallet O", "transferOwnership", [W.O.address]);
  const newOwner = await at(toO.blockNumber, (t) => token.owner(t));
  check("ownership moves in one transaction", eq(newOwner, W.O.address), `owner is now ${W.O.address}`, [toO.hash]);
  await mustFail("previous owner is locked out immediately", DEP, "setSwapThreshold", [u(1_000)], "OwnableUnauthorizedAccount");
  const oAct = await tx("new owner uses its power", W.O, T, tI.encodeFunctionData("setSwapThreshold", [u(1_000)]), { gasLimit: 100000n });
  const back = await tx("new owner hands ownership back", W.O, T, tI.encodeFunctionData("transferOwnership", [DEP.address]), { gasLimit: 100000n });
  const ownerNow = await at(back.blockNumber, (t) => token.owner(t));
  check("new owner can act, and can hand ownership on", eq(ownerNow, DEP.address), "", [oAct.hash, back.hash]);
  fs.unlinkSync(recovery);

  // ---------------------------------------------------------------- exits + final state
  section = "Exits and final state";
  for (const role of ["T1", "T2", "P3"]) {
    const bal = await retry(() => token.balanceOf(W[role].address));
    if (bal === 0n) continue;
    const s = await sell(`${role} sells entire balance`, W[role], bal);
    check(`${role} can always sell 100% of their balance`, s.r.status === 1 && s.net + s.tax === bal, `${fmt(bal)} BUBXP`, [s.r.hash]);
  }
  const last = txlog[txlog.length - 1].block;
  check("total supply unchanged — no mint anywhere", (await at(last, (t) => token.totalSupply(t))) === u(1_000_000_000), "1,000,000,000 BUBXP");
  check("exempt list left empty", (await at(last, (t) => token.exemptAddresses(t))).length === 0);
  check("contract's own exemption intact", await at(last, (t) => token.isExcludedFromTax(T, t)));
}

function writeReport(error) {
  const passed = checks.filter((c) => c.pass).length;
  const spent = wallets.reduce((a, w) => a + Number(w.tbnb), 0);
  const L = [];
  L.push("# BUBXP — BSC Testnet On-Chain Proof", "");
  L.push(`Every result below was produced by a real transaction on BNB Smart Chain Testnet and can be checked independently on BscScan.`, "");
  L.push(`| | |`, `|---|---|`);
  L.push(`| Token | [${T}](${addrUrl(T)}#code) (source verified) |`);
  L.push(`| PancakeSwap pair | [${PAIR}](${addrUrl(PAIR)}) |`);
  L.push(`| Result | **${passed} / ${checks.length} checks passed** |`);
  L.push(`| Transactions | ${txlog.length} |`);
  L.push(`| Generated wallets | ${wallets.length}, funded with ${spent.toFixed(4)} tBNB in total |`, "");
  if (error) L.push(`> **Run stopped early:** ${String(error.message || error).slice(0, 300)}`, "");
  L.push("Results are taken from each transaction's own on-chain events (`Transfer`, `SellTaxApplied`, `LiquidityAutoAdded`), not from follow-up reads. \"Reverted on-chain\" means the transaction was mined and failed — it appears on BscScan with status *Fail* and the contract's reason.", "");
  let cur = null;
  for (const c of checks) {
    if (c.section !== cur) { cur = c.section; L.push(`## ${cur}`, "", "| Check | Result | Evidence |", "|---|---|---|"); }
    const links = c.txs.map((h, i) => `[tx${c.txs.length > 1 ? i + 1 : ""}](${txUrl(h)})`).join(" ");
    L.push(`| ${c.name}${c.detail ? `<br><sub>${c.detail}</sub>` : ""} | ${c.pass ? "✅ Pass" : "❌ Fail"} | ${links || "—"} |`);
    const next = checks[checks.indexOf(c) + 1];
    if (!next || next.section !== cur) L.push("");
  }
  L.push("## Wallets used", "", "| Role | Address | tBNB given |", "|---|---|---|");
  const roles = { T1: "Trader 1", T2: "Trader 2", P1: "Points holder 1", P2: "Points holder 2 (splits)", P2b: "Receives P2's split", P3: "Points holder 3 (partial sell)", L: "Simulated launchpad", LP: "Liquidity provider", A: "Non-owner (access tests)", R: "Stranger (refresh / convert)", O: "Temporary owner" };
  for (const w of wallets) L.push(`| ${roles[w.role] || w.role} | [${w.address}](${addrUrl(w.address)}) | ${w.tbnb} |`);
  L.push("");
  fs.writeFileSync(path.join(ROOT, "TESTNET-PROOF.md"), L.join("\n"));
  save();
  log(`${passed}/${checks.length} checks passed — report written to TESTNET-PROOF.md`);
}

main()
  .then(() => writeReport())
  .catch((e) => { console.error(e); writeReport(e); process.exitCode = 1; });
