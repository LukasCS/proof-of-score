// Starts the local chain in this process, deploys the contract and serves the page.
//   node scripts/serve.mjs [--port 8053]
// The page talks to the chain through POST /rpc. The server listens on 127.0.0.1 only,
// because the local chain's test accounts are unlocked.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startChain } from "../lib/chain.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };

const chain = await startChain();
const deployment = JSON.stringify({ address: chain.address, abi: chain.artifact.abi, compiler: chain.artifact.compiler, chainId: 31337 });
const files = {
  "/": ["web/index.html", "text/html; charset=utf-8"],
  "/index.html": ["web/index.html", "text/html; charset=utf-8"],
  "/game.js": ["web/game.js", "text/javascript; charset=utf-8"],
  "/vendor/ethers.umd.min.js": ["node_modules/ethers/dist/ethers.umd.min.js", "text/javascript; charset=utf-8"],
};

async function rpc(call) {
  try {
    return { jsonrpc: "2.0", id: call.id, result: await chain.raw.request({ method: call.method, params: call.params || [] }) };
  } catch (e) {
    return { jsonrpc: "2.0", id: call.id, error: { code: e.code ?? -32000, message: e.message, data: e.data } };
  }
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (req.method === "POST" && path === "/rpc") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let out;
    try {
      const msg = JSON.parse(body);
      out = Array.isArray(msg) ? await Promise.all(msg.map(rpc)) : await rpc(msg);
    } catch {
      out = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(out, (_, v) => (typeof v === "bigint" ? "0x" + v.toString(16) : v)));
    return;
  }
  if (path === "/deployment.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(deployment);
    return;
  }
  const f = files[path];
  if (req.method === "GET" && f) {
    res.writeHead(200, { "content-type": f[1] });
    res.end(readFileSync(join(root, f[0])));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.listen(Number(arg("port", 8053)), "127.0.0.1", () => {
  console.log(`contract ${chain.address} (deploy gas ${chain.deployGas})`);
  console.log(`LISTENING ${server.address().port}`);
});
const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
