<div align="center">

<img src="https://albubux-power.com/logo.png" alt="Albubux Power logo" width="180" />

# Albubux Power
### From imagination to playable games

**AI Game Generation · 3D Gaming · Creator Economy · Web3**

[![Play Games](https://img.shields.io/badge/PLAY_GAMES-8B5CF6?style=for-the-badge)](https://albubux-game.com/games)
[![AI Game Generator](https://img.shields.io/badge/AI_GAME_GENERATOR-2563EB?style=for-the-badge)](https://albubux-game.com)
[![Official Website](https://img.shields.io/badge/ALBUBUX_POWER-111827?style=for-the-badge)](https://albubux-power.com)
[![Presale](https://img.shields.io/badge/BUBXP_PRESALE-7C3AED?style=for-the-badge)](https://albubux-presale.com)

[![BNB Smart Chain](https://img.shields.io/badge/BNB_Smart_Chain-BEP--20-F0B90B?style=flat-square)](https://bscscan.com/token/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C)
[![Independent Audit](https://img.shields.io/badge/Block_Solutions-Audit-16803C?style=flat-square)](https://blocksolutions.tech/audits/albubux-power-bubxp)
[![Documentation](https://img.shields.io/badge/Technical_Documentation-111827?style=flat-square)](TECHNICAL-GUIDE.md)

</div>

---

## A working AI gaming platform

**Albubux, developed by Albubux LLC, is building a connected AI gaming ecosystem with a working text-to-3D-game generator at its core.** The generator already turns written ideas into interactive, playable browser games and is currently undergoing testing and refinement ahead of broader release.

Instead of starting with an empty game engine, creators can describe their idea in natural language and explore the resulting game directly in a browser. Albubux combines AI-assisted generation, 3D assets, interactive gameplay and cloud infrastructure to make game creation accessible to more people.

- [Explore the working generator](https://albubux-game.com)
- [Play published games](https://albubux-game.com/games)

### From idea to interactive experience

```mermaid
flowchart LR
    A["Describe your idea"] --> B["AI game generation"]
    B --> C["Playable 3D world"]
    C --> D["Play, test and refine"]
    D --> E["Publish and share"]
```

| Game-generation capabilities | Experience |
| --- | --- |
| Natural-language game requests | Describe environments, gameplay and creative ideas |
| Browser-based 3D games | Explore interactive scenes without installing a game engine |
| Multi-genre generation | Racing, adventure, space, action and puzzles |
| 3D assets and environments | AI-assisted scene construction using a growing asset library |
| AI-assisted game logic | Gameplay mechanics and interactive objects |
| Game sharing | Discover published games and share browser links |

The product roadmap expands this foundation toward richer editing, collaboration, multiplayer, publishing and creator monetization.

## Albubux Power (BUBXP)

Albubux Power is the blockchain utility layer designed to connect the gaming platform with token-based participation, holding points and future ecosystem services.

### Token specifications

| Parameter | Value |
| --- | --- |
| Token name | Albubux Power |
| Symbol | BUBXP |
| Network | BNB Smart Chain |
| Standard | BEP-20 |
| Decimals | 18 |
| Fixed supply | 1,000,000,000 BUBXP |
| Buy tax | 0% |
| Wallet-to-wallet transfer tax | 0% |
| Sell tax | Dynamic 0–5%, based on pooled liquidity |
| Trading pair | BUBXP / USDT (PancakeSwap V2) |
| Liquidity mechanism | Applicable sell tax converted into liquidity; resulting LP tokens sent to the burn address |

**Verified token contract:** [`0xE90AdaB34AD3e494e1391959cb6d18c468f2648C`](https://bscscan.com/address/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C#code)

### Holding points and gaming utility

The smart contract tracks holding points using token balances and elapsed time.

> **1 holding point = 1,000 BUBXP held for 24 hours.**

Points accrue proportionally to holdings and time, without locking tokens. The ecosystem plans to connect eligible points with game-generation credits and loyalty benefits through published program rules.

```mermaid
flowchart LR
    H["BUBXP holdings"] --> P["On-chain holding points"]
    P --> C["Planned game-credit benefits"]
    C --> G["AI game creation"]
```

### Token allocation

```mermaid
pie showData
    title Allocation of 1 billion BUBXP
    "Presale" : 30
    "Marketing" : 20
    "Exchange listings" : 15
    "Ecosystem reserves" : 15
    "Rewards" : 15
    "Team" : 5
```

| Allocation | Share | BUBXP |
| --- | ---: | ---: |
| Presale | 30% | 300,000,000 |
| Marketing | 20% | 200,000,000 |
| Exchange listings | 15% | 150,000,000 |
| Ecosystem reserves | 15% | 150,000,000 |
| Rewards | 15% | 150,000,000 |
| Team | 5% | 50,000,000 |
| **Total** | **100%** | **1,000,000,000** |

BUBXP is in its presale phase. Token distribution is scheduled within 14 days after completion of Round 4, with launch liquidity and trading to follow the project's published launch process.

[Visit the presale](https://albubux-presale.com) · [Read the official whitepaper](https://albubux-power.com/whitepaper/)

## Independent smart contract audit

The BUBXP smart contract security audit was published by **Block Solutions**. The report details the assessed contracts, findings and remediation status.

| Auditor-reported result | Value |
| --- | --- |
| Audit provider | Block Solutions |
| Report date | 17 November 2026 |
| Security score | 87.88/100 |
| Rating | AA |
| Critical findings | 0 |
| High / major findings | 0 |
| Total findings | 21 |
| Findings addressed | 9 of 21 |
| Deployed bytecode | Verified, according to the auditor |

[Official auditor profile](https://blocksolutions.tech/audits/albubux-power-bubxp) · [Full report](https://blocksolutions.tech/audits/albubux-power-bubxp/report) · [Audit documentation](AUDIT-REPORT.md)

## Technology and documentation

| Area | Foundation |
| --- | --- |
| AI generation | Natural-language requests, generated scenes, assets and game logic |
| Real-time gaming | Interactive browser-based 3D environments |
| Cloud infrastructure | Application services, PostgreSQL and digital asset storage |
| Blockchain | Verified BNB Smart Chain contracts and holding-point accounting |
| Smart contract engineering | Solidity source, automated tests and on-chain deployment records |

This repository contains the BUBXP smart contract source and technical documentation.

| Resource | Purpose |
| --- | --- |
| [Technical guide](TECHNICAL-GUIDE.md) | Contract parameters, dynamic fee tiers, holding points and owner permissions |
| [Audit report](AUDIT-REPORT.md) | Official audit publication and detailed findings |
| [Smart contract source](contracts/BUBXToken.sol) | Token and swap receiver implementation |
| [Mainnet deployment](deployments/56-launch.json) | Deployment transactions and contract addresses |
| [On-chain test proof](TESTNET-PROOF.md) | BSC Testnet verification evidence |
| [Tests](test/) | Unit and integration test sources |
| [Contract change history](CHANGES.md) | Technical changes and rationale |
| [Whitepaper](https://albubux-power.com/whitepaper/) | Official project whitepaper |

## Product roadmap

| Stage | Focus |
| --- | --- |
| Foundation | Original Albubux blockchain project and community |
| Working AI game generator | Playable 3D games, core infrastructure and product testing |
| Albubux Power | BUBXP presale, launch preparation and holding-point mechanism |
| Platform expansion | Improved generation, visual quality, editing and accessibility |
| Creator tools | Collaboration, publishing, multiplayer and marketplace development |
| Connected ecosystem | Integration of gaming services and token-based loyalty benefits |

## Project background

Albubux Power (BUBXP) is the next generation of the original Albubux (BUBX) project. BUBX and BUBXP are separate contracts. The original BUBX contract remains identifiable on [BscScan](https://bscscan.com/token/0x4843588e66700eD5E2C4F8BC6f9b61E686d9cDa9); current BUBXP documentation, audit and contract source are maintained here. BUBX holders can follow official project communications for migration arrangements.

## Official links

| Resource | Link |
| --- | --- |
| Albubux Power | [albubux-power.com](https://albubux-power.com) |
| AI game generator | [albubux-game.com](https://albubux-game.com) |
| Published games | [albubux-game.com/games](https://albubux-game.com/games) |
| BUBXP presale | [albubux-presale.com](https://albubux-presale.com) |
| Whitepaper | [Official whitepaper](https://albubux-power.com/whitepaper/) |
| BscScan | [BUBXP token](https://bscscan.com/token/0xE90AdaB34AD3e494e1391959cb6d18c468f2648C) |
| Independent audit | [Block Solutions](https://blocksolutions.tech/audits/albubux-power-bubxp) |
| X | [@albubux](https://x.com/albubux) |

---

<div align="center">

**ALBUBUX POWER**

*Imagine it. Generate it. Play it. Power it.*

</div>
