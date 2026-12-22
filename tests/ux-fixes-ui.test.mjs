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

function initRepo(dir, fileName) {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Luis Valdez");
  git(dir, "config", "user.email", "luis@affluences.com");
  git(dir, "config", "commit.gpgsign", "false");
  execFileSync("sh", ["-c", `echo "hello" > "${path.join(dir, fileName)}"`]);
  git(dir, "add", ".");
  git(dir, "commit", "-m", "Init " + path.basename(dir));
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
    source: `window.__vedrChooseCalls = 0; window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'commit_context_menu') { window.__menu = args; return null; }
      if (command === 'choose_repository') window.__vedrChooseCalls++;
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
  const realClick = async (selector) => {
    const pos = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    assert.ok(pos && pos.w > 0 && pos.h > 0, "Element must be visibly clickable: " + selector);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
  };
  return {
    cdp, evaluate, wait, realClick, events,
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

test("UX fixes: Profile dropdown stays open, Workspace creation, Searchable Repo Switcher & Full Preferences", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-ux-");
  const wsRoot = path.join(temp, "work");
  const repoA = path.join(wsRoot, "affDeploy");
  const repoB = path.join(wsRoot, "sensors-service");
  await mkdir(repoA, { recursive: true });
  await mkdir(repoB, { recursive: true });
  initRepo(repoA, "deploy.yml");
  initRepo(repoB, "sensor.ts");

  let ghPolls = 0;
  const mockGitLab = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v4/user") {
      res.end(JSON.stringify({ username: "luis", name: "Luis Valdez" }));
      return;
    }
    if (req.method === "POST" && req.url === "/login/device/code") {
      res.end(
        JSON.stringify({
          device_code: "dev-ui-1",
          user_code: "VEDR-4242",
          verification_uri: "https://github.com/login/device",
          expires_in: 600,
          interval: 1,
        })
      );
      return;
    }
    if (req.method === "POST" && req.url === "/login/oauth/access_token") {
      ghPolls++;
      if (ghPolls === 1) {
        res.end(JSON.stringify({ error: "authorization_pending" }));
      } else {
        res.end(JSON.stringify({ access_token: "gho_ui_device_ok", token_type: "bearer", scope: "repo,read:user" }));
      }
      return;
    }
    if (req.url === "/user") {
      res.end(JSON.stringify({ login: "Shengael", name: "Luis Valdez" }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  mockGitLab.listen(0, "127.0.0.1");
  await once(mockGitLab, "listening");
  const forgeUrl = "http://127.0.0.1:" + mockGitLab.address().port;

  let browser;
  try {
    browser = await launch(temp, repoA, {
      VEDR_CONFIG_DIR: path.join(temp, "cfg"),
      VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"),
      VEDR_TEST_NO_OPEN: "1",
      VEDR_TEST_FAST_POLL: "1",
    });
    await browser.wait("document.querySelector('#profile-switcher-btn')?.textContent.includes('Affluences')", "Profile switcher rendered");

    // 1. REAL mouse click on ● Affluences ▾ must open #profile-dropdown and keep it visibly open!
    await browser.realClick("#profile-switcher-btn");
    await browser.wait(
      "!document.querySelector('#profile-dropdown').hidden && document.querySelector('#profile-dropdown').getBoundingClientRect().height > 80",
      "Profile dropdown visibly stays open after real click"
    );

    // Switch to Shengael via real click, then back to Affluences
    await browser.realClick('[data-select-profile="shengael"]');
    await browser.wait("document.querySelector('#profile-switcher-btn').textContent.includes('Shengael')", "Switched to Shengael");
    await browser.realClick("#profile-switcher-btn");
    await browser.wait("!document.querySelector('#profile-dropdown').hidden", "Profile dropdown reopens");
    await browser.realClick('[data-select-profile="affluences"]');
    await browser.wait("document.querySelector('#profile-switcher-btn').textContent.includes('Affluences')", "Switched back to Affluences");

    // Create a Workspace from the Hub toolbar (+ Workspace…)
    await browser.realClick("#hub-new-workspace");
    await browser.wait("document.querySelector('#workspace-dialog').open", "Workspace dialog opened from Hub toolbar");
    await browser.evaluate(`
      document.querySelector('#ws-name').value = 'Affluences Work';
      document.querySelector('#ws-root').value = ${JSON.stringify(wsRoot)};
      document.querySelector('#workspace-dialog form').requestSubmit();
    `);
    await browser.wait("document.querySelectorAll('.hub-repo-row').length >= 2", "Workspace scanned affDeploy & sensors-service");

    // Open affDeploy from Hub
    await browser.realClick(`[data-hub-open=${JSON.stringify(repoA)}]`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'affDeploy'", "affDeploy opened");

    // 2. Click #open-repository -> MUST open searchable quick-switcher popover, NOT Finder!
    const chooseBefore = await browser.evaluate("window.__vedrChooseCalls");
    await browser.realClick("#open-repository");
    await browser.wait(
      "!document.querySelector('#repo-switcher-popover').hidden && document.activeElement?.id === 'repo-switcher-search'",
      "Searchable repo quick-switcher opens and focuses search input"
    );
    assert.equal(await browser.evaluate("window.__vedrChooseCalls"), chooseBefore, "Clicking repo selector must NOT call choose_repository Finder dialog");

    // Filter to 'sensors' and press Enter -> opens sensors-service directly!
    await browser.evaluate(`
      const input = document.querySelector('#repo-switcher-search');
      input.value = 'sensors';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await browser.wait("document.querySelectorAll('.repo-switcher-item').length === 1 && document.querySelector('.repo-switcher-item').textContent.includes('sensors-service')", "Search filters to sensors-service");
    await browser.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await browser.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await browser.wait("document.querySelector('#repo-name').textContent === 'sensors-service'", "Enter switches directly to sensors-service");

    // Click #open-repository -> click 'Voir tous les dépôts' -> opens Hub
    await browser.realClick("#open-repository");
    await browser.wait("!document.querySelector('#repo-switcher-popover').hidden", "Switcher opens again");
    await browser.realClick('[data-switcher-action="view-all"]');
    await browser.wait("!document.querySelector('#repo-hub').hidden", "View all repositories opens Hub");

    // Return to sensors-service tab
    await browser.realClick(`.repo-tab-select[data-tab-select="tab:${repoB}"]`);
    await browser.wait("!document.querySelector('#repository-view').hidden", "Returned to sensors-service");

    // 3. Full Preferences view via gear icon (#settings-btn) + Integrations + Repo Git Hooks!
    await browser.realClick("#settings-btn");
    await browser.wait("!document.querySelector('#settings-view').hidden", "Settings view opens via gear icon");

    await browser.realClick('[data-settings-nav="ui"]');
    await browser.wait("document.querySelectorAll('#theme-picker [data-family]').length === 7", "Every theme is selectable");
    await browser.realClick('[data-scheme="system"]');
    await browser.cdp("Emulation.setEmulatedMedia", {features: [{name:"prefers-color-scheme",value:"light"}]});
    await browser.wait("document.documentElement.dataset.theme === 'vedr-light'", "System theme follows light appearance");
    await browser.cdp("Emulation.setEmulatedMedia", {features: [{name:"prefers-color-scheme",value:"dark"}]});
    await browser.wait("document.documentElement.dataset.theme === 'vedr'", "System theme follows dark appearance");
    const preview = await browser.evaluate(`
      (() => {
        for (const selector of ['[data-family=chat]', '[data-scheme=light]', '[data-family=grove]', '[data-family=ocean]']) {
          document.querySelector(selector).click();
        }
        return [document.documentElement.dataset.theme, getComputedStyle(document.documentElement).colorScheme, document.activeElement?.dataset.family === 'ocean'];
      })()
    `);
    assert.deepEqual(preview, ["ocean-light", "light", true]);
    await browser.wait("document.querySelector('#settings-feedback')?.textContent.includes('enregistrées')", "Latest theme saved");
    assert.equal(await browser.evaluate("window.__TAURI__.core.invoke('settings_request', {request:{action:'getSettings'}}).then(s => s.theme)"), "ocean-light");

    // Navigate to Integrations -> GitLab Self-Managed -> connect mock GitLab & test!
    await browser.realClick('[data-settings-nav="integrations"]');
    await browser.wait("document.querySelector('[data-int-provider=\"gitlab-self\"]') !== null", "Integrations sub-nav rendered");
    await browser.realClick('[data-int-provider="gitlab-self"]');
    await browser.evaluate(`
      document.querySelector('#set-integration-form input[name="name"]').value = 'Affluences GitLab';
      document.querySelector('#set-integration-form input[name="baseUrl"]').value = ${JSON.stringify(forgeUrl)};
      document.querySelector('#set-integration-form input[name="token"]').value = 'glpat-ux';
      document.querySelector('#set-integration-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('[data-int-test]') !== null", "GitLab account connected in Keychain");
    await browser.realClick("[data-int-test]");
    await browser.wait("document.querySelector('#settings-feedback')?.textContent.includes('@luis')", "GitLab token verified against API");

    // Test Browser OAuth flow (GitHub Enterprise Device Flow) in Integrations UI!
    await browser.realClick('[data-int-provider="github-enterprise"]');
    await browser.evaluate(`
      window.__VEDR_FAST_POLL = true;
      document.querySelector('#set-oauth-form input[name="name"]').value = 'Shengael OAuth';
      document.querySelector('#set-oauth-form input[name="baseUrl"]').value = ${JSON.stringify(forgeUrl)};
      document.querySelector('#set-oauth-form input[name="clientId"]').value = 'Ov23liTestClient';
      document.querySelector('#set-oauth-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('#oauth-user-code')?.textContent === 'VEDR-4242'", "GitHub Device Flow shows VEDR-4242 code");
    await browser.wait(
      "document.querySelector('#settings-feedback')?.textContent.includes('@Shengael') && document.querySelector('.int-status-badge')?.textContent.includes('OAuth')",
      "GitHub OAuth Device Flow completes automatically and saves to Keychain"
    );

    // Navigate to Repo-Specific Git Hooks -> set .husky/_ -> verify real .git/config!
    await browser.realClick('[data-settings-nav="repo-hooks"]');
    await browser.wait("document.querySelector('#repo-hooks-path') !== null", "Repo Git Hooks panel rendered");
    await browser.evaluate(`
      document.querySelector('#repo-hooks-path').value = '.husky/_';
      document.querySelector('#set-repo-hooks-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('#settings-feedback')?.textContent.includes('Git Hooks')", "Git Hooks saved");
    assert.equal(git(repoB, "config", "--local", "--get", "core.hooksPath"), ".husky/_");

    // Exit Preferences -> returns to sensors-service!
    await browser.realClick("#settings-exit");
    await browser.wait("document.querySelector('#settings-view').hidden && !document.querySelector('#repository-view').hidden", "Exit Preferences returns to repo view");

    const accounts = () => browser.evaluate("window.__TAURI__.core.invoke('profile_request', {request:{action:'getState'}}).then(s => s.accounts.map(a => a.id))");
    const connected = await accounts();
    assert.equal(connected.length, 2);
    await browser.realClick("#profile-switcher-btn");
    await browser.realClick('[data-select-profile="shengael"]');
    await browser.wait("!document.body.inert && !document.querySelector('#repo-hub').hidden && document.querySelector('#profile-switcher-btn').textContent.includes('Shengael')", "Empty profile opens its own hub");
    assert.equal(await browser.evaluate("document.querySelectorAll('.repo-tab-select, .hub-repo-row').length"), 0);
    assert.deepEqual(await accounts(), []);
    await browser.realClick("#profile-switcher-btn");
    await browser.realClick('[data-select-profile="affluences"]');
    await browser.wait("!document.body.inert && !document.querySelector('#repository-view').hidden && document.querySelector('#repo-name').textContent === 'sensors-service'", "Active repository restored");
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.repo-tab-select')].map(b => b.dataset.tabSelect)"), ["tab:" + repoA, "tab:" + repoB]);
    assert.deepEqual(await accounts(), connected);
    await browser.wait("document.querySelector('#notice:not([hidden])')?.textContent.includes('Affluences')", "Profile change confirmation");
    await delay(4700);
    await browser.wait("document.querySelector('#notice').hidden", "Confirmation dismissed automatically");

    // Native macOS menu event opens Preferences!
    await browser.evaluate("window.dispatchEvent(new CustomEvent('vedr:app-menu', { detail: { action: 'settings' } }))");
    await browser.wait("!document.querySelector('#settings-view').hidden", "Native macOS menu event opens Preferences");

    await browser.realClick('[data-settings-nav="integrations"]');
    await browser.wait("!!document.querySelector('[data-int-provider=github-enterprise]')", "Integrations are loaded");
    await browser.realClick('[data-int-provider="github-enterprise"]');
    await browser.wait("!!document.querySelector('[data-int-test]')", "Original profile has a GitHub integration");
    for (const [profile, count] of [["shengael", 0], ["affluences", 1]]) {
      await browser.evaluate(`(() => {
        const select = document.querySelector('#settings-profile-select');
        select.value = '${profile}';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await browser.wait(`!document.body.inert && !document.querySelector('#settings-view').hidden &&
        document.querySelector('#set-integration-form input[name=profileId]')?.value === '${profile}' &&
        document.querySelectorAll('[data-int-test]').length === ${count}`, "Preferences follow " + profile);
    }
    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    mockGitLab.close();
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("Bug fixes: branch indentation, branch delete, active worktree removal, switcher filtering & resize layout", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-bugs-");
  const wsRoot = path.join(temp, "work");
  const repoMain = path.join(wsRoot, "appAuth");
  const wtLive = path.join(wsRoot, "appAuth-wt-live");
  const wtToDelete = path.join(wsRoot, "appAuth-wt-del");
  await mkdir(repoMain, { recursive: true });
  initRepo(repoMain, "auth.js");

  // Add release/0.27.0 (merged), feat/unmerged (unmerged commit), and feat/to-delete-menu (merged)
  git(repoMain, "branch", "release/0.27.0");
  git(repoMain, "branch", "feat/menu-del");
  git(repoMain, "checkout", "-b", "feat/unmerged");
  await writeFile(path.join(repoMain, "extra.js"), "export const x = 1;\n");
  git(repoMain, "add", ".");
  git(repoMain, "commit", "-m", "Unmerged branch commit");
  git(repoMain, "checkout", "main");

  // Create two linked worktrees inside wsRoot
  git(repoMain, "worktree", "add", "-b", "wt/live", wtLive);
  git(repoMain, "worktree", "add", "-b", "wt/del", wtToDelete);

  let browser;
  try {
    browser = await launch(temp, repoMain, {
      VEDR_CONFIG_DIR: path.join(temp, "cfg"),
      VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"),
      VEDR_TEST_NO_OPEN: "1",
    });

    // Create workspace scanning wsRoot (contains repoMain + wtLive + wtToDelete)
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null && document.querySelector('#profile-switcher-btn')?.textContent.includes('Affluences')", "Hub ready");
    await browser.evaluate(`
      document.querySelector('#hub-new-workspace').click();
      document.querySelector('#ws-name').value = 'Work';
      document.querySelector('#ws-root').value = ${JSON.stringify(wsRoot)};
      document.querySelector('#workspace-dialog form').requestSubmit();
    `);
    await browser.wait("document.querySelectorAll('.hub-repo-row').length >= 3", "Workspace scanned repo + worktrees");

    // Open appAuth
    await browser.realClick(`[data-hub-open=${JSON.stringify(repoMain)}]`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appAuth'", "appAuth opened");
    await browser.wait("document.querySelector('#worktrees-count')?.textContent === '3'", "3 worktrees listed");

    // 1. Branch tree indentation: `release` folder must be indented inside `Locales`
    const indent = await browser.evaluate(`(() => {
      const group = document.querySelector('.branch-group[data-folder="branch"] > summary');
      const folder = document.querySelector('.branch-folder[data-folder="branch/release"] > summary');
      const leaf = document.querySelector('[data-local-branch="main"]');
      const gPad = parseFloat(getComputedStyle(group).paddingLeft);
      const fPad = parseFloat(getComputedStyle(folder).paddingLeft);
      const lPad = parseFloat(getComputedStyle(leaf).paddingLeft);
      return { gPad, fPad, lPad };
    })()`);
    assert.ok(indent.fPad > indent.gPad + 10, `Folder 'release' (${indent.fPad}px) must be indented inside Locales (${indent.gPad}px)`);
    assert.ok(indent.lPad > indent.fPad, `Sibling leaf 'main' (${indent.lPad}px) aligns with folder icon after chevron (${indent.fPad}px)`);

    // 2. Delete unmerged branch via inline trash button -> re-prompts with force (-D) -> deletes cleanly
    await browser.evaluate(`
      const folder = document.querySelector('.branch-folder[data-folder="branch/feat"]');
      if (folder) folder.open = true;
    `);
    await browser.wait("document.querySelector('[data-branch-action=\"delete\"][data-branch-key=\"branch:feat/unmerged\"]') !== null", "Delete button rendered on local branch");
    await browser.evaluate("document.querySelector('[data-branch-action=\"delete\"][data-branch-key=\"branch:feat/unmerged\"]').click()");
    await browser.wait("document.querySelector('#delete-branch-form') !== null", "Delete branch confirmation dialog opens");
    // First submit with force unchecked -> should reopen dialog with error & force checked
    await browser.evaluate("document.querySelector('#delete-branch-form').requestSubmit()");
    await browser.wait("document.querySelector('#delete-branch-form input[name=\"force\"]')?.checked === true", "Unmerged branch re-prompts with force (-D) checked");
    await browser.evaluate("document.querySelector('#delete-branch-form').requestSubmit()");
    await browser.wait("document.querySelector('[data-local-branch=\"feat/unmerged\"]') === null", "Unmerged branch deleted after force confirm");
    assert.equal(git(repoMain, "branch", "--list", "feat/unmerged"), "", "Git branch feat/unmerged removed");

    // Also delete merged branch via right-click context menu
    await browser.evaluate(`
      const leaf = document.querySelector('[data-local-branch="feat/menu-del"]');
      const r = leaf.getBoundingClientRect();
      leaf.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 }));
    `);
    await browser.wait("window.__menu?.groups.flat().some(item => item.action === 'delete' && item.label.includes('feat/menu-del'))", "Native branch menu targets the clicked branch");
    await browser.evaluate("window.dispatchEvent(new CustomEvent('vedr:commit-menu', {detail:{...window.__menu, action:'delete'}}))");
    await browser.wait("document.querySelector('#delete-branch-form') !== null", "Delete dialog opens from context menu");
    await browser.evaluate("document.querySelector('#delete-branch-form').requestSubmit()");
    await browser.wait("document.querySelector('[data-local-branch=\"feat/menu-del\"]') === null", "Merged branch deleted via context menu");

    // 3. Project selector (#repo-switcher-popover) must NOT show worktrees (only main repos)
    await browser.realClick("#open-repository");
    await browser.wait("!document.querySelector('#repo-switcher-popover').hidden", "Switcher opens");
    const switcherTexts = await browser.evaluate(`[...document.querySelectorAll('.repo-switcher-item')].map(el => el.dataset.switchPath)`);
    assert.ok(switcherTexts.includes(repoMain), "Main repo appAuth appears in project selector");
    assert.ok(!switcherTexts.includes(wtLive), "Live worktree must NOT appear in project selector");
    assert.ok(!switcherTexts.includes(wtToDelete), "Worktree must NOT appear in project selector");
    await browser.realClick("#open-repository"); // close popover

    // 4. Open wtToDelete as the active tab and delete it -> must succeed without ENOENT and switch back to appAuth
    await browser.evaluate(`document.querySelector('[data-wt-open=${JSON.stringify(wtToDelete)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appAuth-wt-del'", "Opened worktree tab");
    await browser.wait(`document.querySelector('[data-wt-remove=${JSON.stringify(wtToDelete)}]') !== null`, "Remove button available on active worktree");
    await browser.evaluate(`document.querySelector('[data-wt-remove=${JSON.stringify(wtToDelete)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'appAuth'", "Switched back to main repo after deleting active worktree");
    await browser.wait("document.querySelector('#worktrees-count')?.textContent === '2'", "Worktrees count updated to 2");
    const noticeText = await browser.evaluate("document.querySelector('#notice')?.textContent || ''");
    assert.ok(!noticeText.includes("os error 2"), "Must not show os error 2: " + noticeText);

    // 5. Resize viewport to 900x700 and inspector to min 260px -> all inspector & toolbar options stay inside bounds
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate("document.querySelector('[data-commit]:not([data-commit=\"wip\"])').click()");
    await browser.wait("!document.querySelector('#inspector').hidden && document.querySelector('[data-action=\"open-central-diff\"]') !== null && document.querySelector('[data-action=\"reset-commit\"]') !== null", "Inspector opened with all commit actions");
    await browser.evaluate("document.documentElement.style.setProperty('--inspector-width', '260px')");
    await delay(100);
    const layoutCheck = await browser.evaluate(`(() => {
      const insp = document.querySelector('#inspector').getBoundingClientRect();
      const inspBtns = [...document.querySelectorAll('#inspector .inspector-head button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.textContent.trim() || b.getAttribute('aria-label'), w: r.width, h: r.height, inside: r.left >= insp.left - 1 && r.right <= insp.right + 1 };
      });
      const barBtns = [...document.querySelectorAll('#repository-actions button')].map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.id, w: r.width, h: r.height, inside: r.left >= 0 && r.right <= window.innerWidth + 1 };
      });
      return { inspBtns, barBtns };
    })()`);
    assert.ok(layoutCheck.inspBtns.length >= 5, "Inspector header has all action buttons + close");
    for (const btn of layoutCheck.inspBtns) {
      assert.ok(btn.w > 0 && btn.h > 0 && btn.inside, `Inspector button '${btn.label}' clipped on narrow resize: ${JSON.stringify(btn)}`);
    }
    for (const btn of layoutCheck.barBtns) {
      assert.ok(btn.w > 0 && btn.h > 0 && btn.inside, `Toolbar button '${btn.id}' hidden or clipped at 900px: ${JSON.stringify(btn)}`);
    }

    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("Regression: external commit syncs open tab on focus/refresh and Hub footer never overlaps overflowing list", { timeout: 90000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-bugs-1-2-");
  const wsRoot = path.join(temp, "ws-many");
  const mainRepo = path.join(wsRoot, "service-00");
  await mkdir(mainRepo, { recursive: true });
  initRepo(mainRepo, "index.js");

  // Create 28 lightweight repos in the workspace so Repository Management overflows the viewport.
  for (let i = 1; i <= 28; i++) {
    const dir = path.join(wsRoot, `service-${String(i).padStart(2, "0")}`);
    await mkdir(path.join(dir, ".git", "refs", "heads"), { recursive: true });
    await mkdir(path.join(dir, ".git", "objects"), { recursive: true });
    await writeFile(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(
      path.join(dir, ".git", "config"),
      '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = git@gitlab.com:acme/services/service.git\n',
    );
  }

  // Dirty the main repo so WIP appears initially.
  await writeFile(path.join(mainRepo, "index.js"), "export const v = 2;\n");

  let browser;
  try {
    browser = await launch(temp, mainRepo, {
      VEDR_CONFIG_DIR: path.join(temp, "cfg"),
      VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"),
      VEDR_TEST_NO_OPEN: "1",
    });

    // 1. Bug 2: Hub with 29 repos must scroll inside <main.workspace> and keep <footer.status-bar> pinned without overlap.
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null", "Hub ready");
    await browser.evaluate(`
      document.querySelector('#hub-new-workspace').click();
      document.querySelector('#ws-name').value = 'Many';
      document.querySelector('#ws-root').value = ${JSON.stringify(wsRoot)};
      document.querySelector('#workspace-dialog form').requestSubmit();
    `);
    await browser.wait("document.querySelectorAll('.hub-repo-row').length >= 29", "All 29 repos rendered in Hub");
    await browser.cdp("Emulation.setDeviceMetricsOverride", { width: 1200, height: 700, deviceScaleFactor: 1, mobile: false });
    await delay(100);
    const hubGeometry = await browser.evaluate(`(() => {
      const main = document.querySelector('main.workspace').getBoundingClientRect();
      const hub = document.querySelector('#repo-hub');
      const hubRect = hub.getBoundingClientRect();
      const footer = document.querySelector('footer.status-bar').getBoundingClientRect();
      hub.scrollTop = hub.scrollHeight;
      const visibleRows = [...document.querySelectorAll('details[open] .hub-repo-row')];
      const lastRow = visibleRows.at(-1).getBoundingClientRect();
      return {
        innerHeight: window.innerHeight,
        mainBottom: main.bottom,
        hubBottom: hubRect.bottom,
        hubScrollTop: hub.scrollTop,
        hubScrollHeight: hub.scrollHeight,
        hubClientHeight: hub.clientHeight,
        hubScrollable: hub.scrollHeight > hub.clientHeight,
        footerTop: footer.top,
        footerBottom: footer.bottom,
        footerHeight: footer.height,
        visibleRowCount: visibleRows.length,
        lastRowBottom: lastRow.bottom,
      };
    })()`);
    assert.ok(hubGeometry.hubScrollable, `Hub should scroll internally when overflowing: ${JSON.stringify(hubGeometry)}`);
    assert.ok(hubGeometry.footerHeight >= 29 && hubGeometry.footerHeight <= 33, `Footer height must stay ~31px: ${JSON.stringify(hubGeometry)}`);
    assert.ok(Math.abs(hubGeometry.footerBottom - hubGeometry.innerHeight) <= 2, `Footer must sit at viewport bottom: ${JSON.stringify(hubGeometry)}`);
    assert.ok(hubGeometry.footerTop >= hubGeometry.mainBottom - 1, `Footer must not overlap main workspace: ${JSON.stringify(hubGeometry)}`);
    assert.ok(hubGeometry.lastRowBottom <= hubGeometry.footerTop + 1, `Last repo row must not overlap footer: ${JSON.stringify(hubGeometry)}`);

    // 2. Bug 1: Open mainRepo (with WIP), then commit externally -> focus sync updates graph and clears WIP.
    await browser.evaluate(`document.querySelector('[data-hub-open=${JSON.stringify(mainRepo)}]').click()`);
    await browser.wait("document.querySelector('#repo-name').textContent === 'service-00'", "service-00 opened");
    await browser.wait("document.querySelector('[data-commit=\"wip\"]') !== null", "WIP row visible before external commit");

    // Open WIP inspector, then commit externally outside Vedr.
    await browser.evaluate("document.querySelector('[data-commit=\"wip\"]').click()");
    await browser.wait("!document.querySelector('#inspector').hidden", "WIP inspector opened");

    git(mainRepo, "add", "index.js");
    git(mainRepo, "commit", "-m", "External commit visible on focus");

    await browser.evaluate("window.dispatchEvent(new Event('focus'))");
    await browser.wait("document.querySelector('[data-commit=\"wip\"]') === null", "WIP row clears after external commit on focus");
    await browser.wait("document.querySelector('#commit-list').textContent.includes('External commit visible on focus')", "New external commit appears in graph on focus");
    await browser.wait("document.querySelector('#inspector').hidden", "Empty WIP inspector closes automatically");

    // 3. Bug 1: Another external commit + manual Refresh button must also work cleanly.
    await writeFile(path.join(mainRepo, "index.js"), "export const v = 3;\n");
    git(mainRepo, "add", "index.js");
    git(mainRepo, "commit", "-m", "Second external commit via refresh");
    await browser.evaluate("document.querySelector('#refresh-repository').click()");
    await browser.wait("document.querySelector('#commit-list').textContent.includes('Second external commit via refresh')", "Manual refresh loads new commit");

    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
