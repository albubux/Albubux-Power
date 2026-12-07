# BUBXP — BSC Testnet On-Chain Proof

Every result below was produced by a real transaction on BNB Smart Chain Testnet and can be checked independently on BscScan.

| | |
|---|---|
| Token | [0x029B97c5F5500B178DdE78f5859acF7003AbDFaf](https://testnet.bscscan.com/address/0x029B97c5F5500B178DdE78f5859acF7003AbDFaf#code) (source verified) |
| PancakeSwap pair | [0x38409d9B3426C87CFb18a7Dc2bC50B2757a3746E](https://testnet.bscscan.com/address/0x38409d9B3426C87CFb18a7Dc2bC50B2757a3746E) |
| Result | **50 / 50 checks passed** |
| Transactions | 87 |
| Generated wallets | 11, funded with 0.0245 tBNB in total |

Results are taken from each transaction's own on-chain events (`Transfer`, `SellTaxApplied`, `LiquidityAutoAdded`), not from follow-up reads. "Reverted on-chain" means the transaction was mined and failed — it appears on BscScan with status *Fail* and the contract's reason.

## Buy, sell and transfer (multiple wallets)

| Check | Result | Evidence |
|---|---|---|
| wallet transfer delivers the exact amount (0% tax)<br><sub>100,000 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x314463ad876c03d678e02cf7b3de3f2d47e30b4c750ad195e8b547a17c8540ae) |
| auto-liquidity fires on an ordinary wallet transfer<br><sub>12,576.6785 BUBXP of collected tax converted inside the transfer</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x314463ad876c03d678e02cf7b3de3f2d47e30b4c750ad195e8b547a17c8540ae) |
| partial sell charged the exact tier in force<br><sub>4% = 2,000 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x04f1cdea0425ce04b73c48c1dd3fb43ac32f60c81122823dc780913990160aca) |
| T1 BUY: received the full quoted amount, 0% tax<br><sub>386,634.8863 BUBXP for 800 USDT</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x77c1d53beb7d7466d28c2ed2cafffc257603fdaa1c2759230a6fa889e5d8402d) |
| T2 BUY: received the full quoted amount, 0% tax<br><sub>226,873.4155 BUBXP for 500 USDT</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xbd1778f317871f429769ed1a5e94314a89b8cce0df18cb7155bec04dc85f145f) |
| T1 SELL: exactly the 4% tier in force<br><sub>tax 2,000, to pool 48,000</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xdd707bca10b41ac27ec09cf02c96e6c3d030f535e58445f733e1e4b300e3ceea) |
| T2 SELL: exactly the 4% tier in force<br><sub>tax 2,000, to pool 48,000</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xf2b616a99b9cfa152047d097afe697303267a6a548fed61e216bbde904a7a038) |
| T2 wallet-to-wallet transfer: exact amount, 0% tax | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x56ecc1bcbe962aa82f6517e887a4bcaad5225441e003ff46d16058c35742a281) |

## Launchpad exemption

| Check | Result | Evidence |
|---|---|---|
| exempted launchpad moves tokens into the pair untaxed<br><sub>20,000 BUBXP reached the pool in full</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0xa4bd85dacc248338890dbd894dfceedd3ffa4ef8d9419426a7cf7211a1034d00) [tx2](https://testnet.bscscan.com/tx/0x34f755343426f5242a0f8af965b409b4ca1d4b32536a29c34034d18b534a697d) |
| after removal the same wallet pays the normal tier<br><sub>4% = 800 BUBXP</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x10afcf8bc6560f0f699c44edca541c9bd8c5e257552cd8b307172359de4f2e00) [tx2](https://testnet.bscscan.com/tx/0x985b54d3f276d21f26c9dc5e8a4193b9e86cb9b363d33f3340aa87082c7e60b6) |

## Exempt list cap (maximum 5)

| Check | Result | Evidence |
|---|---|---|
| five exempt addresses accepted and publicly listed<br><sub>5 listed</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x1a06b1535f9e7bf8a615d647a5cb22d9546f83ae9e6a7c2673532a350bc8f8ab) [tx2](https://testnet.bscscan.com/tx/0xbf87735b3f747eab5597f73109db78c4bbfe8c4eaa668fe59ae2dbe072e38fc3) [tx3](https://testnet.bscscan.com/tx/0x6023ba77a0143cbece1f60bbcafe4d51254053708cf81cc8ae4d6ef725ad7b71) [tx4](https://testnet.bscscan.com/tx/0xeb972c700bc1e4b68a9de01a298437653517f67760d4f661f2a7fb87e6e3f10a) [tx5](https://testnet.bscscan.com/tx/0x0061c63358048b9ca8ed578a88795a85e4f861319ebfc57df1215ad63ff31acf) |
| a 6th exempt address is refused<br><sub>reverted on-chain: "exempt list full"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xfbe4f05206612094cb0d77ea1d9c6d8051bd14af01bcf62f6d783088e07e71b5) |
| all five removed again | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x3e25710bd5f9f67dc441fd20665cced30876af2f1235fe855ac893aa2c318e09) |

