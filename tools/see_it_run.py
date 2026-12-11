"""Checks everything a visitor is told, against the real thing.

    python tools/see_it_run.py                                            see below
    python tools/see_it_run.py https://lukascs.github.io/proof-of-score/  only the published page (recording)

1. In Docker (node:22-bookworm-slim, the Node the README names) on a copy of the project: npm ci, npm test
   (20 tests) and npm run check (21 checks in jsdom). results/check.json is copied back.
2. The live page in Chrome: the server (local Hardhat chain, contract deployed) runs in Docker. It listens on
   127.0.0.1 inside the container only, so a small forwarder in the same container passes 127.0.0.1:18053 on this
   computer to it. The bot plays a game, "Claim 5 more" is refused by the contract with WrongScore, the real
   score is accepted and shows in the table, and a game steered with real arrow key presses is accepted too.
3. The recording page in Chrome (docs/ served as a static site, no chain): every recorded game replays in the
   page to the score the contract gave, and watching one ends with "They match."

Needs Docker, Playwright and an installed Chrome. Exit code 1 when a check fails.
"""
import functools
import http.server
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
NODE = "node:22-bookworm-slim"
LIVE = "proofofscore-see-it-run"
COPY = "mkdir /w && cd /src && tar --exclude=node_modules -cf - . | tar -xf - -C /w && cd /w && npm ci --no-audit --no-fund >/dev/null 2>&1"
FORWARD = ("const net = require('net'); net.createServer(c => { const s = net.connect(8053, '127.0.0.1');"
           " c.pipe(s).pipe(c); c.on('error', () => s.destroy()); s.on('error', () => c.destroy()); }).listen(18053, '0.0.0.0')")
results = []


def check(name, good, detail=""):
    results.append(bool(good))
    print(("ok   " if good else "FAIL ") + name, detail, flush=True)


def docker_checks():
    out = tempfile.mkdtemp(prefix="proofofscore-")
    try:
        script = COPY + "; npm test 2>&1 | grep -E '^# (pass|fail)'; npm run check > /tmp/check.txt 2>&1; echo \"check exit $?\"; cat /tmp/check.txt; cp results/check.json /out/"
        ran = subprocess.run(["docker", "run", "--rm", "--cpus=4", "-v", f"{ROOT}:/src:ro", "-v", f"{out}:/out", NODE, "bash", "-c", script],
                             capture_output=True, timeout=1200)
        said = ran.stdout.decode("utf-8", "replace")
        passed = re.search(r"# pass (\d+)", said)
        check("npm test with Node 22 passes", passed and "# fail 0" in said, f"{passed.group(1)} tests" if passed else said[-800:])
        total = re.search(r"(\d+) of (\d+) checks passed", said)
        check("npm run check (the page in jsdom against the chain) passes", "check exit 0" in said and total and total.group(1) == total.group(2),
              total.group(0) if total else said[-1500:])
        if (pathlib.Path(out) / "check.json").exists():
            shutil.copy(pathlib.Path(out) / "check.json", ROOT / "results" / "check.json")
    finally:
        shutil.rmtree(out, ignore_errors=True)


def first_log(page):
    return page.locator("#log li").first.text_content() or ""


