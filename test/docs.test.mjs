import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import G from "../lib/game.mjs";

const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("the page in docs is the page the server sends", () => {
  assert.equal(read("docs/index.html"), read("web/index.html"));
  assert.equal(read("docs/game.js"), read("web/game.js"));
});

test("every recorded game replays in the page's code to the score the contract gave", () => {
  const rec = JSON.parse(read("docs/recording.json"));
  assert.ok(rec.games.length >= 10);
  for (const r of rec.games) {
    const js = G.replay(BigInt(r.seed), G.fromHex(r.moves), r.ticks);
    assert.equal(js.score, r.score, "game " + r.gameId);
  }
});
