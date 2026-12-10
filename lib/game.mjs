// Loads web/game.js (a classic browser script) for use in Node.
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { fileURLToPath } from "node:url";

runInThisContext(readFileSync(fileURLToPath(new URL("../web/game.js", import.meta.url)), "utf8"), { filename: "web/game.js" });
export default globalThis.SnakeGame;
