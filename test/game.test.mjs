import { test } from "node:test";
import assert from "node:assert/strict";
import G from "../lib/game.mjs";

const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;

test("the snake starts in the middle, three long, heading right", () => {
  const g = new G.Snake(1n);
  assert.deepEqual(g.body, [134, 135, 136]);
  assert.equal(g.heading, RIGHT);
  assert.ok(!g.occupied[g.food], "food is never placed on the snake");
});

test("hitting the wall ends the game on that tick", () => {
  const g = new G.Snake(3n);
  let t = 0;
  while (g.step(UP)) t++;
  assert.equal(g.over, true);
  assert.equal(g.endedAt, t + 1);
  assert.equal(g.head % 16, 8);
});

test("turning straight back is ignored", () => {
  const g = new G.Snake(5n);
  g.step(LEFT);
  assert.equal(g.heading, RIGHT);
  assert.equal(g.over, false);
});

test("the head may move into the cell the tail just left", () => {
  const g = new G.Snake(7n);
  g.food = 0; // keep the food away from the loop
  for (let i = 0; i < 40; i++) assert.ok(g.step([DOWN, LEFT, UP, RIGHT][i % 4]), "tick " + i);
  assert.equal(g.body.length, 3);
});

test("running into its own body ends the game", () => {
  const g = new G.Snake(9n);
  g.body = [102, 118, 134, 135, 136, 137, 138]; // a snake long enough to bite itself
  g.occupied.fill(0);
  for (const c of g.body) g.occupied[c] = 1;
  g.food = 0;
  g.step(UP); g.step(LEFT); g.step(DOWN);
  assert.equal(g.over, true);
});

test("eating makes the snake one longer and places new food on a free cell", () => {
  for (let s = 1n; s < 40n; s++) {
    const r = G.botGame(s * 104729n + 3n, 600);
    const g = new G.Snake(s * 104729n + 3n);
    for (const d of r.dirs) { const before = g.score; const len = g.body.length; g.step(d);
      if (g.over) break;
      assert.equal(g.body.length, len + (g.score - before));
      assert.ok(!g.occupied[g.food]); }
    assert.equal(g.score, r.score);
  }
});

test("pack and unpack give back the same moves", () => {
  const dirs = Array.from({ length: 1001 }, (_, i) => (i * 7 + 3) % 4);
  const bytes = G.pack(dirs);
  assert.equal(bytes.length, 251);
  assert.deepEqual(G.unpack(bytes, dirs.length), dirs);
  assert.deepEqual(G.fromHex(G.toHex(bytes)), bytes);
});

test("replay refuses a wrong move count", () => {
  assert.throws(() => G.replay(1n, new Uint8Array(2), 9), /BadMoveCount/);
  assert.throws(() => G.replay(1n, new Uint8Array(0), 0), /BadMoveCount/);
  assert.throws(() => G.replay(1n, new Uint8Array(1025), 4097), /BadMoveCount/);
});

test("the same seed and moves always give the same game", () => {
  for (let s = 1n; s <= 20n; s++) {
    const a = G.botGame(s), b = G.botGame(s);
    assert.deepEqual(a, b);
    assert.deepEqual(G.replay(s, G.pack(a.dirs), a.dirs.length), { score: a.score, over: a.over, endedAt: a.endedAt });
  }
});
