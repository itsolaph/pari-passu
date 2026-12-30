require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
require("@fhevm/hardhat-plugin");
require("dotenv").config();

const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_READ_FILE } = require("hardhat/builtin-tasks/task-names");

// Remap Foundry-style `solady/utils/...` imports (used by immutable `src/flap/` files)
// to npm's `solady/src/utils/...` without modifying any file in `src/flap/`.
subtask(TASK_COMPILE_SOLIDITY_READ_FILE, async (args, hre, runSuper) => {
  const content = await runSuper(args);
  return content.replace(/from\s+"solady\/(?!src\/)/g, 'from "solady/src/');
});

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.27",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
      evmVersion: "cancun",
      viaIR: true,
    },
  },
  paths: {
    sources: "./src",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    bscTestnet: {
      url: process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com",
      chainId: 97,
      accounts: process.env.PP_DEPLOYER_PRIVATE_KEY ? [process.env.PP_DEPLOYER_PRIVATE_KEY] : [],
    },
  },
};