def live(page):
    subprocess.run(["docker", "rm", "-f", LIVE], capture_output=True, timeout=60)
    script = COPY + f" && (node -e \"{FORWARD}\" &) && exec node scripts/serve.mjs --port 8053"
    started = subprocess.run(["docker", "run", "-d", "--name", LIVE, "-p", "127.0.0.1:18053:18053", "-v", f"{ROOT}:/src:ro", NODE, "bash", "-c", script],
                             capture_output=True, timeout=300)
    if started.returncode:
        check("the server starts in Docker", False, started.stderr.decode(errors="replace")[-300:])
        return
    try:
        up = False
        for _ in range(300):
            try:
                up = b"<canvas" in urllib.request.urlopen("http://127.0.0.1:18053/", timeout=2).read()
                break
            except OSError:
                time.sleep(1)
        check("the server starts in Docker: local chain, contract deployed, page served", up)
        if not up:
            print(subprocess.run(["docker", "logs", LIVE], capture_output=True, timeout=60).stdout.decode(errors="replace")[-1500:])
            return
        problems = []
        page.on("pageerror", lambda e: problems.append(str(e)))
        page.goto("http://127.0.0.1:18053/")
        page.wait_for_function("document.getElementById('mode').textContent.startsWith('live')", timeout=30000)
        page.wait_for_function("document.querySelectorAll('#player option').length > 0", timeout=30000)
        check("the page connects to the chain and lists the test players", page.text_content("#mode").startswith("live"),
              f"{page.locator('#player option').count()} players")
        page.click("#bot")
        page.wait_for_function("window.proofOfScore.game && window.proofOfScore.game.over && !document.getElementById('send').disabled", timeout=120000)
        score = page.evaluate("window.proofOfScore.game.score")
        ticks = page.evaluate("window.proofOfScore.dirs.length")
        check("the bot plays a game to the end in Chrome", score > 0, f"score {score} in {ticks} ticks")
        page.click("#cheat")
        page.wait_for_function("/refused/.test(document.querySelector('#log li')?.textContent || '')", timeout=30000)
        check("claiming 5 more is refused by the contract", "WrongScore" in first_log(page), first_log(page))
        page.click("#send")
        page.wait_for_function("/accepted/.test(document.querySelector('#log li')?.textContent || '')", timeout=30000)
        shown = page.text_content("#table tr td:nth-child(3)")
        check("the real score is accepted and shows in the table", shown == f"{score:,}", first_log(page))
        page.screenshot(path=ROOT / "docs" / "live.png")
        page.click("#new")
        page.wait_for_function("window.proofOfScore.dirs.length > 0 && !window.proofOfScore.game.over", timeout=30000)
        page.keyboard.press("ArrowUp")
        page.wait_for_function("window.proofOfScore.game.over && !document.getElementById('send').disabled", timeout=30000)
        page.click("#send")
        page.wait_for_function("/accepted/.test(document.querySelector('#log li')?.textContent || '') && document.querySelectorAll('#table tr').length === 2", timeout=30000)
        check("a game steered with a real arrow key press runs into the wall and is accepted", True, first_log(page))
        check("no script errors on the live page", not problems, "; ".join(problems))
    finally:
        subprocess.run(["docker", "rm", "-f", LIVE], capture_output=True, timeout=60)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def recording(page, url):
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(url)
    page.wait_for_function("document.getElementById('mode').textContent === 'recording'", timeout=30000)
    checked = page.evaluate("async () => { const v = await window.proofOfScore.verifyAll(); return [v.length, v.filter(x => x.match).length]; }")
    games = len(page.evaluate("window.proofOfScore.recording.games"))
    check("without a chain the page plays the recording, and every recorded game replays to the contract's score",
          checked[0] == games and checked[1] == games, f"{checked[1]} of {games}")
    page.evaluate("() => { const g = window.proofOfScore.recording.games; let b = 0; g.forEach((r, i) => { if (r.ticks < g[b].ticks) b = i; }); window.proofOfScore.watch(b); }")
    page.wait_for_function("/They match\\./.test(document.getElementById('status').textContent)", timeout=120000)
    check("watching a recorded game ends with the two scores matching", True, page.text_content("#status"))
    if not url.startswith("https"):
        page.screenshot(path=ROOT / "docs" / "recording.png")
    check("no script errors on the recording page", not problems, "; ".join(problems))


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else None
    static = None
    if not url:
        docker_checks()
        static = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "docs")))
        threading.Thread(target=static.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            if not url:
                live(browser.new_page(viewport={"width": 1200, "height": 900}))
            recording(browser.new_page(viewport={"width": 1200, "height": 900}), url or f"http://127.0.0.1:{static.server_address[1]}/")
            browser.close()
    finally:
        if static:
            static.shutdown()
    print(sum(results), "of", len(results))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
