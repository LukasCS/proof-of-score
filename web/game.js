// The snake game, played exactly as the contract replays it.
// A classic script (no modules) so the page, jsdom and Node can all load it.
// It sets globalThis.SnakeGame.
(function () {
  "use strict";
  const SIZE = 16;
  const MAX_TICKS = 4096;
  const M64 = (1n << 64n) - 1n;
  const DX = [0, 1, 0, -1];
  const DY = [-1, 0, 1, 0];

  /** xorshift64*, as in the contract. Returns [cell before probing, new state]. */
  function nextFood(x) {
    x ^= x >> 12n;
    x = (x ^ (x << 25n)) & M64;
    x ^= x >> 27n;
    const r = (x * 0x2545F4914F6CDD1Dn) & M64;
    return [Number((r >> 32n) & 255n), x];
  }

  class Snake {
    constructor(seed) {
      this.rng = BigInt.asUintN(64, BigInt(seed));
      this.body = [8 * SIZE + 6, 8 * SIZE + 7, 8 * SIZE + 8]; // tail first, head last
      this.occupied = new Uint8Array(SIZE * SIZE);
      for (const c of this.body) this.occupied[c] = 1;
      this.heading = 1;
      this.score = 0;
      this.over = false;
      this.endedAt = 0;
      this.tick = 0;
      this.placeFood();
    }
    placeFood() {
      let cell;
      [cell, this.rng] = nextFood(this.rng);
      while (this.occupied[cell]) cell = (cell + 1) & 255;
      this.food = cell;
    }
    get head() { return this.body[this.body.length - 1]; }
    /** One tick with direction d (0 up, 1 right, 2 down, 3 left). Returns false once the game is over. */
    step(d) {
      if (this.over) return false;
      this.tick++;
      if (d !== ((this.heading + 2) & 3)) this.heading = d;
      const x = this.head % SIZE, y = Math.floor(this.head / SIZE);
      const nx = x + DX[this.heading], ny = y + DY[this.heading];
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) return this.end();
      const next = ny * SIZE + nx;
      const eat = next === this.food;
      if (!eat) this.occupied[this.body.shift()] = 0;
      if (this.occupied[next]) return this.end();
      this.occupied[next] = 1;
      this.body.push(next);
      if (eat) {
        this.score++;
        if (this.body.length === SIZE * SIZE) return this.end();
        this.placeFood();
      }
      return true;
    }
    end() { this.over = true; this.endedAt = this.tick; return false; }
  }

  /** Packs directions, two bits each, four to a byte, lowest bits first. */
  function pack(dirs) {
    const out = new Uint8Array(Math.ceil(dirs.length / 4));
    dirs.forEach((d, i) => { out[i >> 2] |= (d & 3) << ((i & 3) * 2); });
    return out;
  }
  function unpack(bytes, ticks) {
    const dirs = [];
    for (let i = 0; i < ticks; i++) dirs.push((bytes[i >> 2] >> ((i & 3) * 2)) & 3);
    return dirs;
  }

  /** Replays a game like the contract's replay(). Throws on a wrong move count. */
  function replay(seed, bytes, ticks) {
    if (!(ticks > 0 && ticks <= MAX_TICKS) || bytes.length !== Math.floor((ticks + 3) / 4)) {
      throw new Error(`BadMoveCount(${ticks}, ${bytes.length})`);
    }
    const g = new Snake(seed);
    for (const d of unpack(bytes, ticks)) if (!g.step(d)) break;
    return { score: g.score, over: g.over, endedAt: g.endedAt };
  }

  /** Cells reachable from `from` without crossing the snake. */
  function room(g, from) {
    const seen = new Uint8Array(SIZE * SIZE), stack = [from];
    seen[from] = 1;
    let n = 0;
    while (stack.length) {
      const c = stack.pop(); n++;
      const x = c % SIZE, y = (c / SIZE) | 0;
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], ny = y + DY[d];
        if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
        const nc = ny * SIZE + nx;
        if (!seen[nc] && !g.occupied[nc]) { seen[nc] = 1; stack.push(nc); }
      }
    }
    return n;
  }

  /** A simple player: the shortest way to the food when it leaves enough room, otherwise the move with the most room. */
  function botMove(g) {
    const head = g.head, tail = g.body[0];
    const prev = new Int16Array(SIZE * SIZE).fill(-1);
    const first = new Int8Array(SIZE * SIZE).fill(-1);
    const queue = [head];
    prev[head] = head;
    while (queue.length) {
      const c = queue.shift();
      if (c === g.food) break;
      const x = c % SIZE, y = (c / SIZE) | 0;
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], ny = y + DY[d];
        if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
        const nc = ny * SIZE + nx;
        if (prev[nc] !== -1 || (g.occupied[nc] && nc !== tail)) continue;
        prev[nc] = c;
        first[nc] = c === head ? d : first[c];
        queue.push(nc);
      }
    }
    const options = [];
    for (let d = 0; d < 4; d++) {
      if (d === ((g.heading + 2) & 3)) continue;
      const x = head % SIZE + DX[d], y = ((head / SIZE) | 0) + DY[d];
      if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
      const c = y * SIZE + x;
      if (g.occupied[c] && c !== tail) continue;
      g.occupied[tail] = 0;
      const r = room(g, c);
      g.occupied[tail] = 1;
      options.push({ d, r });
    }
    if (!options.length) return g.heading;
    const toFood = prev[g.food] !== -1 ? first[g.food] : -1;
    const best = options.reduce((a, b) => (b.r > a.r ? b : a));
    const pick = options.find(o => o.d === toFood);
    if (pick && pick.r >= g.body.length + 2) return pick.d;
    return best.d;
  }

  /** Plays a whole game with the bot. Returns the directions and the result. */
  function botGame(seed, maxTicks = MAX_TICKS) {
    const g = new Snake(seed), dirs = [];
    while (!g.over && dirs.length < maxTicks) { const d = botMove(g); dirs.push(d); g.step(d); }
    return { dirs, score: g.score, over: g.over, endedAt: g.endedAt };
  }

  const toHex = bytes => "0x" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  const fromHex = hex => Uint8Array.from((hex.replace(/^0x/, "").match(/../g) || []).map(h => parseInt(h, 16)));

  globalThis.SnakeGame = { SIZE, MAX_TICKS, Snake, pack, unpack, replay, botMove, botGame, toHex, fromHex };
})();
