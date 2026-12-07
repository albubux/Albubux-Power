require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();

const {
  BSC_RPC_URL = "https://bsc-dataseed.binance.org",
  BSC_TESTNET_RPC_URL = "https://data-seed-prebsc-1-s1.binance.org:8545",
  DEPLOYER_PRIVATE_KEY,
  BSCSCAN_API_KEY = "",
  FORK_BLOCK_NUMBER = "",
} = process.env;

// Accept the key with or without a 0x prefix.
const normalizedKey = DEPLOYER_PRIVATE_KEY && !DEPLOYER_PRIVATE_KEY.startsWith("0x")
  ? `0x${DEPLOYER_PRIVATE_KEY}`
  : DEPLOYER_PRIVATE_KEY;
const accounts = normalizedKey ? [normalizedKey] : [];

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris", // BSC does not support the cancun opcodes (e.g. MCOPY/TSTORE) yet
    },
  },
  networks: {
    hardhat: {
      // Fork config is opt-in: the unit suite runs on a clean in-memory chain, while the
      // PancakeSwap integration suite needs a BSC mainnet fork (real router/factory/USDT).
      forking: process.env.FORK_BSC
        ? {
            url: BSC_RPC_URL,
            ...(FORK_BLOCK_NUMBER ? { blockNumber: Number(FORK_BLOCK_NUMBER) } : {}),
          }
        : undefined,
    },
    bscTestnet: {
      url: BSC_TESTNET_RPC_URL,
      chainId: 97,
      accounts,
    },
    bsc: {
      url: BSC_RPC_URL,
      chainId: 56,
      accounts,
    },
  },
  // A single string key selects the unified Etherscan V2 API, which serves BSC mainnet and
  // testnet alike. The old per-network BscScan endpoints have been retired.
  etherscan: {
    apiKey: BSCSCAN_API_KEY,
  },
  sourcify: { enabled: false },
  mocha: {
    timeout: 200000,
  },
};
