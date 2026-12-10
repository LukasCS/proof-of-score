// Starts the server (local chain + page), drives the page without a browser (jsdom) and
// checks what happens on the chain. Starts and stops its own server.
// Writes results/check.json. Exit code 1 when any check fails.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { ethers } from "ethers";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
let failed = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* keep waiting */ } await sleep(step); }
  return false;
}

/** jsdom has no canvas and no fetch: give it a stand-in context and Node's fetch. */
function prepare(w, base, counts) {
  w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
    get: (_, k) => (k === "fillRect" ? () => { counts.fillRect++; } : () => {}),
    set: () => true,
  });
  w.fetch = (url, opts) => fetch(new URL(String(url), base), opts);
  w.TextEncoder ??= TextEncoder;
  w.TextDecoder ??= TextDecoder;
}

const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), "--port", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
let errText = "";
server.stderr.on("data", d => { errText += d; });
try {
  const port = await new Promise((ok, bad) => {
    let out = "";
    const t = setTimeout(() => bad(new Error("server did not start: " + out + errText)), 60000);
    server.stdout.on("data", d => { out += d; const m = /LISTENING (\d+)/.exec(out); if (m) { clearTimeout(t); ok(+m[1]); } });
    server.on("exit", code => bad(new Error("server exited " + code + ": " + errText)));
  });
  const base = `http://127.0.0.1:${port}/`;
  check("the server sends the page in docs", (await (await fetch(base)).text()) === readFileSync(join(root, "docs", "index.html"), "utf8"));
  check("the server sends the game code in docs", (await (await fetch(base + "game.js")).text()) === readFileSync(join(root, "docs", "game.js"), "utf8"));
  const dep = await (await fetch(base + "deployment.json")).json();
  check("the contract is deployed", /^0x[0-9a-fA-F]{40}$/.test(dep.address), dep.address);
  const node = new ethers.JsonRpcProvider(base + "rpc", 31337, { staticNetwork: true });
  check("the chain answers on /rpc", (await node.send("eth_chainId", [])) === "0x7a69");
  const onChain = new ethers.Contract(dep.address, dep.abi, node);

  const counts = { fillRect: 0 };
  const dom = await JSDOM.fromURL(base, { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, beforeParse: w => prepare(w, base, counts) });
  const w = dom.window, d = w.document;
  const mode = await until(() => d.getElementById("mode").textContent === "live, local chain", 20000);
  check("the page connects to the chain", mode, d.getElementById("mode").textContent);
  check("the page lists four players", d.querySelectorAll("#player option").length === 4);

  // The bot plays one game.
  d.getElementById("bot").click();
  const botDone = await until(() => w.proofOfScore.game.over && !d.getElementById("send").disabled, 90000);
  const botScore = w.proofOfScore.game.score, botTicks = w.proofOfScore.dirs.length;
  check("the bot plays a game to the end in the page", botDone && botScore > 0, `score ${botScore} in ${botTicks} ticks`);
  check("the page draws the board", counts.fillRect > botTicks * 3, counts.fillRect + " rectangles");

  d.getElementById("cheat").click();
  const refused = await until(() => /refused: WrongScore/.test(d.querySelector("#log li")?.textContent || ""), 20000);
  check("claiming 5 more is refused by the contract", refused, d.querySelector("#log li")?.textContent);
  check("the send button still works after a refusal", !d.getElementById("send").disabled);

  d.getElementById("send").click();
  const accepted = await until(() => /accepted/.test(d.querySelector("#log li")?.textContent || ""), 20000);
  check("the real score is accepted", accepted, d.querySelector("#log li")?.textContent);
  const table = await onChain.leaderboard();
  check("the contract's table holds the bot's score", table.length === 1 && Number(table[0].score) === botScore && Number(table[0].ticks) === botTicks);
  check("the page's table shows it", d.querySelector("#table tr td:nth-child(3)")?.textContent === botScore.toLocaleString("en-US"));
  check("the buttons are off once a game is sent", d.getElementById("send").disabled && d.getElementById("cheat").disabled);

  // A person steers with the keyboard: up until the wall.
  d.getElementById("player").value = "2";
  d.getElementById("new").click();
  // the new game has started once its move list is short again and the snake is alive
  await until(() => !w.proofOfScore.game.over && w.proofOfScore.dirs.length > 0 && w.proofOfScore.dirs.length < 4, 20000, 10);
  d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  const wall = await until(() => w.proofOfScore.game.over, 20000);
  check("steering up with the arrow key runs into the wall", wall && w.proofOfScore.game.heading === 0 && Math.floor(w.proofOfScore.game.head / 16) === 0, `${w.proofOfScore.dirs.length} ticks`);
  d.getElementById("send").click();
  await until(() => /accepted/.test(d.querySelector("#log li")?.textContent || "") && d.querySelectorAll("#table tr").length === 2, 20000);
  const t2 = await onChain.leaderboard();
  check("the keyboard game is on the contract's table second", t2.length === 2 && Number(t2[1].score) === w.proofOfScore.game.score && t2[0].player !== t2[1].player);
  w.close();
} catch (e) {
  check("live checks ran", false, e.message);
} finally {
  server.kill("SIGTERM");
  const code = await new Promise(r => { server.on("exit", c => r(c)); setTimeout(() => { server.kill("SIGKILL"); r("killed"); }, 15000); });
  check("the server stops on SIGTERM", code === 0, "exit " + code);
}

// Playback, as on a static site.
const rec = JSON.parse(readFileSync(join(root, "docs", "recording.json"), "utf8"));
const pc = { fillRect: 0 };
const play = new JSDOM(readFileSync(join(root, "docs", "index.html"), "utf8"), {
  url: "http://localhost/index.html?play", runScripts: "outside-only", pretendToBeVisual: true,
});
prepare(play.window, "http://localhost/", pc);
play.window.fetch = async u => (String(u).endsWith("recording.json") ? { ok: true, json: async () => JSON.parse(JSON.stringify(rec)) } : { ok: false, status: 404 });
play.window.eval(readFileSync(join(root, "docs", "game.js"), "utf8"));
for (const s of play.window.document.querySelectorAll("script:not([src])")) play.window.eval(s.textContent);
const pd = play.window.document;
await until(() => pd.getElementById("mode").textContent === "recording", 5000);
check("the page plays the recording when there is no chain", pd.getElementById("mode").textContent === "recording");
const v = play.window.proofOfScore.verifyAll();
check("the page's replay matches the contract for every recorded game", v.length === rec.games.length && v.every(x => x.match), `${v.filter(x => x.match).length} of ${v.length}`);
check("the recorded table and refusals are shown", pd.querySelectorAll("#table tr").length === rec.leaderboard.length && pd.querySelectorAll("#log li.bad").length === 4);
const shortest = rec.games.reduce((bi, r, i) => (r.ticks < rec.games[bi].ticks ? i : bi), 0);
play.window.proofOfScore.watch(shortest);
const matched = await until(() => /They match\./.test(pd.getElementById("status").textContent), 60000, 200);
check("watching a recorded game ends with the two scores matching", matched, pd.getElementById("status").textContent);
play.window.close();

mkdirSync(join(root, "results"), { recursive: true });
writeFileSync(join(root, "results", "check.json"), JSON.stringify({ when: new Date().toISOString(), passed: results.length - failed, failed, results }, null, 2) + "\n");
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