## Access control — non-owner is refused

| Check | Result | Evidence |
|---|---|---|
| stranger cannot exempt itself<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x92e87f22c4c2a0bbc9b6d0c8a479f5814cf44283f03a3926fb26246781f11ff9) |
| stranger cannot change the swap threshold<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xe8a54468631a21112ea54cc2a041be5932370a5b92150b44ffd19f6f303581c4) |
| stranger cannot lock exemptions<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xa55506bc2e329e206eeeaedb8ff1acae0160f296fa8f38228e2ef5877dffcd1d) |
| stranger cannot take ownership<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x06ae51aecf617da97977e10e4eb31fd84f782b81bd99a389c2cb8f0ae01e9e22) |
| stranger cannot renounce ownership<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xcc94133f1dcaf4a7b4c1abb8d771e51c8a5d9263b28a55c5a6418685e1cfcee0) |
| stranger cannot re-wire the pair<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x402f77ed08ce0f0dc325fe4d59408e97b2195f09f37c04d69996e2c4121f7395) |

## Owner guard rails — even the owner is refused

| Check | Result | Evidence |
|---|---|---|
| owner cannot strip the contract's own exemption<br><sub>reverted on-chain: "contract exemption is permanent"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xa0620d1ba8f43cd2f583ba2be6a3e0d50aad9272a24f168b1ea6e65a24d01bf2) |
| owner cannot re-grant the deployer exemption<br><sub>reverted on-chain: "use renounceDeployerTaxExemption"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x1638b7a6881a84e4b2216bb0209f55c85bfbed6a60fb3e56d4d89cc332379752) |
| owner cannot set a zero swap threshold<br><sub>reverted on-chain: "threshold zero"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x59612b568d1c7b748973db9f6fecb5196a23f5a645edf4ca97d8fcbe45e1bf61) |
| owner cannot set the threshold above 1% of supply<br><sub>reverted on-chain: "threshold too large"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x6950d9f420e6651ec1917f1ac0ebcc2f854429c723277762a6f482981fd4ae91) |
| owner cannot re-run pair wiring<br><sub>reverted on-chain: "pair already initialized"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x39afd5793aaccc6294d893faf03563f326e870c21bdcc1657db80e43d946834a) |

## Tax tier moves with liquidity (live chain)

| Check | Result | Evidence |
|---|---|---|
| exempted liquidity provider added liquidity untaxed<br><sub>20,133,356.1419 BUBXP into the pool</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x26c6d551e195d355905889b4e8a599999ae719f96fddaf06a87312194a5d83c1) [tx2](https://testnet.bscscan.com/tx/0xfc0e8fa2b779a76c3c550f9f5681727d160ee5600c0b45b4408923a4fb296bb5) |
| MANIPULATION RESISTANCE: a sell right after a liquidity jump still pays the committed tier<br><sub>pool is now $130,000 but tax stayed 4% until the next checkpoint</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0xfc0e8fa2b779a76c3c550f9f5681727d160ee5600c0b45b4408923a4fb296bb5) [tx2](https://testnet.bscscan.com/tx/0xb58ea5ad3f7cfd181cfa0dda774c96dda222ab5571201861f775f4470d2c927f) |
| anyone can commit the checkpoint<br><sub>committed $129,916.2044</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x2b22fff0537d610728264a67be7b8f90e732d25569ffe947149f427832faad23) |
| LIQUIDITY UP → TAX DOWN<br><sub>4% → 2% at $129,916.2044</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x2b22fff0537d610728264a67be7b8f90e732d25569ffe947149f427832faad23) |
| sell charged exactly the new 2% tier<br><sub>tax 400 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x35e9a419e61c212d4987299262467d8bd21af2d2d0760a5d30f40d6c52c11bf4) |

