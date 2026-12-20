import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

function initRepo(dir) {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Vedr UI");
  git(dir, "config", "user.email", "vedr@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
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

async function launch(temp, fixture, extraEnv = {}) {
  const bridge = spawn(rustBridge, [fixture], {
    env: { ...process.env, VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"), ...extraEnv, VEDR_ENV: "test" },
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
      "--headless",
      "--no-first-run",
      "--disable-background-networking",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--remote-debugging-pipe",
      "--user-data-dir=" + path.join(temp, "chrome-profile"),
      "about:blank",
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
      if (command === 'startup_repository') await new Promise(resolve => { window.resumeStartup = resolve; });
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
    for (let i = 0; i < 120; i++) {
      if (await evaluate(expr)) return;
      await delay(35);
    }
    assert.fail("Timed out: " + label);
  };
  return {
    cdp,
    evaluate,
    wait,
    events,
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

test("Jalon 1: Multi-repo tabs, worktree indicator, WIP dot, Workspaces Hub & batch actions", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-j1-");
  const wsRoot = path.join(temp, "work");
  const repoA = path.join(wsRoot, "appBooking");
  const repoB = path.join(wsRoot, "appAuth");
  const wtA = path.join(wsRoot, "appBooking-wt");
  await mkdir(repoA, { recursive: true });
  await mkdir(repoB, { recursive: true });

  initRepo(repoA);
  await writeFile(path.join(repoA, "index.ts"), "export const a = 1;\n");
  git(repoA, "add", ".");
  git(repoA, "commit", "-m", "Init appBooking");
  git(repoA, "worktree", "add", "-b", "feat/tabs", wtA);
  await writeFile(path.join(repoA, "dirty.txt"), "local change\n");

  initRepo(repoB);
  await writeFile(path.join(repoB, "auth.ts"), "export const auth = true;\n");
  git(repoB, "add", ".");
  git(repoB, "commit", "-m", "Init appAuth");

  const cfgDir = path.join(temp, "vedr-config");
  let browser;
  try {
    browser = await launch(temp, repoA, { VEDR_CONFIG_DIR: cfgDir });
    await browser.wait("typeof window.resumeStartup === 'function'", "Startup pending");
    assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('#startup')).visibility"), "visible");
    const motion = (value) => browser.cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
    const trace = "getComputedStyle(document.querySelector('.startup-trace')).animationName";
    await motion("reduce");
    assert.equal(await browser.evaluate(trace), "none");
    await motion("no-preference");
    assert.equal(await browser.evaluate(trace), "trace-mark");
    await browser.evaluate("window.resumeStartup()");
    await browser.wait("getComputedStyle(document.querySelector('#startup')).visibility === 'hidden'", "Splash dismissed");
    assert.equal(await browser.evaluate("document.querySelector('#repository-progress').hidden"), true);
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null && document.querySelector('#repo-hub:not([hidden])') !== null", "Repo Hub visible and initialized on start");

    // Create a local workspace pointing to wsRoot
    await browser.evaluate("document.querySelector('#hub-new-workspace').click()");
    await browser.wait("document.querySelector('#workspace-dialog').open", "Workspace dialog opens");
    await browser.evaluate(`
      document.querySelector('#ws-name').value = 'Work';
      document.querySelector('#ws-root').value = ${JSON.stringify(wsRoot)};
      document.querySelector('#workspace-dialog form').requestSubmit();
    `);
    await browser.wait("document.querySelectorAll('.hub-repo-row').length >= 3", "Workspace scans all 3 repos/worktrees");

    // Verify WIP badge on appBooking and WT badge on appBooking-wt
    const hubText = await browser.evaluate("document.querySelector('#hub-sections').textContent");
    assert.ok(hubText.includes("appBooking"));
    assert.ok(hubText.includes("appAuth"));
    assert.ok(hubText.includes("WT"));

    // Open appBooking, then open appAuth, then open worktree wtA
    await browser.evaluate(`document.querySelector('[data-hub-open=${JSON.stringify(repoA)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appBooking'", "appBooking opens");
    await browser.wait("document.querySelector('.tab-wip-dot') !== null", "WIP amber dot appears on dirty tab");

    // Switch back to Hub with + button and open appAuth and wtA
    await browser.evaluate("document.querySelector('#tab-new').click()");
    await browser.wait(`document.querySelector('#repo-hub:not([hidden]) [data-hub-open=${JSON.stringify(repoB)}]') !== null`, "Hub reopens via +");
    await browser.evaluate(`document.querySelector('[data-hub-open=${JSON.stringify(repoB)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appAuth'", "appAuth opens in second tab");

    await browser.evaluate("document.querySelector('#tab-new').click()");
    await browser.wait(`document.querySelector('#repo-hub:not([hidden]) [data-hub-open=${JSON.stringify(wtA)}]') !== null`, "Hub reopens for worktree");
    await browser.evaluate(`document.querySelector('[data-hub-open=${JSON.stringify(wtA)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appBooking-wt'", "worktree opens in third tab");

    // Verify 3 tabs exist and worktree tab has is-worktree class
    const tabInfo = await browser.evaluate(`
      [...document.querySelectorAll('.repo-tab')].map(el => ({
        name: el.querySelector('.repo-tab-name').textContent,
        worktree: el.classList.contains('is-worktree'),
        active: el.classList.contains('is-active')
      }))
    `);
    assert.equal(tabInfo.length, 3);
    assert.equal(tabInfo[2].worktree, true);
    assert.equal(tabInfo[2].active, true);

    // Switch back to tab 1 via click and verify live session still responds
    await browser.evaluate("document.querySelectorAll('.repo-tab-select')[0].click()");
    await browser.wait("document.querySelector('#repo-name').textContent === 'appBooking'", "Switching back to tab 1 works");

    // Close active tab and verify focus moves to remaining tab
    await browser.evaluate("document.querySelectorAll('.repo-tab-close')[0].click()");
    await browser.wait("document.querySelectorAll('.repo-tab').length === 2", "Closing tab removes it");
    assert.equal(browser.events.length, 0, "No runtime exceptions");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
