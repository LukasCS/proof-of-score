# Proof of Score

A high-score table kept by a Solidity contract on a local test chain. The contract does not trust the score a player sends. It plays the whole game again from the game's seed and the player's moves, and only keeps the score its own replay gives.

No real network and no real money: everything runs on a local Hardhat chain inside one Node process, with its built-in test accounts.

## How it works

1. A player calls `newGame()`. The contract stores a game number and a 64-bit seed for that player.
2. The player plays snake in the page. The seed decides where each piece of food appears.
3. The player calls `submit(gameId, moves, ticks, claimedScore)`. `moves` holds one direction per tick, two bits each, four ticks per byte.
4. The contract replays the game in `replay()` and refuses the send when:
   - the replay gives another score (`WrongScore`),
   - the game belongs to another player (`NotYourGame`) or was already sent (`AlreadySubmitted`),
   - there are moves after the snake died (`MovesAfterEnd`),
   - the move count does not fit the bytes sent, or is over 4,096 (`BadMoveCount`).
5. An accepted score goes into the top 10 (best first; equal scores keep the order they arrived in) and into the player's best score.

The page runs the same game in JavaScript (`web/game.js`). The tests check that the page's game and the contract's replay agree on 300 random games and 15 bot games.

The game: a 16 x 16 board, the snake starts three long in the middle heading right, turning straight back is ignored, the head may move into the cell the tail just left, and the score is the food eaten. Food is placed with xorshift64* from the seed; when the chosen cell is taken, the next free cell is used. The board is one 256-bit number in the contract, one bit per cell.

What the contract proves is that the score comes from a valid game with that seed. It does not prove that a person played it: the seed is known when the game starts, so a program can play too (the page has a bot).

## Run it

Needs Node 22 (tested with 22.23).

```
npm ci
npm start
```

Then open http://127.0.0.1:8053/. Press "New game" and steer with the arrow keys or WASD, or press "Let the bot play". "Claim 5 more" sends the same moves with a higher score, so you can see the contract refuse it. The server listens on 127.0.0.1 only, because the local chain's test accounts are unlocked.

`docs/index.html` is the same page. Opened without the server (for example from GitHub Pages) it plays back `docs/recording.json`: 12 bot games and 4 refused sends recorded on a local chain, and it replays each game in the page to show it gives the score the contract accepted.

## Measured gas

On the local Hardhat chain (Cancun rules), contract compiled with solc 0.9.0 through the IR pipeline with the optimizer on (200 runs). From `npm run record` (`results/gas.json`), run on a laptop on 2026-12-11 with Node 22.24 in Docker.

| What | Gas |
|---|---:|
| Deploy (3,528 bytes of code) | 816,064 |
| `newGame()` | 50,920 (68,020 for the first game) |
| `submit()` for 12 bot games of 497 to 1,582 ticks (scores 42 to 78) | 762,677 to 2,266,880 |
| `submit()`, straight-line fit over those 12 games | about 1,384 per tick + 76,563 |
| `submit()` for the longest game allowed (4,096 ticks) | 5,561,642 |

The seeds come from the chain (`block.prevrandao` and the last block hash), so every `npm run record` plays different games: the per-game figures change from run to run, the deploy, `newGame()` and 4,096-tick figures do not. The first recording, made on the build machine, had games of 777 to 2,107 ticks and about 1,410 gas per tick.

Gas here is only a measure of work: nothing is paid on a local chain.

## Checks

- `npm test` runs 20 tests (`node --test`): the game's rules; the page's game and the contract agree on 315 games; honest scores are accepted; wrong scores (higher and lower), another player's game, a second send, an unknown game, moves after death and wrong move counts are refused; every game gets its own seed; a 4,096-tick game is accepted; the table keeps the 10 best in the right order; every recorded game replays to the score the contract gave; the page in `docs/` is the page the server sends.
- `npm run check` starts the server and drives the page without a browser (jsdom), making 21 checks: the bot plays a game in the page, "Claim 5 more" is refused with `WrongScore`, the real score is accepted and shows in the contract's table and the page's table, a game steered with the arrow key reaches the wall and is accepted, and the recorded page replays all 12 games to the contract's scores.

- `python tools/see_it_run.py` (Docker, Playwright, Chrome): both of the above with Node 22 in Docker, then the page in real Chrome against the server in Docker: the bot plays a game, "Claim 5 more" is refused with `WrongScore`, the real score is accepted and shown, and a game steered with a real arrow key press is accepted. Then the recording page with no chain: 12 of 12 games replay to the contract's scores. 12 of 12 on 2026-12-11.

Tested with Node 22 on Linux. Run directly on Windows with Node 26, `npm test` passed but `npm run check` failed 4 of 12 checks (the jsdom page did not reach the chain, and Windows has no SIGTERM); that was not looked into further.

![The live page in Chrome after the bot's game: the refused claim and the accepted score](docs/live.png)

## Files

- `contracts/ProofOfScore.sol`: the contract.
- `web/game.js`: the same game in JavaScript, and the bot.
- `web/index.html`: the page (copied to `docs/`).
- `scripts/compile.mjs`: compiles the contract with solc-js; no compiler download.
- `scripts/serve.mjs`: local chain, deployment and the page's server.
- `scripts/record.mjs`: plays and sends the recorded games and measures gas.
- `scripts/check.mjs`: the headless check.

## License

MIT
