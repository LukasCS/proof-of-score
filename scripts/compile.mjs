// Compiles contracts/ProofOfScore.sol with solc-js (no compiler download) and writes
// build/ProofOfScore.json with the ABI and the bytecode.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const solc = require("solc");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function compile() {
  const source = readFileSync(join(root, "contracts", "ProofOfScore.sol"), "utf8");
  const input = {
    language: "Solidity",
    sources: { "ProofOfScore.sol": { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true, // the replay keeps many values on the stack
      evmVersion: "cancun",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter(e => e.severity === "error");
  for (const e of out.errors || []) console.error(e.formattedMessage);
  if (errors.length) throw new Error("compile failed");
  const c = out.contracts["ProofOfScore.sol"].ProofOfScore;
  const artifact = {
    contractName: "ProofOfScore",
    compiler: solc.version(),
    evmVersion: input.settings.evmVersion,
    abi: c.abi,
    bytecode: "0x" + c.evm.bytecode.object,
    deployedBytes: c.evm.deployedBytecode.object.length / 2,
  };
  mkdirSync(join(root, "build"), { recursive: true });
  writeFileSync(join(root, "build", "ProofOfScore.json"), JSON.stringify(artifact, null, 2) + "\n");
  return artifact;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = compile();
  console.log(`compiled with ${a.compiler}: ${a.deployedBytes} bytes deployed`);
}
