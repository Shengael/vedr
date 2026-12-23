import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { makeNetworkFixture } from "./network-fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const chromePath = process.env.VEDR_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const rustBridge = process.env.VEDR_UI_BRIDGE || path.join(root, "src-tauri/target/debug/examples/ui_bridge");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function browserPipe(chrome) {
  let sequence = 0;
  let remainder = "";
  const pending = new Map();
  const events = [];
  const listeners = new Map();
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
      } else {
        listeners.get(message.method)?.(message.params);
      }
    }
  });
  const send = (method, params = {}, sessionId, timeout = 8000) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error("CDP timeout: " + method)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
  return { send, events, on: (method, listener) => listeners.set(method, listener) };
}

async function launchBrowser(temp, fixture, env = process.env) {
  let chrome;
  let bridge;
  let server;
  const close = async () => {
    server?.closeAllConnections();
    server?.close();
    bridge?.kill();
    chrome?.kill();
    await delay(300);
  };
  try {
    bridge = spawn(rustBridge, [fixture], { env: { ...env, VEDR_ENV: "test", VEDR_CONFIG_DIR: path.join(temp, "cfg"), VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc") }, stdio: ["pipe", "pipe", "inherit"] });
    await once(bridge, "spawn");
    const responses = [];
    createInterface({ input: bridge.stdout }).on("line", (line) => responses.shift()?.end(line));
    const contentTypes = { ".html": "text/html", ".css": "text/css", ".mjs": "text/javascript", ".ttf": "font/ttf" };
    server = createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/api") {
        if (req.headers.origin !== "http://127.0.0.1:" + server.address().port) {
          res.writeHead(403).end();
          return;
        }
        let input = "";
        for await (const chunk of req) input += chunk;
        try {
          const message = JSON.parse(input);
          responses.push(res);
          res.setHeader("Content-Type", "application/json");
          bridge.stdin.write(JSON.stringify(message) + "\n");
        } catch { res.writeHead(400).end(); }
        return;
      }
      const resource = new URL(req.url, "http://example.invalid").pathname;
      if (!/^\/(?:[a-zA-Z0-9._-]+|fonts\/[a-zA-Z0-9._-]+)$/.test(resource) || resource.includes("..")) {
        res.writeHead(404).end();
        return;
      }
      const ext = path.extname(resource);
      try {
        res.setHeader("Content-Type", contentTypes[ext] || "application/octet-stream");
        res.end(await readFile(path.join(root, "prototype", resource)));
      } catch { res.writeHead(404).end(); }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    chrome = spawn(chromePath, ["--headless", "--no-first-run", "--disable-background-networking", "--no-default-browser-check",
      "--disable-extensions", "--disable-sync", "--remote-debugging-pipe", "--user-data-dir=" + path.join(temp, "profile"), "about:blank"],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    await once(chrome, "spawn");
    const { send, events, on } = browserPipe(chrome);
    const target = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const cdp = (method, params, timeout) => send(method, params, sessionId, timeout);
    await cdp("Runtime.enable");
    await cdp("Page.enable");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'copy_to_clipboard') { window.__copied = args.text; return null; }
      if (command === 'commit_context_menu') {
        window.__vedrTestContextMenu = args;
        return null;
      }
      const response = await fetch('/api', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({command, ...args})});
      const result = await response.json();
      if (result.error) throw Error(result.error);
      if (args?.request?.action === "worktree") window.__vedrTestWipReads = (window.__vedrTestWipReads || 0) + 1;
      return result.value;
    } } };` });
    await cdp("Page.navigate", { url: "http://127.0.0.1:" + server.address().port + "/app.html" });
    const evaluate = async (expression, timeout) => {
      const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const wait = async (condition, label) => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (typeof condition === "function" ? await condition() : await evaluate(condition)) return;
        await delay(35);
      }
      const state = await evaluate("({notice: document.querySelector('#notice:not([hidden])')?.textContent, inspection: document.querySelector('#inspector:not([hidden])')?.textContent.slice(0, 400), title: document.title, ready: document.readyState})");
      assert.fail("Timed out: " + label + " " + JSON.stringify({ state, events }));
    };
    const click = (selector) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
    const capture = async (name) => {
      if (!process.env.VEDR_SCREENSHOTS) return;
      await mkdir(process.env.VEDR_SCREENSHOTS, { recursive: true });
      await evaluate("document.fonts.ready.then(() => true)");
      const { data } = await cdp("Page.captureScreenshot", { format: "png" });
      await writeFile(path.join(process.env.VEDR_SCREENSHOTS, name + ".png"), Buffer.from(data, "base64"));
    };

    return { cdp, evaluate, wait, click, capture, events, on, close: async () => {
      await send("Browser.close").catch(() => {});
      await close();
    } };
  } catch (error) {
    await close();
    throw error;
  }
}

test("application UI talks to the real Rust session: open, investigate, search and restore", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-ui-");
  const fixture = path.join(temp, "transit-api");
  const start = Date.now();
  let browser;
  try {
    execFileSync(path.join(root, "scripts/fixture.sh"), [fixture], { stdio: "pipe" });
    execFileSync("/usr/bin/git", ["-C", fixture, "update-ref", "refs/remotes/upstream/archive", "HEAD~3"], { stdio: "pipe" });
    const remote = path.join(temp, "origin.git");
    const git = (directory, ...args) => execFileSync("/usr/bin/git", ["-C", directory, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git(fixture, "clone", "--bare", ".", remote);
    git(fixture, "remote", "set-url", "origin", remote);
    git(fixture, "branch", "-D", "feature/token-rotation");
    git(fixture, "update-ref", "-d", "refs/remotes/origin/feature/token-rotation");
    const fetched = git(remote, "-c", "user.name=Vedr Test", "-c", "user.email=vedr@example.invalid",
      "-c", "commit.gpgsign=false", "commit-tree", "refs/heads/main^{tree}", "-p", "refs/heads/main", "-m", "Commit ajouté à distance");
    git(remote, "update-ref", "refs/heads/main", fetched);
    const stashPackage = path.join(fixture, "package.json");
    const stashDraft = path.join(fixture, "draft stash.txt");
    await writeFile(stashPackage, '{"name":"older-stash"}\n');
    await writeFile(stashDraft, "Brouillon dans le stash\n");
    git(fixture, "stash", "push", "-u", "-m", "Ancien stash Vedr");
    await writeFile(stashPackage, '{"name":"newer-stash"}\n');
    git(fixture, "stash", "push", "-m", "Dernier stash Vedr");
    const stashReflog = git(fixture, "stash", "list", "--format=%H %gd %gs");

    browser = await launchBrowser(temp, fixture);
    const { cdp, evaluate, wait, click, capture, events } = browser;
    const action = (code) => evaluate("(() => { " + code + " })()");
    const checkoutChangedTo = (branch) => execFileSync("/usr/bin/git", ["-C", fixture, "branch", "--show-current"], { encoding: "utf8" }).trim() === branch;
    const doubleClick = async (selector) => {
      const { x, y } = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({block:"nearest", inline:"nearest"});
        const rect = element.getBoundingClientRect();
        return {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2};
      })()`);
      for (const clickCount of [1, 2]) {
        await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount });
        await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount });
        await delay(55);
      }
    };
    const search = (value) => action("const input = document.querySelector('#query'); input.value = " + JSON.stringify(value) +
      "; input.dispatchEvent(new Event('input',{bubbles:true}));");
    const branchSearch = (value) => action("const input = document.querySelector('#branch-query'); input.value = " + JSON.stringify(value) +
      "; input.dispatchEvent(new Event('input',{bubbles:true}));");
    const text = (selector, term) => "document.querySelector(" + JSON.stringify(selector) + ")?.textContent.includes(" + JSON.stringify(term) + ")";
    await wait("!!document.querySelector('#welcome-open') && !document.querySelector('#welcome-open').disabled", "welcome");
    await click("#welcome-open");
    await wait(text("#repo-name", "transit-api"), "open folder through Rust");
    await wait("document.querySelectorAll('.commit').length > 8 && !!document.querySelector('.merge-node')", "render real topology");
    assert.ok(await evaluate("document.querySelectorAll('.commit').length < 60"), "virtualized DOM");
    const assertColumnAlignment = async () => {
      const alignment = await evaluate(`(() => {
        const head = document.querySelector('.ref-column .head').closest('.commit');
        const noRef = document.querySelector('.ref-column:empty:not([hidden])').closest('.commit');
        const metrics = (row) => [".ref-column", ".commit-content", ".col-author", ".col-date", ".hash"].map(selector => {
          const cell = row.querySelector(selector);
          return getComputedStyle(cell).display === "none" ? null : cell.getBoundingClientRect().left;
        });
        return { head: metrics(head), noRef: metrics(noRef), height: head.getBoundingClientRect().height,
          refs: head.querySelector(".ref-column").getBoundingClientRect().width };
      })()`);
      assert.equal(alignment.height, 28);
      assert.ok(alignment.refs <= 164 && alignment.refs >= 105);
      assert.notEqual(alignment.noRef[0], null, "an empty refs column keeps its grid cell");
      assert.deepEqual(alignment.noRef, alignment.head, "message, metadata and SHA align on rows without refs");
    };
    await assertColumnAlignment();
    const hover = await evaluate(`(() => {
      const cell = document.querySelector('.ref-column[data-hint]:empty');
      const row = cell.closest('.commit');
      const {x, y, height} = row.getBoundingClientRect();
      return {x: x + 340, y: y + height / 2, id: row.dataset.commit, name: cell.dataset.hint,
        left: cell.getBoundingClientRect().right < document.querySelector('#commit-lanes').getBoundingClientRect().left};
    })()`);
    assert.ok(hover.left && hover.name);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: hover.x, y: hover.y });
    await wait(`getComputedStyle(document.querySelector('[data-commit="${hover.id}"] .ref-column'), '::before').content.includes('${hover.name}')`, "hover reveals the first-parent branch");
    const openMenu = async (selector) => evaluate(`(() => {
      window.__vedrTestContextMenu = null;
      document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
      return window.__vedrTestContextMenu.groups.flat().map(item => item.action);
    })()`);
    const headActions = await openMenu(".ref-column .head");
    assert.ok(headActions.includes("push") && headActions.includes("reword") && !headActions.includes("delete"));
    assert.deepEqual(await openMenu(".commit:has(.ref-column .head) .message"), headActions);
    const remoteActions = await openMenu('.ref-column [data-remote-branch="upstream/archive"]');
    assert.ok(remoteActions.includes("merge") && remoteActions.includes("delete-remote") && !remoteActions.includes("push"));
    const plainActions = await openMenu('[data-commit="' + hover.id + '"] .message');
    assert.ok(plainActions.includes("tag") && !plainActions.includes("merge") && !plainActions.includes("pin"));
    await evaluate("window.dispatchEvent(new CustomEvent('vedr:commit-menu', {detail:{...window.__vedrTestContextMenu, action:'branch'}}))");
    assert.equal(await evaluate("document.querySelector('#create-branch-form [name=startPoint]').value"), hover.id);
    await click("#create-branch-form [data-bo-close]");
    const remoteBadgeSymbols = await evaluate(`Array.from(
      document.querySelectorAll('.ref-column .remote[title^="upstream/archive"] svg use'),
      (use) => use.getAttribute('href'))`);
    assert.deepEqual(remoteBadgeSymbols, ["#i-cloud"], "remote-only ref shows the cloud alone");
    const trackingIndicators = await evaluate(`Array.from(
      document.querySelectorAll('[data-local-branch="fix/session-timeout"] [data-tracking]'),
      (count) => [count.dataset.tracking, count.textContent])`);
    assert.deepEqual(trackingIndicators, [["ahead", "2"], ["behind", "3"], ["ahead", "2"], ["behind", "3"]],
      "the panel and graph count against origin/main, the configured upstream");
    assert.ok(await evaluate(`[...document.querySelectorAll('[data-local-branch="fix/session-timeout"]')].every(element =>
      element.title.includes("origin/main") &&
      element.firstElementChild.matches(".ref-name") &&
      element.lastElementChild.matches(".ref-indicators") &&
      !element.firstElementChild.querySelector("svg"))`), "all icons and tracking counts sit to the right of the name");
    assert.ok(await evaluate(`(() => {
      const active = document.querySelector('.branch-leaf[aria-current="true"] .ref-name');
      const action = document.querySelector('.branch-row:has(.branch-leaf[aria-current="true"]) [data-branch-action="solo"]');
      const fits = active.scrollWidth === active.clientWidth;
      action.focus();
      const actionVisible = action.getBoundingClientRect().width > 0;
      action.blur();
      return fits && actionVisible;
    })()`), "inactive branch actions leave room for the name and expand on focus");
    await capture("mvp-01-graphe");
    await search("repère ancien");
    await wait(text("#search-count", "1 rés."), "find outside first page");
    await click("#next-match");
    await wait(text(".is-selected", "repère ancien"), "jump to distant result");
    await click("[data-page=first]");
    await wait(text("#commit-count", "200 commits"), "restore beginning");
    await search("");
    await click("#filter-button");
    await click("[data-filter=focus]");
    await wait(text("#filter-button", "Branche courante"), "focus history scope");
    await click("#filter-button");
    await click("[data-filter=all]");
    await wait(text("#filter-button", "Toutes les références"), "restore all references");

    await branchSearch("main");
    await click('[data-branch-key="remote:origin/main"][data-branch-action="pin"]');
    await wait(text("#pinned", "origin/main épinglée"), "pin a remote branch");
    await click('[data-branch-key="remote:origin/main"][data-branch-action="solo"]');
    await wait(text("#filter-button", "Solo · origin/main"), "enter Solo");
    await click("[data-page=more]");
    await wait(text("#commit-count", "400 commits"), "paginate within Solo");
    await click('[data-branch-key="branch:main"][data-branch-action="solo"]');
    await wait(text("#filter-button", "Solo · main"), "switch Solo to a local branch");
    await click('[data-branch-key="remote:origin/main"][data-branch-action="solo"]');
    await wait(text("#filter-button", "Solo · origin/main"), "switch Solo back to the remote branch");
    await search("Ajuste la durée");
    await wait(text("#search-count", "0 rés."), "Solo omits commits on other branches");
    await search("repère ancien");
    await wait(text("#search-count", "1 rés."), "Solo searches the full branch");
    await click("#next-match");
    await wait(text(".is-selected", "repère ancien"), "jump using the scoped offset");
    assert.ok(await evaluate("document.querySelector('#commit-lanes circle[cx=\"15\"]')"), "pin stays on the left in a historical page");
    await click("#columns-button");
    await click('[data-column="sha"]');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.commit .col-sha')).display"), "none");
    await click('[data-column="sha"]');
    await click('[data-column="author"]');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.commit .col-author')).display"), "none");
    await capture("mvp-solo-colonnes");
    await click('[data-column="sha"]');
    await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
    assert.ok(await evaluate(`(() => {
      const quit = document.querySelector("#leave-solo").getBoundingClientRect();
      return document.documentElement.scrollWidth === innerWidth && quit.width > 0 && quit.right <= innerWidth;
    })()`), "Solo can be exited in a compact window");
    await capture("mvp-solo-compact");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await click("#leave-solo");
    await wait(text("#filter-button", "Toutes les références"), "exit Solo");
    await search("");
    await click("#refresh-repository");
    await wait("!document.querySelector('#refresh-repository').disabled && " + text("#pinned", "origin/main épinglée"), "pin survives a repository refresh");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.commit .col-sha')).display"), "none");
    await click("#columns-button");
    await click("#reset-columns");
    await click("#columns-button");
    await click('[data-branch-key="remote:origin/main"][data-branch-action="pin"]');
    await branchSearch("");

    await action("const row = [...document.querySelectorAll('[data-commit]')].find(x => x.textContent.includes('v1.8.0')); row.click();");
    await wait("!document.querySelector('#inspector').hidden", "select first commit");
    await click("#compare-button");
    await action("const row = [...document.querySelectorAll('[data-commit]')].find(x => x.textContent.includes('Ajuste la durée')); row.click();");
    await wait(text(".diff-row.add", "30"), "compare actual patch");
    await capture("mvp-02-comparaison");
    await click("[data-action=swap]");
    await wait(text(".diff-row.del", "30"), "reverse patch");
    await click("[data-action=swap]");
    await wait(text(".diff-row.add", "30"), "restore patch");
    const fileMenu = async () => {
      await action(`window.__vedrTestContextMenu = null;
        const row = [...document.querySelectorAll('[data-file]')].find(x => x.textContent.includes('session.test.ts'));
        row.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));`);
      await wait("!!window.__vedrTestContextMenu", "native file context menu");
      return evaluate("window.__vedrTestContextMenu.groups.flat().map(item => item.action)");
    };
    const chooseFileAction = (action) => evaluate(`window.dispatchEvent(new CustomEvent('vedr:commit-menu',
      {detail:{...window.__vedrTestContextMenu, action:${JSON.stringify(action)}}}))`);
    assert.deepEqual(await fileMenu(), ["history", "blame", "external-diff", "editor", "system", "finder", "copy-path", "textedit", "trash", "restore"]);
    await chooseFileAction("copy-path");
    assert.equal(await evaluate("window.__copied"), path.join(fixture, "tests/auth/session.test.ts"));
    await chooseFileAction("trash");
    assert.equal(await evaluate("document.querySelector('#restore-dialog').open"), false, "used menu token expires");
    for (const command of ["trash", "restore"]) {
      await fileMenu();
      await chooseFileAction(command);
      await wait("document.querySelector('#restore-dialog').open", "confirm " + command);
      assert.equal(await evaluate("document.querySelector('#restore-path').textContent"), "tests/auth/session.test.ts");
      await click("#restore-dialog [value=cancel]");
      assert.ok(await evaluate(`document.querySelector('[data-file][aria-pressed=true]').textContent.includes('session.ts')`));
    }
    await click("[data-file-view=tree]");
    await fileMenu();
    await chooseFileAction("history");
    await wait(text(".history-rows", "Ajoute un test de renouvellement"), "file history via tree menu");
    await click("[data-file-view=path]");
    await action("const row = [...document.querySelectorAll('[data-file]')].find(x => x.textContent.includes('session.test.ts')); row.click();");
    await click("[data-tab=Historique]");
    await wait(text(".history-rows", "Ajoute un test de renouvellement"), "file history");
    const oldScroll = await evaluate("document.querySelector('#graph-scroll').scrollTop");
    await action("const row = [...document.querySelectorAll('[data-trace]')].find(x => x.textContent.includes('Ajoute un test')); row.click();");
    await wait(text(".is-selected", "Ajoute un test"), "follow history commit");
    await capture("mvp-03-historique");
    await click("[data-action=back]");
    await wait(text(".file-heading", "session.test.ts"), "return to previous file");
    assert.equal(await evaluate("document.querySelector('#graph-scroll').scrollTop"), oldScroll);
    await click("[data-tab=Blame]");
    await wait(text(".blame", "expect"), "blame view");
    await click("[data-action=close]");
    await action("const row = [...document.querySelectorAll('[data-commit]')].find(x => x.textContent.includes('Fusionne la rotation')); row.click();");
    await wait("document.querySelector('#parent-select')?.options.length === 2", "merge parents");
    await action("const select = document.querySelector('#parent-select'); select.selectedIndex = 1; select.dispatchEvent(new Event('change', {bubbles:true}));");
    await wait(text(".file-item", "README.md"), "second merge parent");

    await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
    assert.ok(await evaluate("document.documentElement.scrollWidth === innerWidth"), "compact viewport");
    await assertColumnAlignment();
    assert.ok(await evaluate("document.querySelector('.ref-column .head .ref-name').clientWidth > 35"), "compact badges leave room for the name");
    await capture("mvp-04-compact");
    const menuCancelled = await evaluate(`(() => {
      const row = [...document.querySelectorAll('[data-commit]')].find(x => x.textContent.includes('Ajuste la durée'));
      return !row.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}));
    })()`);
    assert.ok(menuCancelled, "generic WebView context menu suppressed");
    await wait("!!window.__vedrTestContextMenu?.canCompare", "commit context menu requested with current selection");
    const editorCancelled = await evaluate(`!document.querySelector('#query').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true, button:2}))`);
    assert.equal(editorCancelled, false, "text field keeps its editing context menu");
    await evaluate(`window.dispatchEvent(new CustomEvent('vedr:commit-menu', {detail:{...window.__vedrTestContextMenu, action:'compare'}}))`);
    await wait("document.querySelectorAll('.endpoint-link').length === 2", "native compare action routed back to UI");
    await click("#fetch-repository");
    await wait(text("#notice", "Fetch terminé"), "fetch completes");
    assert.ok(await evaluate("document.querySelectorAll('.endpoint-link').length === 2 && !document.querySelector('#inspector').hidden"), "fetch keeps the active comparison open");
    assert.equal(git(fixture, "rev-parse", "refs/remotes/origin/main"), fetched);
    assert.ok(checkoutChangedTo("fix/session-timeout"), "fetch leaves the checked-out branch intact");
    assert.ok(await evaluate(`[...document.querySelectorAll('[data-local-branch="fix/session-timeout"] [data-tracking="behind"]')]
      .every(counter => counter.textContent === "4") && !!document.querySelector('[data-local-branch="fix/session-timeout"] [data-tracking="behind"]')`),
      "ahead/behind counters are recalculated after fetch");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await wait("!!document.querySelector('.ref-column .tag') && !!document.querySelector('.branch-group')", "dedicated references column and branch pane");
    await branchSearch("origin/feature");
    await wait("!!document.querySelector('[data-folder=\"remote/origin/feature\"][open]')", "filtered remote prefix hierarchy");
    assert.ok(await evaluate("document.querySelectorAll('[data-branch-tip]').length === 1"), "filter matches full remote name");
    await doubleClick('[data-reference="origin/feature/token-rotation"]');
    await wait(text("#branch-label", "feature/token-rotation"), "remote checkout creates the local branch");
    assert.ok(checkoutChangedTo("feature/token-rotation"), "the remote checkout switches the worktree");
    assert.equal(git(fixture, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"),
      "origin/feature/token-rotation");
    await wait("!!document.querySelector('[data-stash-ref]')", "sidebar finishes refreshing after checkout");
    await branchSearch("main");
    await click('[data-reference="main"]');
    await wait(text(".is-selected", "Fusionne la rotation"), "single click on local branch locates commit");
    assert.ok(checkoutChangedTo("feature/token-rotation"), "single click remains an inspection");
    await doubleClick('[data-reference="main"]');
    await wait(text("#branch-label", "main"), "desktop double click checks out local main");
    assert.ok(checkoutChangedTo("main"), "the real HEAD changed locally");
    await wait('document.querySelector(\'[data-reference="main"]\')?.getAttribute("aria-current") === "true"', "active sidebar branch updated");
    const activeBadgeSymbols = await evaluate(`Array.from(
      document.querySelectorAll('.ref-column [data-local-branch="main"] svg use'),
      (use) => use.getAttribute('href'))`);
    assert.deepEqual(activeBadgeSymbols, ["#i-check", "#i-local", "#i-behind"],
      "after fetch, the local tip gets a behind indicator and the remote gets its own badge");
    await branchSearch("");
    await capture("mvp-05-branches");
    await doubleClick('.ref-column [data-local-branch="fix/session-timeout"]');
    await wait(text("#branch-label", "fix/session-timeout"), "double click a branch badge");
    assert.ok(checkoutChangedTo("fix/session-timeout"), "the branch badge changes the real HEAD");
    await click("#hide-branches");
    assert.ok(await evaluate("document.querySelector('#branch-panel').hidden"), "pane can be hidden");
    await click("#show-branches");
    assert.ok(await evaluate("!document.querySelector('#branch-panel').hidden"), "pane can be restored");
    const head = git(fixture, "rev-parse", "HEAD");
    const patchText = (selector, term) => `[...document.querySelectorAll(${JSON.stringify(selector)})].some(row =>
      row.textContent.includes(${JSON.stringify(term)}))`;
    const wipRow = '[data-commit="wip"]';
    const trackedPath = path.join(fixture, "src/auth/session.ts");
    const timestamp = new Date("2020-01-01T00:00:00Z");
    await utimes(trackedPath, timestamp, timestamp);
    const refreshViaFocus = async () => {
      const reads = await evaluate("window.__vedrTestWipReads || 0");
      await evaluate("window.dispatchEvent(new Event('focus'))");
      await wait("window.__vedrTestWipReads > " + reads, "status on focus");
    };
    await refreshViaFocus();
    assert.equal(await evaluate(`!!document.querySelector('${wipRow}')`), false, "a changed timestamp leaves the clean graph without WIP");

    const draftPath = path.join(fixture, "draft notes.txt");
    const original = await readFile(trackedPath, "utf8");
    await writeFile(trackedPath, original + "\nLigne indexée Vedr\n");
    git(fixture, "add", "src/auth/session.ts");
    const worktreeText = original + "\nLigne locale Vedr\n";
    await writeFile(trackedPath, worktreeText);
    await writeFile(draftPath, "Brouillon Vedr\n");
    const indexPath = path.join(fixture, ".git", "index");
    const index = await readFile(indexPath);
    await refreshViaFocus();
    await wait(`!!document.querySelector('${wipRow}')`, "WIP appears when the worktree changes");
    assert.equal(await evaluate(`document.querySelector('${wipRow}').parentElement.nextElementSibling.firstElementChild.dataset.commit`), head);
    assert.ok(await evaluate("!!document.querySelector('.wip-node')"), "WIP has a distinct graph node");
    await click(wipRow);
    await wait(patchText(".diff-row.add", "Ligne indexée Vedr"), "HEAD to index patch");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll(".wip-files")].map(group =>
      [group.dataset.area, group.querySelector("h3 span").textContent, group.querySelector("[data-file]")?.title])`), [
      ["staged", "1", "src/auth/session.ts"], ["unstaged", "1", "src/auth/session.ts"], ["untracked", "1", "draft notes.txt"],
    ]);
    await click('[data-area="unstaged"] [data-file]');
    await wait(patchText(".diff-row.del", "Ligne indexée Vedr") + " && " + patchText(".diff-row.add", "Ligne locale Vedr"), "index to worktree patch");
    assert.equal(await evaluate('document.querySelector("[data-file][aria-pressed=true]").closest(".wip-files").dataset.area'), "unstaged");
    await capture("mvp-06-wip");
    await click('[data-area="untracked"] [data-file]');
    await wait(patchText(".diff-row.add", "Brouillon Vedr"), "untracked patch");

    const old = git(fixture, "rev-parse", "v1.8.0^{commit}");
    await click('[data-commit="' + old + '"]');
    await action(`document.querySelector('${wipRow}').dispatchEvent(new MouseEvent("click", {bubbles:true, shiftKey:true}))`);
    await wait(text('.endpoint-link[data-jump="wip"]', "WIP") + " && !!document.querySelector('.file-item')", "commit to WIP in A/B");
    const selectWipFile = (name) => action(`[...document.querySelectorAll("[data-file]")].find(file => file.title === "${name}").click()`);
    await selectWipFile("src/auth/session.ts");
    await wait(patchText(".diff-row.add", "Ligne locale Vedr"), "compare actual worktree contents");
    await capture("mvp-07-comparaison-wip");
    await selectWipFile("draft notes.txt");
    await wait(patchText(".diff-row.add", "Brouillon Vedr"), "comparison includes untracked files");
    await click("[data-action=swap]");
    await wait(patchText(".diff-row.del", "Brouillon Vedr"), "WIP can be origin A");
    assert.equal(await evaluate("document.querySelectorAll('.tabs button').length"), 1);
    assert.deepEqual(await readFile(indexPath), index, "reading WIP leaves the index byte-for-byte identical");
    assert.equal(await readFile(trackedPath, "utf8"), worktreeText);
    assert.equal(await readFile(draftPath, "utf8"), "Brouillon Vedr\n");
    assert.equal(git(fixture, "rev-parse", "HEAD"), head);
    assert.equal(await evaluate("!!document.querySelector('[data-action=discard-tracked], [data-action=restore-file]')"), false, "A/B comparison remains read-only");
    await click(wipRow);
    await wait('!!document.querySelector("[data-area=unstaged] [data-file]")', "open local changes");
    await click('[data-area="unstaged"] [data-file]');
    await wait("!!document.querySelector('[data-action=restore-file]:enabled')", "single restore enabled for a tracked file");
    await click("[data-action=restore-file]");
    await wait(text("#restore-description", "version indexée"), "restore confirmation explains the index source");
    assert.ok(await evaluate("document.activeElement?.value === 'cancel'"), "confirmation focuses the safe choice");
    await capture("mvp-08-restauration-fichier");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait("!document.querySelector('#restore-dialog').open", "Escape cancels the confirmation");
    assert.equal(await readFile(trackedPath, "utf8"), worktreeText);
    assert.deepEqual(await readFile(indexPath), index);

    await click("[data-action=restore-file]");
    await click("#confirm-restore");
    await wait(text("#notice", "Fichier restauré"), "restore one file");
    assert.ok(!await evaluate("!!document.querySelector('[data-area=unstaged] [data-file]')"));
    assert.equal(await readFile(trackedPath, "utf8"), original + "\nLigne indexée Vedr\n");
    assert.match(git(fixture, "show", ":src/auth/session.ts"), /Ligne indexée Vedr/);
    await click("[data-action=discard-tracked]");
    await wait(text("#restore-description", "non suivis et ignorés"), "bulk confirmation explains scope");
    await capture("mvp-09-poubelle");
    await click('#restore-dialog [value="cancel"]');
    await wait("!document.querySelector('#restore-dialog').open", "cancel bulk confirmation");
    assert.match(git(fixture, "show", ":src/auth/session.ts"), /Ligne indexée Vedr/);
    const ignored = path.join(fixture, "ignored.log");
    await writeFile(path.join(fixture, ".git/info/exclude"), "*.log\n");
    await writeFile(ignored, "À conserver\n");
    await click("[data-action=discard-tracked]");
    await click("#confirm-restore");
    await wait(text("#notice", "Modifications suivies annulées."), "discard tracked modifications");
    assert.equal(await readFile(trackedPath, "utf8"), original);
    assert.equal(await readFile(draftPath, "utf8"), "Brouillon Vedr\n");
    assert.equal(await readFile(ignored, "utf8"), "À conserver\n");
    assert.equal(git(fixture, "status", "--porcelain"), '?? "draft notes.txt"');
    assert.equal(git(fixture, "rev-parse", "HEAD"), head);
    assert.ok(!await evaluate("!!document.querySelector('[data-action=discard-tracked], [data-action=restore-file]')"), "untracked-only WIP has no destructive actions");
    await rm(draftPath);
    await refreshViaFocus();
    await wait(`!document.querySelector('${wipRow}')`, "WIP disappears when the repository is clean");
    await wait(text("#stash-count", "2"), "stash sidebar count");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll("[data-stash-ref]")].map(row => row.dataset.stashRef)`),
      ["stash@{0}", "stash@{1}"]);
    await click('[data-stash-ref="stash@{0}"]');
    await wait(patchText(".diff-row.add", "newer-stash"), "latest stash diff");
    await click('[data-stash-ref="stash@{1}"]');
    await wait(text(".commit-title", "Ancien stash Vedr") + " && " + patchText(".diff-row.add", "older-stash"), "older stash diff");
    await selectWipFile("draft stash.txt");
    await wait(patchText(".diff-row.add", "Brouillon dans le stash"), "untracked stash diff");
    await capture("mvp-10-stashs");
    await selectWipFile("package.json");
    await wait("!!document.querySelector('[data-action=restore-file]:enabled')", "restore one stash file");
    const stagedPackage = '{"name":"local-staged"}\n';
    const localPackage = '{"name":"local-worktree"}\n';
    await writeFile(stashPackage, stagedPackage);
    git(fixture, "add", "package.json");
    await writeFile(stashPackage, localPackage);
    const stashIndex = await readFile(indexPath);

    await click("[data-action=restore-file]");
    await wait(text("#restore-title", "stash@{1}"), "confirmation identifies the stash");
    assert.ok(await evaluate("document.activeElement?.value === 'cancel'"));
    assert.equal(await evaluate("document.querySelector('#restore-path').textContent"), "package.json");
    await capture("mvp-11-restauration-stash");
    await click('#restore-dialog [value="cancel"]');
    assert.equal(await readFile(stashPackage, "utf8"), localPackage);
    assert.deepEqual(await readFile(indexPath), stashIndex);

    await click("[data-action=restore-file]");
    await click("#confirm-restore");
    await wait(text("#notice", "Fichier restauré depuis le stash"), "restore only the selected stash file");
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"older-stash"}\n');
    assert.deepEqual(await readFile(indexPath), stashIndex);
    assert.equal(git(fixture, "stash", "list", "--format=%H %gd %gs"), stashReflog);
    assert.equal(git(fixture, "status", "--porcelain"), "MM package.json");
    assert.ok(await evaluate(`document.querySelector('[data-stash-ref="stash@{1}"]').getAttribute("aria-pressed") === "true"`));
    await wait(`!!document.querySelector('${wipRow}')`, "restored file is visible in WIP");
    const newDraft = path.join(fixture, "nouveau brouillon.txt");
    await writeFile(newDraft, "Brouillon du WIP\n");
    await click(wipRow);
    await wait("!!document.querySelector('[data-action=create-stash]:enabled')", "create stash from WIP");
    await click("[data-action=create-stash]");
    assert.equal(await evaluate("document.querySelector('#stash-untracked').checked"), false);
    await click('#restore-dialog [value="cancel"]');
    assert.equal(git(fixture, "stash", "list", "--format=%H %gd %gs"), stashReflog);
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"older-stash"}\n');

    const stashMessage = (value) => action("document.querySelector('#stash-message').value = " + JSON.stringify(value));
    await click("[data-action=create-stash]");
    await stashMessage("WIP suivi uniquement");
    await capture("mvp-12-creer-stash");
    await click("#confirm-restore");
    await wait(text("#stash-count", "3") + " && !!document.querySelector('[data-action=create-stash]:enabled') && !document.querySelector('[data-area=staged] [data-file]')",
      "tracked stash created and the WIP still contains the draft");
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(git(fixture, "status", "--short"), '?? "nouveau brouillon.txt"');

    await click("[data-action=create-stash]");
    assert.ok(await evaluate("document.querySelector('#confirm-restore').disabled"), "untracked-only creation requires opting in");
    await click("#stash-untracked");
    await stashMessage("Brouillon seul");
    await click("#confirm-restore");
    await wait(text("#stash-count", "4") + ` && !document.querySelector('${wipRow}')`, "including the untracked file clears the WIP");
    await assert.rejects(readFile(newDraft), { code: "ENOENT" });
    assert.equal(await readFile(ignored, "utf8"), "À conserver\n");
    const stashListAfterCreate = git(fixture, "stash", "list", "--format=%H %gd %gs");

    await click('[data-stash-ref="stash@{1}"]');
    await wait("!!document.querySelector('[data-action=apply-stash]:enabled')", "apply entire stash");
    await click("[data-action=apply-stash]");
    await wait(text("#restore-title", "Réappliquer stash@{1}"), "apply confirmation identifies the stash");
    await capture("mvp-13-reappliquer-stash");
    await click('#restore-dialog [value="cancel"]');
    assert.equal(git(fixture, "status", "--short"), "");
    await click("[data-action=apply-stash]");
    await click("#confirm-restore");
    await wait(text("#notice", "Stash réappliqué et conservé.") + ` && !!document.querySelector('${wipRow}')`, "apply restored tracked changes");
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"older-stash"}\n');
    assert.equal(git(fixture, "show", ":package.json"), stagedPackage.trim());

    await click('[data-stash-ref="stash@{0}"]');
    await wait(patchText(".diff-row.add", "Brouillon du WIP"), "untracked-only stash is inspectable");
    await click("[data-action=apply-stash]");
    await click("#confirm-restore");
    await wait(text("#notice", "Stash réappliqué et conservé.") + " && !!document.querySelector('[data-action=apply-stash]:enabled')", "apply the untracked stash");
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    await click("[data-action=apply-stash]");
    await click("#confirm-restore");
    await wait(text("#notice", "non suivi ou ignoré"), "reapplication protects the existing nontracked file");
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(git(fixture, "stash", "list", "--format=%H %gd %gs"), stashListAfterCreate);
    assert.equal(git(fixture, "rev-parse", "HEAD"), head);
    const stashIdsBeforeDrop = git(fixture, "stash", "list", "--format=%H").split("\n");
    const indexBeforeDrop = await readFile(indexPath);
    await click('[data-stash-ref="stash@{2}"]');
    await wait("!!document.querySelector('[data-action=drop-stash]:enabled')", "drop action for an older stash");
    await click("[data-action=drop-stash]");
    await wait(text("#restore-title", "Supprimer stash@{2}"), "confirm removal of the selected stash");
    assert.ok(await evaluate("document.activeElement?.value === 'cancel'"));
    await capture("mvp-14-supprimer-stash");
    await click('#restore-dialog [value="cancel"]');
    assert.equal(git(fixture, "stash", "list", "--format=%H"), stashIdsBeforeDrop.join("\n"));
    await click("[data-action=drop-stash]");
    await click("#confirm-restore");
    await wait(text("#notice", "Stash supprimé.") + " && " + text("#stash-count", "3"), "remove one entry and renumber the list");
    assert.equal(git(fixture, "stash", "list", "--format=%H"),
      stashIdsBeforeDrop.filter((_, offset) => offset !== 2).join("\n"));
    assert.deepEqual(await readFile(indexPath), indexBeforeDrop);
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"older-stash"}\n');
    assert.ok(await evaluate("document.querySelector('#inspector').hidden"), "deleted stash inspector closes");

    const stashIdsBeforePop = git(fixture, "stash", "list", "--format=%H").split("\n");
    await click('[data-stash-ref="stash@{0}"]');
    await wait("!!document.querySelector('[data-action=pop-stash]:enabled')", "Pop available on the selected stash");
    await click("[data-action=pop-stash]");
    await wait(text("#restore-title", "Pop sur stash@{0}"), "Pop confirmation identifies the stash");
    await capture("mvp-15-pop-stash");
    await click("#confirm-restore");
    await wait(text("#notice", "non suivi ou ignoré"), "failed Pop protects the existing nontracked file");
    assert.equal(git(fixture, "stash", "list", "--format=%H"), stashIdsBeforePop.join("\n"));
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");

    await rm(newDraft);
    await click("[data-action=pop-stash]");
    await click("#confirm-restore");
    await wait(text("#notice", "Stash réappliqué puis supprimé.") + " && " + text("#stash-count", "2"), "successful Pop applies and drops the entry");
    assert.equal(git(fixture, "stash", "list", "--format=%H"), stashIdsBeforePop.slice(1).join("\n"));
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(git(fixture, "show", ":package.json"), stagedPackage.trim());
    assert.equal(git(fixture, "rev-parse", "HEAD"), head);
    await click(wipRow);
    const indexAction = "[data-action=index-file]";
    const stageLabel = (label) => `document.querySelector('${indexAction}:enabled')?.textContent === "${label}"`;
    const wipFile = (area, filename) => action(
      `[...document.querySelectorAll('[data-area="${area}"] [data-file]')].find(row => row.title === "${filename}").click()`);
    const newDraftName = path.basename(newDraft);
    await wait("!!document.querySelector('[data-area=untracked] [data-file]')", "open WIP after Pop");
    await wipFile("untracked", newDraftName);
    await wait(stageLabel("Indexer"), "untracked file can be staged");
    await click(indexAction);
    await wait(stageLabel("Désindexer") + " && " + text(".file-heading", newDraftName), "stage moves the file to the index");
    assert.equal(git(fixture, "show", ":nouveau brouillon.txt"), "Brouillon du WIP");
    await click(indexAction);
    await wait(stageLabel("Indexer") + " && " + text(".file-heading", newDraftName), "unstage moves the selected file back");
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(git(fixture, "diff", "--cached", "--name-only"), "package.json");

    await wipFile("staged", "package.json");
    await wait(stageLabel("Désindexer"), "tracked staged file can be unstaged");
    await click(indexAction);
    await wait(stageLabel("Indexer") + " && !document.querySelector('[data-action=create-commit]')", "commit unavailable when the index is empty");
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"older-stash"}\n');
    const indexBlock = '[data-action="index-selection"]:not([data-line])';
    const indexLine = '[data-action="index-selection"][data-line]';
    const rawGit = (...args) => execFileSync("/usr/bin/git", ["-C", fixture, ...args], { encoding: "utf8" });
    const originalPackage = rawGit("show", "HEAD:package.json");
    const draftLine = '  "brouillon": true,\n';
    const worktreePackage = "{\n" + draftLine + '  "name":"older-stash"\n}\n';
    const committedPackage = '{\n  "name":"older-stash"\n}\n';
    const clickDraftLine = () => evaluate("[...document.querySelectorAll('.diff-row.add')].find(row => row.textContent.includes(" +
      JSON.stringify('"brouillon"') + ")).querySelector(" + JSON.stringify(indexLine) + ").click()");
    await wait(text(indexBlock, "Indexer le bloc"), "a tracked text diff offers partial staging");
    await click("[data-diff-mode=split]:enabled");
    await wait("!!document.querySelector('.diff-mode-split .diff-split-cell .index-line')", "Split offers partial staging in WIP");
    await writeFile(stashPackage, worktreePackage);
    await click(indexBlock);
    await wait(text("#notice:not([hidden])", "Le diff a changé") + " && " + patchText(".diff-row.add", '"brouillon"'), "stale diff is rejected and refreshed");
    assert.equal(rawGit("diff", "--cached", "--name-only"), "");
    await capture("mvp-16-indexation-partielle");
    await clickDraftLine();
    await wait(text(indexBlock, "Indexer le bloc") + " && !!document.querySelector('[data-area=staged] [data-file]')", "staging one line keeps the unstaged file open");
    assert.equal(rawGit("show", ":package.json"), originalPackage + draftLine);
    await click(indexBlock);
    await wait(text(indexBlock, "Désindexer le bloc"), "staging the remainder opens the indexed diff");
    assert.equal(rawGit("show", ":package.json"), worktreePackage);
    await clickDraftLine();
    await wait(text(indexBlock, "Désindexer le bloc") + " && !!document.querySelector('[data-area=unstaged] [data-file]')", "unstaging one line keeps the staged file open");
    assert.equal(rawGit("show", ":package.json"), committedPackage);
    assert.equal(await readFile(stashPackage, "utf8"), worktreePackage);
    await writeFile(stashPackage, '{"name":"still-local"}\n');
    await refreshViaFocus();
    await wait("!!document.querySelector('[data-area=unstaged] [data-file]') && !!document.querySelector('[data-action=create-commit]:enabled')", "WIP shows the newer unstaged version");
    await click("[data-action=create-commit]");
    await wait("document.activeElement?.id === 'commit-message'", "commit dialog focuses the message");
    assert.ok(await evaluate("document.querySelector('#confirm-restore').disabled"), "a commit message is required");
    const commitMessage = "Ajuste le package depuis Vedr\n\n# Le détail du commit";
    await action("const field = document.querySelector('#commit-message'); field.value = " + JSON.stringify(commitMessage) +
      "; field.dispatchEvent(new Event('input',{bubbles:true}));");
    await capture("mvp-16-creer-commit");
    await click('#restore-dialog [value="cancel"]');
    assert.equal(git(fixture, "rev-parse", "HEAD"), head);
    await click("[data-action=create-commit]");
    assert.equal(await evaluate("document.querySelector('#commit-message').value"), commitMessage, "the draft survives cancellation");
    await click("#confirm-restore");
    await wait(text("#notice", "Commit créé") + " && " + text(".is-selected", "Ajuste le package depuis Vedr"), "new commit appears in the graph");
    assert.equal(git(fixture, "rev-parse", "HEAD^"), head);
    assert.equal(git(fixture, "log", "-1", "--format=%B"), commitMessage);
    assert.equal(rawGit("show", "HEAD:package.json"), committedPackage);
    assert.equal(git(fixture, "diff", "--cached", "--name-only"), "");
    assert.equal(await readFile(stashPackage, "utf8"), '{"name":"still-local"}\n');
    assert.equal(await readFile(newDraft, "utf8"), "Brouillon du WIP\n");
    assert.equal(git(fixture, "status", "--short"), 'M package.json\n?? "nouveau brouillon.txt"');
    assert.ok(await evaluate(`!!document.querySelector('${wipRow}')`));
    git(fixture, "restore", "--", "package.json");
    const remoteReset = '[data-reference="origin/fix/session-timeout"]';
    const localTip = git(fixture, "rev-parse", "HEAD");
    const remoteTip = git(fixture, "rev-parse", "refs/remotes/origin/fix/session-timeout");
    assert.notEqual(localTip, remoteTip);
    await branchSearch("origin/fix/session-timeout");
    await doubleClick(remoteReset);
    await wait("document.querySelector('#checkout-dialog').open", "existing local branch needs confirmation");
    assert.ok(await evaluate(text("#checkout-description", "origin/fix/session-timeout")));
    assert.equal(git(fixture, "rev-parse", "HEAD"), localTip);
    await click('#checkout-dialog [value="cancel"]');
    await wait("!document.querySelector('#checkout-dialog').open", "reset cancelled");
    assert.equal(git(fixture, "rev-parse", "HEAD"), localTip);
    await doubleClick(remoteReset);
    await wait("document.querySelector('#checkout-dialog').open", "confirmation opens again");
    const createBranch = '#checkout-dialog [value="create"]';
    assert.ok(await evaluate(`document.querySelector(${JSON.stringify(createBranch)}).disabled`));
    await action(`const name = document.querySelector('#checkout-new-name'); name.value = 'review/session';
      name.dispatchEvent(new Event('input', { bubbles: true }));`);
    await click(createBranch);
    await wait(text("#branch-label", "review/session"), "custom branch becomes active");
    assert.equal(git(fixture, "rev-parse", "HEAD"), remoteTip);
    assert.equal(git(fixture, "rev-parse", "refs/heads/fix/session-timeout"), localTip);
    assert.equal(git(fixture, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"),
      "origin/fix/session-timeout");
    await wait("!!document.querySelector('[data-stash-ref]')", "sidebar finishes refreshing after branch creation");
    await doubleClick(remoteReset);
    await wait("document.querySelector('#checkout-dialog').open", "existing branch still offers reset");
    await click('#checkout-dialog [value="reset"]');
    await wait(text("#branch-label", "fix/session-timeout"), "confirmed checkout activates the original branch");
    assert.equal(git(fixture, "rev-parse", "refs/heads/fix/session-timeout"), remoteTip);
    const linked = path.join(temp, "worktree lié");
    git(fixture, "worktree", "add", linked, "main");
    await wait("!!document.querySelector('[data-stash-ref]')", "sidebar finishes refreshing after reset");
    await branchSearch("origin/main");
    await doubleClick('[data-reference="origin/main"]');
    await wait("document.querySelector('#checkout-dialog').open", "remote branch offers opening its worktree");
    assert.ok(await evaluate(text("#checkout-description", "worktree lié")));
    assert.ok(await evaluate("document.querySelector('#checkout-dialog [value=reset]').hidden"));
    await click('#checkout-dialog [value="open"]');
    await wait(text("#repo-name", "worktree lié"), "linked worktree becomes the open repository");
    assert.ok(await evaluate(text("#branch-label", "main")));
    assert.ok(checkoutChangedTo("fix/session-timeout"), "opening a linked worktree preserves the original checkout");

    await branchSearch("fix/session-timeout");
    await doubleClick('[data-reference="fix/session-timeout"]');
    await wait("document.querySelector('#checkout-dialog').open", "local branch offers opening its other worktree");
    assert.ok(await evaluate("document.querySelector('#checkout-dialog [value=create]').hidden"));
    await click('#checkout-dialog [value="open"]');
    await wait(text("#repo-name", "transit-api"), "opening the original worktree switches the view back");
    assert.equal(events.length, 0, "no uncaught runtime errors");
    assert.ok(Date.now() - start < 60000);
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("shared commit tips expand without shifting the graph and target the chosen reference", async () => {
  const temp = await mkdtemp("/private/tmp/vedr-ref-list-");
  const fixture = path.join(temp, "transit-api");
  let browser;
  try {
    execFileSync(path.join(root, "scripts/fixture.sh"), [fixture], { stdio: "pipe" });
    const git = (...args) => execFileSync("/usr/bin/git", ["-C", fixture, ...args], { encoding: "utf8" }).trim();
    git("branch", "alpha/long-branch-name-for-checkout");
    git("tag", "release-3.12.16-rc.0");
    git("update-ref", "refs/remotes/team/review", "HEAD");
    for (const tag of ["v2", "v2-rc", "v2-rc-extra-long-name-which-must-wrap-in-small-windows", "v2-test"]) {
      git("tag", tag, "HEAD~11");
    }
    browser = await launchBrowser(temp, fixture);
    const { cdp, evaluate, wait, click, capture, events } = browser;
    const move = async (selector) => {
      const point = await evaluate(`(() => {
        const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
      return point;
    };
    const press = async (point, button, clickCount = 1) => {
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button, clickCount });
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button, clickCount });
    };
    await wait("!!document.querySelector('#welcome-open:enabled')", "welcome");
    await click("#welcome-open");
    await wait("document.querySelector('.ref-stack .extra-refs')?.textContent === '+3'", "one badge and three additional names");
    const ready = "!!document.querySelector('[data-stash-ref], #stash-list .branch-empty:not([role=status])')";
    await wait(ready, "repository ready");
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.ref-stack:has(.head) .ref-name'), n => n.textContent)"), ["fix/session-timeout"]);
    const rows = "Array.from(document.querySelectorAll('.commit'), r => r.getBoundingClientRect().y)";
    const before = await evaluate(rows);
    await capture("refs-compact");
    await move(".ref-stack .head");
    await wait("document.querySelectorAll('.ref-list button').length === 4", "hover the primary");
    await move(".ref-list [data-tag]");
    assert.deepEqual(await evaluate(rows), before);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.ref-list .ref-name'), n => n.textContent)"),
      ["fix/session-timeout", "alpha/long-branch-name-for-checkout", "team/review", "release-3.12.16-rc.0"]);
    await capture("refs-expanded");
    await move(".commit .message");
    await wait("!document.querySelector('.ref-list')", "leave the list");
    await move(".extra-refs");
    await wait("!!document.querySelector('.ref-list')", "hover the counter");
    await press(await move(".ref-list [data-tag]"), "right");
    await wait("window.__vedrTestContextMenu?.groups.flat().some(i => i.action === 'copy-tag')", "tag context menu");
    assert.ok(!await evaluate("window.__vedrTestContextMenu.groups.flat().some(i => i.action === 'push')"));
    await move(".extra-refs");
    await press(await move('.ref-list [data-local-branch^="alpha/"]'), "right");
    await wait("window.__vedrTestContextMenu.groups.flat().some(i => i.action === 'rename' && i.label.includes('alpha/'))", "other branch context menu");
    await move(".extra-refs");
    const branch = await move('.ref-list [data-local-branch^="alpha/"]');
    await press(branch, "left");
    await delay(55);
    await press(branch, "left", 2);
    await wait("document.querySelector('.ref-stack .head')?.dataset.localBranch === 'alpha/long-branch-name-for-checkout'", "double click changes active branch");
    assert.equal(git("branch", "--show-current"), "alpha/long-branch-name-for-checkout");
    await wait(ready, "repository refreshed after checkout");
    await move(".commit .message");
    await evaluate("document.querySelector('.commit:has(.ref-stack)').focus()");
    const key = (key, modifiers = 0) => cdp("Input.dispatchKeyEvent", { type: "keyDown", key, modifiers });
    await key("ArrowDown", 1);
    await wait("document.activeElement.matches('.ref-list button.head')", "open with keyboard");
    await key("ArrowDown");
    assert.equal(await evaluate("document.activeElement.dataset.localBranch"), "fix/session-timeout");
    await key("Escape");
    assert.ok(await evaluate("!document.querySelector('.ref-list') && document.activeElement.matches('.commit')"));
    await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.querySelector('[data-tag=v2]').scrollIntoView({block:'end'})");
    await move("[data-tag=v2]");
    await wait("!!document.querySelector('.ref-list.opens-up')", "expand upwards at the bottom of the graph");
    assert.ok(await evaluate(`(() => {
      const panel = document.querySelector('.ref-list');
      const bounds = document.querySelector('#graph-scroll').getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1 && panel.clientWidth === panel.scrollWidth;
    })()`), "long tags wrap within the graph");
    await capture("refs-up");
    await move(".column-bar");
    await evaluate("document.querySelector('#graph-scroll').scrollTop = 0");
    await wait("!document.querySelector('.ref-list')", "scroll dismisses references");
    await move(".extra-refs");
    const tag = await move(".ref-list [data-tag]");
    await press(tag, "left");
    await press(tag, "left", 2);
    await wait("document.querySelector('#branch-label').textContent.includes('HEAD détachée')", "double-click tag detaches HEAD");
    assert.equal(git("branch", "--show-current"), "");
    assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "release-3.12.16-rc.0"));
    assert.deepEqual(events, []);
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("ordered Git rewrites and multi-level Undo/Redo in Chrome", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-rewrite-ui-");
  const fixture = path.join(temp, "vedr-rewrite");
  let browser;
  try {
    execFileSync(path.join(root, "scripts/rewrite-fixture.sh"), [fixture], { stdio: "pipe" });
    const git = (...args) => execFileSync("/usr/bin/git", ["-C", fixture, ...args], { encoding: "utf8" }).trim();
    const savedRefs = () => git("rev-parse", "rewrite-original", "rewrite-source", "rewrite-onto", "rewrite-base");
    const refs = savedRefs();
    const scenario = await readFile(path.join(root, "tests/rewrite-scenario.js"), "utf8");
    browser = await launchBrowser(temp, fixture);
    const { evaluate, wait, click, capture, events } = browser;
    await wait("!!document.querySelector('#welcome-open:enabled')", "welcome for rewrite fixture");
    await click("#welcome-open");
    await wait("document.querySelector('#repo-name')?.textContent === 'vedr-rewrite'", "open rewrite fixture");
    await evaluate(scenario);
    await browser.cdp("Runtime.addBinding", { name: "vedrRewriteCheck" });
    browser.on("Runtime.bindingCalled", ({ name, payload }) => {
      if (name !== "vedrRewriteCheck") return;
      Promise.resolve().then(async () => {
        if (payload === "unchanged") {
          execFileSync(path.join(root, "scripts/verify-rewrite.sh"), [fixture, "unchanged"], { stdio: "pipe" });
          assert.equal(savedRefs(), refs);
          return;
        }
        await capture("chrome-" + payload);
        if (payload === "rewrite-rebase") {
          await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
          const fits = await evaluate(`(() => {
            const menu = document.querySelector("#rewrite-menu-button").getBoundingClientRect();
            const apply = document.querySelector("#rewrite-apply").getBoundingClientRect();
            return document.documentElement.scrollWidth === innerWidth && menu.right <= innerWidth && apply.right <= innerWidth;
          })()`);
          assert.ok(fits, "rewrite controls fit the 900 px viewport");
          await capture("chrome-rewrite-rebase-900");
          await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        }
      }).then(
        () => evaluate("globalThis.vedrRewriteCheckDone()"),
        (error) => evaluate("globalThis.vedrRewriteCheckDone(" + JSON.stringify(String(error)) + ")"),
      ).catch(() => {});
    });
    const result = await evaluate(`(() => {
      const check = (name) => new Promise((resolve, reject) => {
        globalThis.vedrRewriteCheckDone = (error) => error ? reject(Error(error)) : resolve();
        globalThis.vedrRewriteCheck(name);
      });
      return globalThis.vedrRewriteScenario(check, () => check("unchanged"));
    })()`, 40000);
    assert.equal(result.initial, git("rev-parse", "rewrite-original"));
    assert.equal(result.rebased, git("rev-parse", "HEAD"));
    assert.equal(git("rev-parse", result.cherry + "~2"), result.initial);
    assert.equal(git("log", "-2", "--format=%s", result.cherry), "Apporte alpha\nApporte bravo");
    assert.equal(git("show", result.cherry + ":source-a.txt"), "alpha");
    assert.equal(git("show", result.cherry + ":source-b.txt"), "bravo");
    assert.equal(savedRefs(), refs);
    execFileSync(path.join(root, "scripts/verify-rewrite.sh"), [fixture], { stdio: "pipe" });
    const shared = path.join(fixture, "shared.txt");
    await writeFile(shared, "version indexée\n");
    git("add", "shared.txt");
    await writeFile(shared, "version locale\n");
    await writeFile(path.join(fixture, "draft.txt"), "brouillon\n");
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await wait("!!document.querySelector('[data-commit=wip]')", "dirty worktree appears");
    await evaluate("globalThis.vedrRewriteScenario(() => {}, undefined, true)");
    assert.equal(git("rev-parse", "HEAD"), result.rebased);
    assert.equal(git("show", ":shared.txt"), "version indexée");
    assert.equal(await readFile(shared, "utf8"), "version locale\n");
    assert.equal(await readFile(path.join(fixture, "draft.txt"), "utf8"), "brouillon\n");
    assert.equal(events.length, 0, "no uncaught runtime errors");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("private Git Push, Pull and Clone via the real Rust session in Chrome", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-network-ui-");
  let fixture;
  let browser;
  try {
    fixture = await makeNetworkFixture(temp);
    browser = await launchBrowser(temp, fixture.local, fixture.env);
    const { evaluate, capture, events } = browser;
    await browser.wait("!!document.querySelector('#welcome-open:enabled')", "network test starts at welcome");
    await evaluate(await readFile(path.join(root, "tests/network-scenario.js"), "utf8"));
    await browser.cdp("Runtime.addBinding", { name: "vedrNetworkCheck" });
    browser.on("Runtime.bindingCalled", ({ name, payload }) => {
      if (name !== "vedrNetworkCheck") return;
      Promise.resolve().then(() => {
        if (payload.startsWith("capture:")) return capture("chrome-" + payload.slice(8));
        fixture.check(payload);
      }).then(
        () => evaluate("globalThis.vedrNetworkCheckDone()"),
        (error) => evaluate("globalThis.vedrNetworkCheckDone(" + JSON.stringify(String(error)) + ")"),
      ).catch(() => {});
    });
    await evaluate(`(() => {
      const check = (name) => new Promise((resolve, reject) => {
        globalThis.vedrNetworkCheckDone = (error) => error ? reject(Error(error)) : resolve();
        globalThis.vedrNetworkCheck(name);
      });
      return globalThis.vedrNetworkScenario(${JSON.stringify(fixture.scenario)}, {
        check, capture: (name) => check("capture:" + name), welcome: true,
      });
    })()`, 50000);
    fixture.verifyRequests();
    assert.equal(events.length, 0, "no uncaught runtime errors");
  } finally {
    await browser?.close();
    await fixture?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