## Holding points — exact on-chain math

| Check | Result | Evidence |
|---|---|---|
| P1 points match balance × time exactly<br><sub>0.674769 points for 100,000 BUBXP over 9.7 min</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x314463ad876c03d678e02cf7b3de3f2d47e30b4c750ad195e8b547a17c8540ae) |
| P2 points exact across its split<br><sub>0.338542 points</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x1f66e69b933595e17d5b37cc45aaa65180009cfe083c99727d636101dc63c635) [tx2](https://testnet.bscscan.com/tx/0x7c0034adb5f9c5380645b90102a86e098c80631d745e4a64ad9bfdf4923d2924) |
| P2b points exact from the moment it received<br><sub>0.331597 points</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x7c0034adb5f9c5380645b90102a86e098c80631d745e4a64ad9bfdf4923d2924) |
| SPLITTING A BALANCE CREATES NO EXTRA POINTS<br><sub>P2 + P2b = 0.670139 vs one wallet holding it all = 0.670139</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x7c0034adb5f9c5380645b90102a86e098c80631d745e4a64ad9bfdf4923d2924) |
| partial seller accrues on the remainder only<br><sub>0.337963 points</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x04f1cdea0425ce04b73c48c1dd3fb43ac32f60c81122823dc780913990160aca) |

## Tax tier moves with liquidity (live chain)

| Check | Result | Evidence |
|---|---|---|
| MANIPULATION RESISTANCE: a sell right after a liquidity drop still pays the committed tier<br><sub>pool fell to $20,000 but tax stayed 2% until the next checkpoint</sub> | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x3798d965ad17d21d58d2d0ebc84bc20db1d1026cc96855fa9d950783f7ec0f91) [tx2](https://testnet.bscscan.com/tx/0xa7548e5904f5394c7e6f1eed926b3fdd587fec70c38e92197f4db6c996366bf1) |
| LIQUIDITY DOWN → TAX UP<br><sub>2% → 5% at $19,914.9893</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x0e37d6eb1cded3a7a0e4527cb66eeb7313aaf61c4c83c7d33be0fc924f920eaa) |
| tax never exceeds the 5% ceiling<br><sub>5%</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x0e37d6eb1cded3a7a0e4527cb66eeb7313aaf61c4c83c7d33be0fc924f920eaa) |
| sell charged exactly the raised 5% tier<br><sub>tax 2,000 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xef81eb1747007306eb4e055eeac43d6671bc2b5fe6274fa532040725b3b9ac35) |

## Auto-liquidity

| Check | Result | Evidence |
|---|---|---|
| any wallet can convert collected tax into liquidity<br><sub>2,199.17 BUBXP + 4.6764 USDT added</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xcdb69ab473d2de28783e818f1716eb7e24acfac5c8016852bd466bee994cb5d8) |
| LP tokens burned to 0x…dEaD — unwithdrawable by anyone<br><sub>+101.3969 LP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xcdb69ab473d2de28783e818f1716eb7e24acfac5c8016852bd466bee994cb5d8) |
| no USDT left parked in the swap receiver | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xcdb69ab473d2de28783e818f1716eb7e24acfac5c8016852bd466bee994cb5d8) |

## Ownership (single-step)

