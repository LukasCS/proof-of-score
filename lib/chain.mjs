// Starts the local chain inside this process (Hardhat Network) and deploys the contract.
// Nothing here talks to a real network.
import { ethers } from "ethers";
import { compile } from "../scripts/compile.mjs";

process.env.HARDHAT_DISABLE_TELEMETRY_PROMPT = "true";

export async function startChain() {
  const { default: hre } = await import("hardhat");
  const raw = hre.network.provider; // EIP-1193
  const provider = new ethers.BrowserProvider(raw, undefined, { pollingInterval: 20, cacheTimeout: -1 });
  const artifact = compile();
  const deployer = await provider.getSigner(0);
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
  const contract = await factory.deploy();
  const deployTx = contract.deploymentTransaction();
  await contract.waitForDeployment();
  const receipt = await provider.getTransactionReceipt(deployTx.hash);
  const address = await contract.getAddress();
  const accounts = await raw.request({ method: "eth_accounts" });
  return { raw, provider, artifact, contract, address, accounts, deployGas: Number(receipt.gasUsed) };
}

/** Starts a game for `signer` and returns { gameId, seed }. */
export async function newGame(contract, signer) {
  const tx = await contract.connect(signer).newGame();
  const receipt = await tx.wait();
  const ev = receipt.logs.map(l => { try { return contract.interface.parseLog(l); } catch { return null; } })
    .find(e => e && e.name === "GameStarted");
  return { gameId: ev.args.gameId, seed: ev.args.seed, gasUsed: Number(receipt.gasUsed) };
}

/** The custom error name a failed call or transaction reverted with, e.g. "WrongScore". */
export function revertName(contract, err) {
  const data = err?.data ?? err?.info?.error?.data ?? err?.error?.data;
  if (err?.revert?.name) return err.revert.name;
  if (typeof data === "string" && data.length >= 10) {
    try { return contract.interface.parseError(data).name; } catch { /* fall through */ }
  }
  return err?.shortMessage || err?.message || String(err);
}
