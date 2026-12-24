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
    for (let i = 0; i < 120; i++) {
      if (await evaluate(expr)) return;
      await delay(35);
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

test("Jalon 2: 3-column right inspector, Path/Tree/All files, Central Split Diff, rail auto-collapse, search & commit restore", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-j2-");
  const repo = path.join(temp, "demo-ide-diff");
  await mkdir(path.join(repo, "src/auth"), { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Claire Vedr");
  git(repo, "config", "user.email", "claire@affluences.com");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(path.join(repo, "src/auth/session.ts"), "export const sessionTimeout = 300;\nexport const retries = 3;\n");
  await writeFile(path.join(repo, "README.md"), "# Demo\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base commit\n\nBody explaining base design.");
  await writeFile(path.join(repo, "src/auth/session.ts"), "export const sessionTimeout = 30;\nexport const retries = 3;\nexport const extraFlag = operatorScope.isUnattached(operatorRoles);\n");
  git(repo, "commit", "--date=2020-01-02T12:00:00", "-am", "Reduce timeout and add flag\n\nDetailed change notes here.");

  let browser;
  try {
    browser = await launch(temp, repo);
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null", "UI ready");
    await browser.evaluate("document.querySelector('#welcome-open').click()");
    await browser.wait("document.querySelectorAll('[data-commit]').length >= 2", "Graph loaded");

    // Click latest commit -> right inspector opens with commit body & Path/Tree controls
    await browser.evaluate("[...document.querySelectorAll('[data-commit]')].find(el => el.textContent.includes('Reduce timeout')).click()");
    await browser.wait("document.querySelector('.inspector-commit-body')?.textContent.includes('Detailed change notes')", "Right inspector displays commit body");
    const dates = await browser.evaluate(`(() => {
      const row = [...document.querySelectorAll('[data-commit]')].find((el) => el.textContent.includes('Reduce timeout'));
      return { graph: row.querySelector('.col-date').textContent, inspector: document.querySelector('.inspector-commit-sub').textContent };
    })()`);
    assert.doesNotMatch(dates.graph, /^2 janv\./, "The graph shows the commit date it is sorted by");
    assert.ok(dates.inspector.includes(dates.graph), "The inspector shows the same date as the graph");
    assert.match(dates.inspector, /Écrit le 2 janv\./, "The inspector also shows a diverging author date");

    // Toggle Tree view and View All Files
    await browser.evaluate("document.querySelector('[data-file-view=\"tree\"]').click()");
    await browser.wait("document.querySelector('.inspector-tree-folder') !== null", "Tree view renders nested folders");
    await browser.evaluate("document.querySelector('[data-action=\"toggle-all-files\"]').click()");
    await browser.wait("document.querySelector('#inspector').textContent.includes('README.md')", "View all files shows unchanged README.md");
    await browser.evaluate("document.querySelector('[data-action=\"toggle-all-files\"]').click()");

    // Open Central Split Diff -> graph hides, left panel collapses to rail
    await browser.evaluate("document.querySelector('[data-action=\"open-central-diff\"]').click()");
    await browser.wait("document.querySelector('#central-diff-view:not([hidden])') !== null && document.querySelector('#branch-rail:not([hidden])') !== null", "Central diff opens and collapses left panel into icon rail");
    await browser.wait("document.querySelector('.diff-split-row') !== null && document.querySelector('.diff-word-add') !== null", "Split diff renders with intra-line highlights");
    assert.ok(await browser.evaluate("document.querySelector('.diff-split-cell.hatch') !== null"), "Hatch alignment zone present for added line");
    const splitTokenPadding = await browser.evaluate(`(() => {
      const fnTok = [...document.querySelectorAll('.diff-split-cell code .tok-fn')]
        .find((el) => el.textContent === 'isUnattached');
      if (!fnTok) return null;
      const style = getComputedStyle(fnTok);
      return { left: style.paddingLeft, right: style.paddingRight };
    })()`);
    assert.deepEqual(splitTokenPadding, { left: "0px", right: "0px" }, "Split diff syntax tokens must not have horizontal padding");

    // Intra-diff search
    await browser.evaluate(`
      const input = document.querySelector('#central-diff-search');
      input.value = 'sessionTimeout';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await browser.wait("document.querySelectorAll('.diff-search-hit').length >= 2", "Intra-diff search highlights matches");

    // Switch to File View and back to Diff View + Inline/Hunk
    await browser.evaluate("document.querySelector('[data-diff-view-kind=\"file\"]').click()");
    await browser.wait("document.querySelector('.diff-mode-file') !== null", "File View renders full file");
    const tokenPadding = await browser.evaluate(`(() => {
      const row = [...document.querySelectorAll('.diff-mode-file .diff-row')]
        .find((el) => el.textContent.includes('isUnattached'));
      const fnTok = row?.querySelector('code .tok-fn');
      const lineNo = row?.querySelector('.line-no');
      if (!fnTok || !lineNo) return null;
      const tokStyle = getComputedStyle(fnTok);
      const gutterStyle = getComputedStyle(lineNo);
      return {
        token: { left: tokStyle.paddingLeft, right: tokStyle.paddingRight },
        gutter: { left: gutterStyle.paddingLeft, right: gutterStyle.paddingRight },
      };
    })()`);
    assert.deepEqual(
      tokenPadding,
      { token: { left: "0px", right: "0px" }, gutter: { left: "5px", right: "5px" } },
      "Syntax token spans must not inherit diff-row gutter padding"
    );
    await browser.evaluate("document.querySelector('[data-diff-view-kind=\"diff\"]').click()");
    await browser.evaluate("document.querySelector('[data-diff-mode=\"hunk\"]').click()");
    await browser.wait("document.querySelector('.diff-mode-hunk') !== null", "Hunk mode active");

    // Close Central Diff -> graph & branch panel restored
    await browser.evaluate("document.querySelector('[data-central-action=\"close\"]').click()");
    await browser.wait("document.querySelector('#graph:not([hidden])') !== null && document.querySelector('#branch-panel:not([hidden])') !== null", "Closing central diff restores graph & sidebar");

    // Select Base commit -> graph stays visible with clean file list, single click on a file opens Central Diff!
    await browser.evaluate("[...document.querySelectorAll('[data-commit]')].find(el => el.textContent.includes('Base commit')).click()");
    await browser.wait("[...document.querySelectorAll('[data-file]')].some(el => el.textContent.includes('session.ts'))", "Base commit files listed in right inspector");
    await browser.wait("document.querySelector('.inspector-commit-body')?.textContent.includes('Body explaining')", "Base commit details loaded");
    assert.ok(await browser.evaluate("!document.querySelector('.inspector-commit-sub').textContent.includes('Écrit le')"), "Matching dates are shown once");
    assert.ok(await browser.evaluate("document.querySelector('#central-diff-view').hidden === true && document.querySelector('#graph').hidden === false"), "Selecting a commit keeps the graph visible");
    await browser.evaluate("[...document.querySelectorAll('[data-file]')].find(el => el.textContent.includes('session.ts')).click()");
    await browser.wait("document.querySelector('#central-diff-view:not([hidden])') !== null && document.querySelector('[data-action=\"restore-commit-file\"]:enabled') !== null", "Single click on file opens full-width central diff and enables Restore");
    await browser.evaluate("document.querySelector('[data-action=\"restore-commit-file\"]').click()");
    await browser.wait("document.querySelector('#restore-dialog').open", "Restore from commit confirmation opens");
    await browser.evaluate("document.querySelector('#confirm-restore').click()");
    await browser.wait("document.querySelector('#notice').textContent.includes('Fichier restauré depuis le commit')", "Restore succeeds");
    const restoredContent = await readFile(path.join(repo, "src/auth/session.ts"), "utf8");
    assert.ok(restoredContent.includes("sessionTimeout = 300"), "File on disk restored to Base commit content");
    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
