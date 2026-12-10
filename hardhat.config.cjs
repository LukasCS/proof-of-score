// Only the in-process local chain is used. Contracts are compiled by scripts/compile.mjs.
module.exports = {
  networks: {
    hardhat: {
      chainId: 31337,
      hardfork: "cancun",
      accounts: { count: 5 },
      loggingEnabled: false,
    },
  },
};
