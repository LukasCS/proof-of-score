import { test, before } from "node:test";
import assert from "node:assert/strict";
import G from "../lib/game.mjs";
import { startChain, newGame, revertName } from "../lib/chain.mjs";

let c, players;
before(async () => {
  c = await startChain();
  players = await Promise.all([1, 2, 3, 4].map(i => c.provider.getSigner(i)));
});

/** A game cut off just after the snake eats its `score`-th food (still alive). */
function gameWithScore(seed, score) {
  const full = G.botGame(seed);
  assert.ok(full.score >= score, `bot only reached ${full.score}`);
  const g = new G.Snake(seed);
  const dirs = [];
  for (const d of full.dirs) { if (g.score === score && dirs.length) break; dirs.push(d); g.step(d); }
  return dirs;
}

async function expectRevert(promise, name) {
  try { await (await promise).wait(); } catch (e) { assert.equal(revertName(c.contract, e), name); return; }
  assert.fail("expected " + name);
}

test("the contract and the page's game agree on 300 random games and 15 bot games", async () => {
  let x = 0x1234567n;
  const rnd = () => { x = (x * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return Number(x >> 33n); };
  for (let i = 0; i < 300; i++) {
    const seed = BigInt(rnd()) * 4294967296n + BigInt(rnd()) | 1n;
    const ticks = 1 + (rnd() % 400);
    const dirs = Array.from({ length: ticks }, () => rnd() % 4);
    const bytes = G.pack(dirs);
    const js = G.replay(seed, bytes, ticks);
    const [score, over, endedAt] = await c.contract.replay(seed, bytes, ticks);
    assert.deepEqual({ score: Number(score), over, endedAt: Number(endedAt) }, js, `game ${i}`);
  }
  for (let s = 1n; s <= 15n; s++) {
    const b = G.botGame(s * 7919n);
    const [score, over, endedAt] = await c.contract.replay(s * 7919n, G.pack(b.dirs), b.dirs.length);
    assert.deepEqual([Number(score), over, Number(endedAt)], [b.score, b.over, b.endedAt]);
    assert.ok(b.score > 20, "bot games are long enough to matter");
  }
});

test("an honest score is accepted and kept", async () => {
  const p = players[0];
  const { gameId, seed } = await newGame(c.contract, p);
  const b = G.botGame(seed);
  const tx = await c.contract.connect(p).submit(gameId, G.pack(b.dirs), b.dirs.length, b.score);
  const rc = await tx.wait();
  const ev = rc.logs.map(l => c.contract.interface.parseLog(l)).find(e => e.name === "ScoreAccepted");
  assert.equal(Number(ev.args.score), b.score);
  assert.equal(Number(await c.contract.best(await p.getAddress())), b.score);
  assert.equal((await c.contract.games(gameId)).submitted, true);
});

test("a wrong score is refused, higher or lower", async () => {
  const p = players[1];
  const { gameId, seed } = await newGame(c.contract, p);
  const b = G.botGame(seed);
  await expectRevert(c.contract.connect(p).submit(gameId, G.pack(b.dirs), b.dirs.length, b.score + 1), "WrongScore");
  await expectRevert(c.contract.connect(p).submit(gameId, G.pack(b.dirs), b.dirs.length, b.score - 1), "WrongScore");
  assert.equal((await c.contract.games(gameId)).submitted, false);
});

test("moves for another player's game, a second send, or an unknown game are refused", async () => {
  const [a, b] = players;
  const { gameId, seed } = await newGame(c.contract, a);
  const g = G.botGame(seed);
  const bytes = G.pack(g.dirs);
  await expectRevert(c.contract.connect(b).submit(gameId, bytes, g.dirs.length, g.score), "NotYourGame");
  await (await c.contract.connect(a).submit(gameId, bytes, g.dirs.length, g.score)).wait();
  await expectRevert(c.contract.connect(a).submit(gameId, bytes, g.dirs.length, g.score), "AlreadySubmitted");
  await expectRevert(c.contract.connect(a).submit(999999n, bytes, g.dirs.length, g.score), "NoSuchGame");
});

test("moves after the game ended are refused", async () => {
  const p = players[2];
  const { gameId, seed } = await newGame(c.contract, p);
  const g = G.botGame(seed);
  assert.ok(g.over);
  const dirs = [...g.dirs, 0, 0, 0];
  await expectRevert(c.contract.connect(p).submit(gameId, G.pack(dirs), dirs.length, g.score), "MovesAfterEnd");
});

test("a wrong move count is refused", async () => {
  const p = players[2];
  const { gameId } = await newGame(c.contract, p);
  await expectRevert(c.contract.connect(p).submit(gameId, new Uint8Array(3), 20, 0), "BadMoveCount");
  await expectRevert(c.contract.connect(p).submit(gameId, new Uint8Array(0), 0, 0), "BadMoveCount");
  await expectRevert(c.contract.connect(p).submit(gameId, new Uint8Array(1025), 4097, 0), "BadMoveCount");
});

test("every game gets its own seed", async () => {
  const seeds = new Set();
  for (let i = 0; i < 20; i++) seeds.add((await newGame(c.contract, players[i % 4])).seed);
  assert.equal(seeds.size, 20);
});

test("a game that never ends can use all 4,096 ticks", async () => {
  const p = players[3];
  const { gameId, seed } = await newGame(c.contract, p);
  const dirs = Array.from({ length: 4096 }, (_, i) => [2, 3, 0, 1][i % 4]); // a small square, over and over
  const js = G.replay(seed, G.pack(dirs), 4096);
  assert.equal(js.over, false);
  const rc = await (await c.contract.connect(p).submit(gameId, G.pack(dirs), 4096, js.score)).wait();
  assert.equal(rc.status, 1);
});

test("the table keeps the 10 best, best first, equal scores in the order they came", async () => {
  // a fresh contract so earlier tests don't fill the table
  const fresh = await startChain();
  const ps = await Promise.all([1, 2, 3, 4].map(i => fresh.provider.getSigner(i)));
  const scores = [5, 9, 3, 9, 12, 1, 7, 7, 15, 2, 4, 11];
  const sent = [];
  for (let i = 0; i < scores.length; i++) {
    const p = ps[i % 4];
    const { gameId, seed } = await newGame(fresh.contract, p);
    const dirs = gameWithScore(seed, scores[i]);
    const js = G.replay(seed, G.pack(dirs), dirs.length);
    assert.equal(js.score, scores[i]);
    await (await fresh.contract.connect(p).submit(gameId, G.pack(dirs), dirs.length, js.score)).wait();
    sent.push({ gameId, score: scores[i] });
  }
  const table = await fresh.contract.leaderboard();
  assert.equal(table.length, 10);
  const want = sent.map((s, i) => ({ ...s, i })).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 10);
  assert.deepEqual(table.map(e => [Number(e.score), e.gameId]), want.map(s => [s.score, s.gameId]));
});
