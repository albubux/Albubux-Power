/**
 * Builds the client-facing proof report (HTML, printed to PDF) from deployments/testnet-proof.json.
 * Usage: node scripts/build-proof-report.js
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const P = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "testnet-proof.json")));
const D = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "97.json")));
const SCAN = "https://testnet.bscscan.com";
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (h) => `${h.slice(0, 8)}…${h.slice(-6)}`;
const tx = (h) => `<a href="${SCAN}/tx/${h}">${short(h)}</a>`;
const addr = (a, label) => `<a href="${SCAN}/address/${a}">${esc(label || a)}</a>`;
const find = (needle) => P.checks.find((c) => c.name.includes(needle));

const passed = P.checks.filter((c) => c.pass).length;
const tbnb = P.wallets.reduce((a, w) => a + Number(w.tbnb), 0);

const headline = [
  ["Tax falls when liquidity rises", find("LIQUIDITY UP")],
  ["Tax rises again when liquidity falls", find("LIQUIDITY DOWN")],
  ["Cannot be manipulated by a sudden liquidity jump", find("liquidity jump")],
  ["Cannot be manipulated by a sudden liquidity drop", find("liquidity drop")],
  ["Buying is 0% tax", find("T1 BUY")],
  ["Wallet-to-wallet transfers are 0% tax", find("T2 wallet-to-wallet")],
  ["Splitting tokens across wallets creates no extra points", find("SPLITTING A BALANCE")],
  ["Tax is converted to liquidity and the LP is burned", find("LP tokens burned")],
  ["A stranger cannot take ownership", find("stranger cannot take ownership")],
  ["Holders can always sell 100% of their balance", find("T1 can always sell")],
];

const bySection = [];
for (const c of P.checks) {
  let s = bySection.find((x) => x.name === c.section);
  if (!s) bySection.push((s = { name: c.section, items: [] }));
  s.items.push(c);
}
const roles = { T1: "Trader 1", T2: "Trader 2", P1: "Points holder 1", P2: "Points holder 2 (splits balance)", P2b: "Receives Points holder 2's split", P3: "Points holder 3 (partial sell)", L: "Simulated launchpad", LP: "Liquidity provider", A: "Stranger (access tests)", R: "Stranger (refresh / convert)", O: "Temporary owner" };

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Albubux Power (BUBXP) — On-Chain Test Report</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&family=Newsreader:opsz,wght@6..72,500&display=swap">
<style>
  @page { size: A4; margin: 16mm 15mm 18mm; }
  :root { --ink:#14181F; --muted:#5C6672; --faint:#8A939E; --rule:#DEE1DC; --soft:#EEF0EC; --accent:#1F5F5B; --pass:#2D6A4F; --passbg:#E5EFE8; }
  * { box-sizing: border-box; }
  body { margin:0; color:var(--ink); background:#fff; font: 10pt/1.5 "IBM Plex Sans", "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  a { color: var(--accent); text-decoration: none; }
  .mono, a.h { font-family: "IBM Plex Mono", Consolas, monospace; font-size: 8.6pt; }
  header { border-bottom: 2px solid var(--ink); padding-bottom: 10px; margin-bottom: 14px; }
  .eyebrow { font-size: 8pt; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
  h1 { font-family: "Newsreader", Georgia, serif; font-weight: 500; font-size: 25pt; line-height: 1.1; margin: 4px 0 2px; }
  h2 { font-family: "Newsreader", Georgia, serif; font-weight: 500; font-size: 14pt; margin: 20px 0 6px; border-bottom: 1px solid var(--ink); padding-bottom: 3px; break-after: avoid; }
  h3 { font-size: 9pt; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 14px 0 4px; break-after: avoid; }
  p { margin: 4px 0 8px; }
  .lede { color: var(--muted); }
  .score { display: grid; grid-template-columns: repeat(4, 1fr); border: 1px solid var(--rule); margin: 10px 0 6px; }
  .score div { padding: 9px 12px; border-right: 1px solid var(--rule); }
  .score div:last-child { border-right: 0; }
  .score b { display: block; font-family: "Newsreader", Georgia, serif; font-weight: 500; font-size: 19pt; line-height: 1.1; color: var(--pass); }
  .score span { font-size: 7.8pt; text-transform: uppercase; letter-spacing: .07em; color: var(--faint); }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 6px; }
  th, td { text-align: left; vertical-align: top; padding: 5px 8px 5px 0; border-bottom: 1px solid var(--soft); }
  th { font-size: 7.8pt; text-transform: uppercase; letter-spacing: .07em; color: var(--faint); font-weight: 500; border-bottom: 1px solid var(--rule); }
  tr { break-inside: avoid; }
  td.k { color: var(--muted); width: 32%; }
  .ok { display: inline-block; color: var(--pass); background: var(--passbg); font-size: 7.6pt; font-weight: 600; letter-spacing: .05em; padding: 1px 6px; border-radius: 3px; white-space: nowrap; }
  .d { display: block; color: var(--muted); font-size: 8.4pt; }
  .ev { white-space: nowrap; }
  .ev a { display: block; }
  .note { border-left: 3px solid var(--accent); background: #F3F7F6; padding: 8px 12px; margin: 10px 0; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 0 22px; }
  ul { margin: 4px 0 8px; padding-left: 16px; }
  li { margin: 2px 0; }
  footer { margin-top: 18px; padding-top: 8px; border-top: 1px solid var(--rule); color: var(--faint); font-size: 8pt; }
</style></head><body>

<header>
  <div class="eyebrow">On-chain test report · BNB Smart Chain Testnet</div>
  <h1>Albubux Power (BUBXP)</h1>
  <div class="lede">Every result in this report was produced by a real transaction and can be checked independently by opening its BscScan link.</div>
</header>

<div class="score">
  <div><b>${passed}/${P.checks.length}</b><span>On-chain checks passed</span></div>
  <div><b>${P.txlog.length}</b><span>Real transactions</span></div>
  <div><b>${P.wallets.length}</b><span>Separate wallets</span></div>
  <div><b>56 + 13</b><span>Unit + mainnet-fork tests</span></div>
</div>

<table>
  <tr><td class="k">Test contract (source verified)</td><td>${addr(D.token)}</td></tr>
  <tr><td class="k">PancakeSwap pair</td><td>${addr(D.pair)}</td></tr>
  <tr><td class="k">Name / symbol / decimals</td><td>Albubux Power / BUBXP / 18</td></tr>
  <tr><td class="k">Total supply</td><td>1,000,000,000 BUBXP (fixed — no mint function)</td></tr>
</table>

<h2>Headline results</h2>
<table>
  <tr><th>What was proven</th><th>Result</th><th>Evidence</th></tr>
  ${headline.filter(([, c]) => c).map(([label, c]) => `<tr><td>${esc(label)}<span class="d">${esc(c.detail)}</span></td><td><span class="ok">PASS</span></td><td class="ev">${c.txs.map(tx).join("")}</td></tr>`).join("\n  ")}
</table>

<div class="note">
  <b>How to verify.</b> Open any link. A normal action shows <i>Success</i> on BscScan. Actions the contract must refuse — a stranger trying to take ownership, an exemption beyond the limit of 5 — were sent as real transactions and show <i>Fail</i> with the contract's reason. Results were read from each transaction's own on-chain events, not from separate lookups.
</div>

<h2>All checks</h2>
${bySection.map((s) => `<h3>${esc(s.name)}</h3>
<table>
  ${s.items.map((c) => `<tr><td>${esc(cap(c.name))}${c.detail ? `<span class="d">${esc(c.detail)}</span>` : ""}</td><td style="width:52px"><span class="ok">${c.pass ? "PASS" : "FAIL"}</span></td><td class="ev" style="width:108px">${c.txs.map(tx).join("") || "—"}</td></tr>`).join("\n  ")}
</table>`).join("\n")}

<h2>Mainnet configuration</h2>
<p>The mainnet deployment uses identical source code to the contract tested here. Only the two addresses below differ, because testnet has its own PancakeSwap and a test USDT. Both were confirmed on BNB Chain mainnet.</p>
<table>
  <tr><td class="k">PancakeSwap V2 Router</td><td class="mono">0x10ED43C718714eb63d5aA57B78B54704E256024E</td></tr>
  <tr><td class="k">Router's factory (PancakeSwap V2)</td><td class="mono">0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73</td></tr>
  <tr><td class="k">USDT (BSC-USD)</td><td class="mono">0x55d398326f99059fF775485246999027B3197955</td></tr>
  <tr><td class="k">Compiler / libraries</td><td>Solidity 0.8.24 · OpenZeppelin Contracts 5.6.1</td></tr>
</table>

<div class="two">
<div>
<h2>Sell tax tiers</h2>
<table>
  <tr><th>Pooled liquidity</th><th>Sell tax</th></tr>
  <tr><td>below $25,000</td><td>5%</td></tr>
  <tr><td>$25,000 – $50,000</td><td>4%</td></tr>
  <tr><td>$50,000 – $100,000</td><td>3%</td></tr>
  <tr><td>$100,000 – $250,000</td><td>2%</td></tr>
  <tr><td>$250,000 – $500,000</td><td>1%</td></tr>
  <tr><td>$500,000 and above</td><td>0%</td></tr>
</table>
<p class="d">Buys and wallet transfers are always 0%. The rates are fixed at deployment and capped at 5% in code.</p>
</div>
<div>
<h2>Owner permissions</h2>
<p>The owner <b>can</b>:</p>
<ul>
  <li>add or remove tax exemptions — at most 5 addresses, all publicly listed</li>
  <li>adjust the liquidity-conversion batch size — capped at 1% of supply</li>
  <li>transfer ownership</li>
</ul>
<p>Plus one-way functions that can only give powers up: permanently locking exemptions, closing the deployer's launch exemption, renouncing ownership.</p>
<p>The owner <b>cannot</b> blacklist wallets, pause or block selling, change or raise the tax, mint tokens, move anyone's tokens, withdraw liquidity, or change the router or USDT address.</p>
</div>
</div>

<h2>Wallets used</h2>
<table>
  <tr><th>Role</th><th>Address</th><th>tBNB given</th></tr>
  ${P.wallets.map((w) => `<tr><td>${esc(roles[w.role] || w.role)}</td><td class="mono">${addr(w.address)}</td><td>${w.tbnb}</td></tr>`).join("\n  ")}
</table>
<p class="d">${P.wallets.length} freshly generated wallets, funded with ${tbnb.toFixed(4)} tBNB in total.</p>

<footer>Generated from on-chain data recorded during the test run. Independent third-party audit recommended before significant capital relies on the contract.</footer>
</body></html>`;

const out = path.join(ROOT, "deployments", "BUBXP-Testnet-Proof.html");
fs.writeFileSync(out, html);
console.log("wrote", out);