| Check | Result | Evidence |
|---|---|---|
| ownership moves in one transaction<br><sub>owner is now 0x4Ae6f6C9FE816Dabe350b65561e2126B89498302</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x8c655dcd8f529cc30bbdbaa6ac4273974b71afcebe874eb1e33a72a930922791) |
| previous owner is locked out immediately<br><sub>reverted on-chain: "OwnableUnauthorizedAccount"</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x34af9606be9737f4ed5cb7e84ea4403c51af99197eba790e7b2c53334d0564ab) |
| new owner can act, and can hand ownership on | ✅ Pass | [tx1](https://testnet.bscscan.com/tx/0x27876cc1b3926cd98bcc3c4ff217c7ad4cd2d66ce19e0f164d0d5e6853b585da) [tx2](https://testnet.bscscan.com/tx/0x08a8564a0d9c5e31cebde4ea301bea20577dcdab6c43cd785b2c0ac65a8ed159) |

## Exits and final state

| Check | Result | Evidence |
|---|---|---|
| T1 can always sell 100% of their balance<br><sub>296,634.8863 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x422b1c2c27a04e78e2b7747777d48ac99cb721d118353406c9bc4ab1bac0000a) |
| T2 can always sell 100% of their balance<br><sub>115,873.4155 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0x32d890b1b57db1338e7dd153ada2193740c3577963dbcf505c08006a251ae525) |
| P3 can always sell 100% of their balance<br><sub>50,000 BUBXP</sub> | ✅ Pass | [tx](https://testnet.bscscan.com/tx/0xe9ece59b813161910b30aa318d8e25434d09bf721d70457c0dcf55505f8f1eea) |
| total supply unchanged — no mint anywhere<br><sub>1,000,000,000 BUBXP</sub> | ✅ Pass | — |
| exempt list left empty | ✅ Pass | — |
| contract's own exemption intact | ✅ Pass | — |

## Wallets used

| Role | Address | tBNB given |
|---|---|---|
| Trader 1 | [0xb0A693633C2A039620D51276d4633Df79a28d9fE](https://testnet.bscscan.com/address/0xb0A693633C2A039620D51276d4633Df79a28d9fE) | 0.004 |
| Trader 2 | [0x1F05C39438fdbcE912B03187Dd493aF854f7c68e](https://testnet.bscscan.com/address/0x1F05C39438fdbcE912B03187Dd493aF854f7c68e) | 0.004 |
| Points holder 2 (splits) | [0x32025F523B6d646D689AC96C59685123A66e0971](https://testnet.bscscan.com/address/0x32025F523B6d646D689AC96C59685123A66e0971) | 0.002 |
| Points holder 3 (partial sell) | [0x2B513dE4eE0320cfe75E8D43d8a23f608F72AFF7](https://testnet.bscscan.com/address/0x2B513dE4eE0320cfe75E8D43d8a23f608F72AFF7) | 0.0015 |
| Simulated launchpad | [0x390d7ba0e0a2750fccd8015881080D9164755851](https://testnet.bscscan.com/address/0x390d7ba0e0a2750fccd8015881080D9164755851) | 0.002 |
| Liquidity provider | [0xfd58570942d63200ba3BBf089e7099915D7Fd41b](https://testnet.bscscan.com/address/0xfd58570942d63200ba3BBf089e7099915D7Fd41b) | 0.003 |
| Non-owner (access tests) | [0x2823be23002479753d14F7D76d48d8cec27AD467](https://testnet.bscscan.com/address/0x2823be23002479753d14F7D76d48d8cec27AD467) | 0.003 |
| Stranger (refresh / convert) | [0x1615A95cA6cB3B305Ecf20aAc2Bd3193fa0a7126](https://testnet.bscscan.com/address/0x1615A95cA6cB3B305Ecf20aAc2Bd3193fa0a7126) | 0.004 |
| Temporary owner | [0x4Ae6f6C9FE816Dabe350b65561e2126B89498302](https://testnet.bscscan.com/address/0x4Ae6f6C9FE816Dabe350b65561e2126B89498302) | 0.001 |
| Points holder 1 | [0x96a4560391a733caf76Ace5bec67DbDB36C71A4D](https://testnet.bscscan.com/address/0x96a4560391a733caf76Ace5bec67DbDB36C71A4D) | 0 |
| Receives P2's split | [0xfDcc1f1C949edeeB6079ee2367f530C893643468](https://testnet.bscscan.com/address/0xfDcc1f1C949edeeB6079ee2367f530C893643468) | 0 |
