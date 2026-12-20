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

test("Jalon 5: Launchpad triage + direct Merge, MR/PR graph badge + View changes -> A/B Split Diff, Start branch from issue, Diff search & Avatars", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-j5-");
  const repo = path.join(temp, "alerts-service");
  await mkdir(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Alex Pro");
  git(repo, "config", "user.email", "alex@affluences.com");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(path.join(repo, "alerts.ts"), "export const level = 'info';\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base alerts");
  git(repo, "checkout", "-b", "feat/mr-561");
  await writeFile(path.join(repo, "alerts.ts"), "export const level = 'critical';\n");
  git(repo, "commit", "-am", "Escalate alert level");

  let mergedCalled = false;
  const mockGitLab = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v4/user") {
      res.end(JSON.stringify({ username: "alex", name: "Alex Pro" }));
      return;
    }
    if (req.method === "PUT" && req.url.includes("/merge_requests/561/merge")) {
      mergedCalled = true;
      res.end(JSON.stringify({ state: "merged" }));
      return;
    }
    if (req.url.includes("/groups/affluences%2Faffluences-services/merge_requests")) {
      res.end(
        JSON.stringify([
          {
            iid: 91,
            title: "Group-level watched MR",
            description: "From affluences/affluences-services subgroup",
            state: "opened",
            draft: false,
            author: { username: "teammate2" },
            assignees: [],
            reviewers: [],
            labels: ["services"],
            source_branch: "feat/group-mr",
            target_branch: "main",
            web_url: "http://127.0.0.1/affluences/affluences-services/reports-service/-/merge_requests/91",
            references: { full: "affluences/affluences-services/reports-service!91" },
            updated_at: "2026-12-18T12:10:00Z",
            head_pipeline: { status: "success" },
            detailed_merge_status: "mergeable",
            has_conflicts: false,
          },
        ])
      );
      return;
    }
    if (req.url.includes("/projects/affluences%2Fsensors-service/merge_requests")) {
      res.end(
        JSON.stringify([
          {
            iid: 88,
            title: "Watched project MR",
            description: "Not assigned to me",
            state: "opened",
            draft: false,
            author: { username: "teammate" },
            assignees: [],
            reviewers: [],
            labels: ["sensors"],
            source_branch: "feat/sensors",
            target_branch: "main",
            web_url: "http://127.0.0.1/affluences/sensors-service/-/merge_requests/88",
            references: { full: "affluences/sensors-service!88" },
            updated_at: "2026-12-18T12:00:00Z",
            head_pipeline: { status: "running" },
            detailed_merge_status: "ci_still_running",
            has_conflicts: false,
          },
        ])
      );
      return;
    }
    if (req.url.includes("/merge_requests")) {
      const mrs = mergedCalled
        ? []
        : [
            {
              iid: 561,
              title: "Escalate alert level",
              description: "Alert update",
              state: "opened",
              draft: false,
              author: { username: "alex" },
              reviewers: [{ username: "bob" }],
              labels: ["backend"],
              source_branch: "feat/mr-561",
              target_branch: "main",
              web_url: "http://127.0.0.1/affluences/alerts-service/-/merge_requests/561",
              references: { full: "affluences/alerts-service!561" },
              head_pipeline: { status: "success" },
              detailed_merge_status: "mergeable",
              has_conflicts: false,
              diff_stats: { additions: 1, deletions: 1 },
            },
            {
              iid: 562,
              title: "Draft: refactor queue",
              description: "",
              state: "opened",
              draft: true,
              author: { username: "alex" },
              reviewers: [],
              labels: [],
              source_branch: "feat/queue",
              target_branch: "main",
              web_url: "http://127.0.0.1/affluences/alerts-service/-/merge_requests/562",
              references: { full: "affluences/alerts-service!562" },
              head_pipeline: { status: "failed" },
              has_conflicts: false,
            },
          ];
      res.end(JSON.stringify(mrs));
      return;
    }
    if (req.url.includes("/issues")) {
      res.end(
        JSON.stringify([
          {
            iid: 14,
            title: "Fix token expiry",
            state: "opened",
            author: { username: "alex" },
            assignees: [{ username: "alex" }],
            labels: ["bug"],
            web_url: "http://127.0.0.1/affluences/alerts-service/-/issues/14",
            updated_at: "2026-12-18T10:00:00Z",
          },
        ])
      );
      return;
    }
    res.writeHead(404).end("{}");
  });
  mockGitLab.listen(0, "127.0.0.1");
  await once(mockGitLab, "listening");
  const forgeUrl = "http://127.0.0.1:" + mockGitLab.address().port;
  git(repo, "remote", "add", "origin", forgeUrl + "/affluences/alerts-service.git");

  let browser;
  try {
    browser = await launch(temp, repo, {
      VEDR_CONFIG_DIR: path.join(temp, "cfg"),
      VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"),
    });
    await browser.wait("document.querySelector('#profile-switcher-btn') !== null", "Profile switcher ready");

    // Connect mock GitLab account via unified Preferences -> Integrations
    await browser.evaluate("document.querySelector('#profile-switcher-btn').click()");
    await browser.evaluate("document.querySelector('[data-open-settings=\"integrations\"]').click()");
    await browser.wait("document.querySelector('[data-int-provider=\"gitlab-self\"]') !== null", "Integrations ready");
    await browser.evaluate("document.querySelector('[data-int-provider=\"gitlab-self\"]').click()");
    await browser.wait("document.querySelector('#set-integration-form') !== null", "GitLab PAT form ready");
    await browser.evaluate(`
      document.querySelector('#set-integration-form input[name="name"]').value = 'Affluences GitLab';
      document.querySelector('#set-integration-form input[name="baseUrl"]').value = ${JSON.stringify(forgeUrl)};
      document.querySelector('#set-integration-form input[name="token"]').value = 'glpat-j5';
      document.querySelector('#set-integration-form button[type="submit"]').click();
    `);
    await browser.wait("document.querySelector('[data-int-test]') !== null", "Account saved");
    await browser.evaluate("document.querySelector('#settings-exit').click()");

    // 1. Open Launchpad -> verify Ready to Merge + Draft groups, badge & Open-in-browser button
    await browser.evaluate("document.querySelector('#tab-launchpad').click()");
    await browser.wait("document.querySelector('[data-lp-group=\"ready\"]')?.textContent.includes('Escalate alert level')", "Launchpad Ready to Merge group displays !561");
    await browser.wait("document.querySelector('#launchpad-badge')?.textContent === '1'", "Launchpad badge shows 1 ready MR");
    const openUrlBtn = await browser.evaluate("document.querySelector('[data-lp-group=\"ready\"] [data-lp-open-url]')?.dataset.lpOpenUrl");
    assert.ok(openUrlBtn?.includes("/merge_requests/561"), "Each Launchpad MR card includes an Open-in-browser button with its webUrl");
    await browser.evaluate("document.querySelector('[data-lp-group=\"ready\"] [data-lp-open-url]').click()");

    // 1b. Add a project to Whitelist -> displays watched MR !88 under Projets suivis AND triggers in-app notification bell!
    await browser.evaluate("document.querySelector('#lp-whitelist-toggle').click()");
    await browser.wait("document.querySelector('#lp-wl-input') !== null", "Whitelist panel opens");
    await browser.evaluate(`
      document.querySelector('#lp-wl-input').value = 'affluences/sensors-service';
      document.querySelector('#lp-wl-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('[data-lp-group=\"watched\"]')?.textContent.includes('Watched project MR')", "Whitelisted project MR appears under Projets suivis");
    await browser.wait("document.querySelector('#notifications-badge:not([hidden])')?.textContent === '1'", "In-app notification bell badge counts new MR !88");
    await browser.evaluate("document.querySelector('#notifications-btn').click()");
    await browser.wait("document.querySelector('#notifications-popover:not([hidden])')?.textContent.includes('Watched project MR')", "Notification popover displays new MR");
    await browser.evaluate("document.querySelector('[data-notif-action=\"read-all\"]').click()");
    await browser.wait("document.querySelector('#notifications-badge').hidden === true", "Mark all read clears notification badge");

    // 1c. Whitelist an entire GitLab group (affluences/affluences-services) via live dropdown & instant remove!
    await browser.evaluate(`
      const input = document.querySelector('#lp-wl-input');
      input.focus();
      input.value = 'group:affluences/affluences-services';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#lp-wl-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('[data-lp-group=\"watched\"]')?.textContent.includes('Group-level watched MR')", "Group whitelist fetches subgroup MRs in 1 call");
    await browser.evaluate("document.querySelector('[data-wl-remove=\"group:affluences/affluences-services\"]').click()");
    await browser.wait("!document.querySelector('[data-lp-group=\"watched\"]')?.textContent.includes('Group-level watched MR')", "Removing whitelisted group removes its MRs instantly");

    // 2. Open repo -> verify MR/PR sidebar, Issues sidebar & graph !561 badge
    await browser.evaluate("document.querySelector('#tab-new').click()");
    await browser.wait("document.querySelector('#welcome-open:enabled') !== null", "Hub open");
    await browser.evaluate("document.querySelector('#welcome-open').click()");
    await browser.wait("document.querySelector('#pr-count')?.textContent === '2'", "MR/PR sidebar populated");
    await browser.wait("document.querySelector('.ref.mr-badge')?.textContent === '!561'", "Graph displays !561 badge on branch");

    // 3. View changes in !561 -> opens Vedr A/B comparison & Central Split Diff!
    await browser.evaluate("document.querySelector('[data-pr-view=\"561\"]').click()");
    await browser.wait("document.querySelector('#central-diff-view:not([hidden]) .diff-split-row') !== null && document.querySelector('#central-diff-view').textContent.includes('critical')", "View changes opens MR diff in A/B Split Diff");
    await browser.evaluate("document.querySelector('[data-central-action=\"close\"]').click()");

    // 4. Start branch from issue #14 -> creates & switches to feat/14-fix-token-expiry
    await browser.evaluate("document.querySelector('#issues-group').open = true");
    await browser.evaluate("document.querySelector('[data-issue-branch=\"14\"]').click()");
    await browser.wait("document.querySelector('#branch-label span')?.textContent === 'feat/14-fix-token-expiry'", "Branch created from issue #14");

    // 5. Enable Author Avatars & run Diff Content Search (-S)
    await browser.evaluate("document.querySelector('#columns-button').click()");
    await browser.evaluate("document.querySelector('#opt-avatars').click()");
    await browser.wait("document.querySelector('.author-avatar') !== null", "Author avatars rendered in graph");
    await browser.evaluate("document.querySelector('#rewrite-menu-button').click()");
    await browser.evaluate("document.querySelector('#tool-diff-search').click()");
    await browser.wait("document.querySelector('#ds-query') !== null", "Diff search modal opens");
    await browser.evaluate(`
      document.querySelector('#ds-query').value = 'critical';
      document.querySelector('#diff-content-search-form button[type="submit"]').click();
    `);
    await browser.wait("document.querySelector('[data-ds-commit]')?.textContent.includes('Escalate alert level')", "Diff content search (-S) finds matching commit");
    await browser.evaluate("document.querySelector('[data-ds-close]').click()");

    // 5b. Direct multi-commit Squash ("Squash plusieurs commits…")
    await writeFile(path.join(repo, "alerts.ts"), "export const level = 'critical-1';\n");
    git(repo, "add", "alerts.ts");
    git(repo, "commit", "-m", "Squash part 1");
    await writeFile(path.join(repo, "alerts.ts"), "export const level = 'critical-2';\n");
    git(repo, "add", "alerts.ts");
    git(repo, "commit", "-m", "Squash part 2");
    const countBeforeSquash = Number(git(repo, "rev-list", "--count", "HEAD"));
    await browser.evaluate("document.querySelector('#refresh-repository').click()");
    await browser.wait("[...document.querySelectorAll('[data-commit]')].some(el => el.textContent.includes('Squash part 2'))", "New commits loaded for squash");
    await browser.evaluate("[...document.querySelectorAll('[data-commit]')].find(el => el.textContent.includes('Escalate alert level')).click()");
    await browser.evaluate("document.querySelector('#rewrite-menu-button').click()");
    await browser.evaluate("document.querySelector('#rewrite-squash').click()");
    await browser.wait("document.querySelector('#rewrite-title')?.textContent.includes('Squash de commits') && document.querySelectorAll('[data-rewrite-step]').length === 2", "Squash editor pre-fills 2 commits");
    const squashKinds = await browser.evaluate("[...document.querySelectorAll('[data-rewrite-step]')].map(el => el.dataset.kind)");
    assert.deepEqual(squashKinds, ["reword", "fixup"], "Squash mode auto-sets first commit to reword and subsequent commits to fixup");
    await browser.evaluate("document.querySelector('#rewrite-apply').click()");
    await browser.wait("document.querySelector('#rewrite-dialog')?.open === true", "Squash confirmation opens");
    await browser.evaluate("document.querySelector('[data-rewrite-confirm]').click()");
    await browser.wait("document.querySelector('#rewrite-editor')?.hidden === true && [...document.querySelectorAll('[data-commit]')].some(el => el.textContent.includes('Squash part 1'))", "Squash completes cleanly");
    const countAfterSquash = Number(git(repo, "rev-list", "--count", "HEAD"));
    assert.equal(countAfterSquash, countBeforeSquash - 1, "Two commits squashed into one real Git commit");

    // 6. Direct Merge from Launchpad (2-click safety confirmation)
    await browser.evaluate("document.querySelector('#tab-launchpad').click()");
    await browser.wait("document.querySelector('[data-lp-merge]') !== null", "Merge button visible");
    await browser.evaluate("document.querySelector('[data-lp-merge]').click()");
    await browser.wait("document.querySelector('[data-lp-merge]')?.dataset.lpMergeArmed === 'true'", "First click arms merge confirmation");
    assert.equal(mergedCalled, false, "First click does not merge without confirmation");
    await browser.evaluate("document.querySelector('[data-lp-merge]').click()");
    await browser.wait("document.querySelector('#notice')?.textContent.includes('mergée')", "Direct Merge succeeds after confirmation");
    assert.equal(mergedCalled, true);
    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    mockGitLab.close();
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
