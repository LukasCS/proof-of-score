// Plays games with the bot on a fresh local chain, sends them to the contract (plus a few
// attempts the contract must refuse) and writes:
//   docs/recording.json  what the page plays back without a chain
//   results/gas.json     gas used, measured on this chain
import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import G from "../lib/game.mjs";
import { startChain, newGame, revertName } from "../lib/chain.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GAMES = Number(process.argv[2] || 12);

const c = await startChain();
const players = await Promise.all([1, 2, 3, 4].map(i => c.provider.getSigner(i)));
const games = [], log = [], gas = { deploy: c.deployGas, newGame: [], submit: [] };

async function refused(promise, text) {
  try { await (await promise).wait(); } catch (e) { const name = revertName(c.contract, e); log.push({ text: `${text}, refused: ${name}`, ok: false }); return name; }
  throw new Error("expected a refusal: " + text);
}

for (let i = 0; i < GAMES; i++) {
  const p = players[i % 4], who = await p.getAddress();
  const { gameId, seed, gasUsed } = await newGame(c.contract, p);
  gas.newGame.push(gasUsed);
  const b = G.botGame(seed);
  const bytes = G.pack(b.dirs);
  if (i === 1) await refused(c.contract.connect(p).submit(gameId, bytes, b.dirs.length, b.score + 5), `Game ${gameId}: claimed ${b.score + 5} for a game that scored ${b.score}`);
  if (i === 2) await refused(c.contract.connect(players[(i + 1) % 4]).submit(gameId, bytes, b.dirs.length, b.score), `Game ${gameId}: another player sent its moves`);
  if (i === 3) { const more = [...b.dirs, 1, 1]; await refused(c.contract.connect(p).submit(gameId, G.pack(more), more.length, b.score), `Game ${gameId}: two moves added after the snake died`); }
  const rc = await (await c.contract.connect(p).submit(gameId, bytes, b.dirs.length, b.score)).wait();
  const ev = rc.logs.map(l => c.contract.interface.parseLog(l)).find(e => e.name === "ScoreAccepted");
  const rank = Number(ev.args.rank);
  gas.submit.push({ ticks: b.dirs.length, score: b.score, gas: Number(rc.gasUsed) });
  log.push({ text: `Game ${gameId}: score ${b.score} in ${b.dirs.length.toLocaleString("en-US")} ticks accepted${rank ? `, place ${rank}` : ", not in the top 10"}. Gas ${Number(rc.gasUsed).toLocaleString("en-US")}.`, ok: true });
  games.push({ gameId: Number(gameId), player: who, seed: seed.toString(), ticks: b.dirs.length, moves: G.toHex(bytes), score: b.score, rank, gasUsed: Number(rc.gasUsed), tx: rc.hash });
  if (i === 4) await refused(c.contract.connect(p).submit(gameId, bytes, b.dirs.length, b.score), `Game ${gameId}: sent a second time`);
}

// The longest game the contract takes: 4,096 ticks going round a small square.
const p = players[0];
const loop = await newGame(c.contract, p);
const dirs = Array.from({ length: 4096 }, (_, i) => [2, 3, 0, 1][i % 4]);
const js = G.replay(loop.seed, G.pack(dirs), 4096);
const loopRc = await (await c.contract.connect(p).submit(loop.gameId, G.pack(dirs), 4096, js.score)).wait();
gas.maxTicksSubmit = { ticks: 4096, gas: Number(loopRc.gasUsed) };
gas.maxTicksReplayCall = Number(await c.contract.replay.estimateGas(loop.seed, G.pack(dirs), 4096));

// gas = a + b * ticks, least squares over the bot games
const xs = gas.submit.map(s => s.ticks), ys = gas.submit.map(s => s.gas), n = xs.length;
const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
gas.fit = { gasPerTick: Math.round(slope), fixed: Math.round(my - slope * mx) };

const table = (await c.contract.leaderboard()).map(r => ({ player: r.player, score: Number(r.score), ticks: Number(r.ticks), gameId: Number(r.gameId) }));
mkdirSync(join(root, "docs"), { recursive: true });
mkdirSync(join(root, "results"), { recursive: true });
writeFileSync(join(root, "docs", "recording.json"), JSON.stringify({
  compiler: c.artifact.compiler, chainId: 31337, contract: c.address, accounts: c.accounts,
  games, log, leaderboard: table,
}, null, 1) + "\n");
writeFileSync(join(root, "results", "gas.json"), JSON.stringify({ compiler: c.artifact.compiler, evmVersion: c.artifact.evmVersion, deployedBytes: c.artifact.deployedBytes, ...gas }, null, 2) + "\n");
console.log(JSON.stringify({ games: games.length, refused: log.filter(l => !l.ok).length, fit: gas.fit, maxTicksSubmit: gas.maxTicksSubmit, maxTicksReplayCall: gas.maxTicksReplayCall, scores: games.map(g => g.score) }));
process.exit(0);
