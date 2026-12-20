import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const chromePath = process.env.VEDR_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const rustBridge = process.env.VEDR_UI_BRIDGE || path.join(root, "src-tauri/target/debug/examples/ui_bridge");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function git(cwd, ...args) {
  return execFileSync("/usr/bin/git", ["-C", cwd, ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
  }).trim();
}

function browserPipe(chrome) {
  let sequence = 0;
  let remainder = "";
  const pending = new Map();
  const events = [];
  chrome.stdio[4].setEncoding("utf8");
  chrome.stdio[4].on("data", (chunk) => {
    remainder += chunk;
    let end;
    while ((end = remainder.indexOf("\0")) >= 0) {
      const message = JSON.parse(remainder.slice(0, end));
      remainder = remainder.slice(end + 1);
      const waiting = pending.get(message.id);
      if (waiting) {
        clearTimeout(waiting.timer);
        pending.delete(message.id);
        if (message.error) waiting.reject(Error(message.error.message));
        else waiting.resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        events.push(message.params.exceptionDetails);
      }
    }
  });
  const send = (method, params = {}, sessionId, timeout = 8000) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("CDP timeout: " + method));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  return { send, events };
}

async function launch(temp, fixture) {
  const bridge = spawn(rustBridge, [fixture], {
    env: { ...process.env, VEDR_CONFIG_DIR: path.join(temp, "cfg"), VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"), VEDR_ENV: "test" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  await once(bridge, "spawn");
  const responses = [];
  createInterface({ input: bridge.stdout }).on("line", (line) => responses.shift()?.end(line));
  const contentTypes = { ".html": "text/html", ".css": "text/css", ".mjs": "text/javascript", ".ttf": "font/ttf" };
  const server = createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api") {
      let input = "";
      for await (const chunk of req) input += chunk;
      responses.push(res);
      res.setHeader("Content-Type", "application/json");
      bridge.stdin.write(input + "\n");
      return;
    }
    const resource = new URL(req.url, "http://example.invalid").pathname;
    const ext = path.extname(resource);
    try {
      res.setHeader("Content-Type", contentTypes[ext] || "application/octet-stream");
      res.end(await readFile(path.join(root, "prototype", resource)));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const chrome = spawn(
    chromePath,
    [
      "--headless", "--no-first-run", "--disable-background-networking", "--no-default-browser-check",
      "--disable-extensions", "--disable-sync", "--remote-debugging-pipe",
      "--user-data-dir=" + path.join(temp, "chrome-profile"), "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );
  await once(chrome, "spawn");
  const { send, events } = browserPipe(chrome);
  const target = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  const cdp = (method, params, timeout) => send(method, params, sessionId, timeout);
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__TAURI__ = { core: { invoke: async (command, args) => {
      const response = await fetch('/api', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({command, ...args})});
      const result = await response.json();
      if (result.error) throw Error(result.error);
      return result.value;
    } } };`,
  });
  await cdp("Page.navigate", { url: "http://127.0.0.1:" + server.address().port + "/app.html" });
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
    return result.result.value;
  };
  const wait = async (expr, label) => {
    for (let i = 0; i < 140; i++) {
      if (await evaluate(expr)) return;
      await delay(40);
    }
    assert.fail("Timed out: " + label);
  };
  return {
    evaluate, wait, events,
    close: async () => {
      await send("Browser.close").catch(() => {});
      server.closeAllConnections();
      server.close();
      bridge.kill();
      chrome.kill();
      await delay(250);
    },
  };
}

test("Jalon 4: Worktrees sidebar, Hook Failed modal + bypass, Activity Logs, PTY Terminal & Conflict Resolver", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-j4-");
  const repo = path.join(temp, "daily-flow");
  await mkdir(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Vedr Flow");
  git(repo, "config", "user.email", "flow@example.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(path.join(repo, "app.txt"), "v1\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base");

  // Create a conflicting branch `feat/conflict`
  git(repo, "checkout", "-b", "feat/conflict");
  await writeFile(path.join(repo, "app.txt"), "from-feature\n");
  git(repo, "commit", "-am", "Feature version");
  git(repo, "checkout", "main");
  await writeFile(path.join(repo, "app.txt"), "from-main\n");
  git(repo, "commit", "-am", "Main version");

  // Add a failing pre-commit hook and a staged file
  const hook = path.join(repo, ".git/hooks/pre-commit");
  await writeFile(hook, "#!/bin/sh\necho 'pre-commit failed: ESLint error' >&2\nexit 1\n");
  await chmod(hook, 0o755);
  await writeFile(path.join(repo, "notes.txt"), "staged\n");
  git(repo, "add", "notes.txt");

  let browser;
  try {
    browser = await launch(temp, repo);
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null", "UI ready");
    await browser.evaluate("document.querySelector('#welcome-open').click()");
    await browser.wait("document.querySelector('#worktrees-count')?.textContent === '1'", "Worktrees section populated");

    // 1. Trigger failing pre-commit hook -> Hook Failed modal opens -> bypass with --no-verify
    await browser.wait("document.querySelector('[data-commit=\"wip\"]') !== null", "WIP visible");
    await browser.evaluate("document.querySelector('[data-commit=\"wip\"]').click()");
    await browser.wait("document.querySelector('[data-action=\"create-commit\"]:enabled') !== null", "Commit button ready");
    await browser.evaluate("document.querySelector('[data-action=\"create-commit\"]').click()");
    await browser.wait("document.querySelector('#restore-dialog').open", "Commit dialog open");
    await browser.evaluate(`
      const msg = document.querySelector('#commit-message');
      msg.value = 'Commit with hook';
      msg.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#confirm-restore').click();
    `);
    await browser.wait("document.querySelector('#hook-failed-dialog').open && document.querySelector('.hook-output')?.textContent.includes('ESLint error')", "Hook Failed modal displays stderr");
    await browser.evaluate("document.querySelector('[data-hook-bypass]').click()");
    await browser.wait("document.querySelector('#notice')?.textContent.includes('--no-verify')", "Bypassed commit created");

    // 2. Open Activity Logs modal -> shows recorded git commands
    await browser.evaluate("document.querySelector('#activity-logs-btn').click()");
    await browser.wait("document.querySelector('#activity-dialog').open && document.querySelectorAll('.activity-row').length > 0", "Activity Logs populated");
    await browser.evaluate("document.querySelector('[data-act-close]').click()");

    // 3. Open integrated PTY terminal -> run real shell command -> verify output
    await browser.evaluate("document.querySelector('#terminal-toggle').click()");
    await browser.wait("document.querySelector('#terminal-dock:not([hidden]) #terminal-input') !== null", "Terminal dock opens");
    await browser.evaluate(`
      const inp = document.querySelector('#terminal-input');
      inp.value = 'echo VEDR_TERM_OK_99';
      document.querySelector('#terminal-cmd-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('#terminal-screen')?.textContent.includes('VEDR_TERM_OK_99')", "Real PTY terminal renders zsh output");
    await browser.evaluate("document.querySelector('[data-term-hide]').click()");

    // 4. Remove test pre-commit hook and trigger merge conflict via git merge -> banner & guided conflict resolver (`2` Theirs -> save -> Continue)
    await rm(hook, { force: true });
    try {
      git(repo, "merge", "--no-edit", "feat/conflict");
    } catch {
      // Expected merge conflict
    }
    await browser.evaluate("document.querySelector('#refresh-repository').click()");
    await browser.wait("document.querySelector('#conflict-banner:not([hidden])') !== null", "Conflict banner appears");
    await browser.evaluate("document.querySelector('[data-conflict-open]').click()");
    await browser.wait("document.querySelector('#conflict-dialog').open && document.querySelector('[data-cf-pick=\"theirs\"]') !== null", "Conflict resolver opens");
    await browser.evaluate("document.querySelector('[data-cf-pick=\"theirs\"]').click()");
    await browser.wait("document.querySelector('[data-cf-save]:enabled') !== null", "Save enabled after choosing theirs");
    await browser.evaluate("document.querySelector('[data-cf-save]').click()");
    await browser.wait("!document.querySelector('#conflict-dialog').open", "Conflict dialog closes when all files resolved");
    await browser.evaluate("document.querySelector('[data-op-control=\"continue\"]').click()");
    await browser.wait("document.querySelector('#conflict-banner').hidden === true", "Continue finishes merge cleanly");
    assert.equal((await readFile(path.join(repo, "app.txt"), "utf8")).trim(), "from-feature");
    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
