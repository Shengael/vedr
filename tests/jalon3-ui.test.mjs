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
      if (command === "launchpad_request" && args.request.action === "openExternalUrl") {
        window.releaseUrl = args.request.url;
        return;
      }
      if (command === "update_status") return {version:"1.2.0", enabled:true};
      if (command === "list_updates") return args.page === 1
        ? { versions: ["1.3.0-nightly.7","1.2.0"], more:true }
        : { versions: ["1.1.0"], more:false };
      if (command === "install_update") { window.installTarget = args.version; throw Error("Signature invalide"); }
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
    const dbg = await evaluate("({fb: document.querySelector('#pm-feedback')?.textContent, notice: document.querySelector('#notice')?.textContent, open: document.querySelector('#profiles-dialog')?.open, name: document.querySelector('#pm-profile-form input[name=name]')?.value})");
    assert.fail("Timed out: " + label + " " + JSON.stringify({ dbg, events }));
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

test("Jalon 3: Profile switcher, Identity guardrail before commit, Forge account Keychain & multi-provider Clone", { timeout: 60000 }, async () => {
  const temp = await mkdtemp("/private/tmp/vedr-j3-");
  const repo = path.join(temp, "work", "affluences-api");
  await mkdir(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Wrong Personal");
  git(repo, "config", "user.email", "perso@gmail.com");
  git(repo, "config", "commit.gpgsign", "false");
  await writeFile(path.join(repo, "a.txt"), "hello\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Init");
  await writeFile(path.join(repo, "a.txt"), "changed\n");
  git(repo, "add", "a.txt");

  // Mock GitLab API serving a searchable repo list pointing to our local fixture for clone verification
  const mockForge = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v4/user") {
      res.end(JSON.stringify({ username: "alex", name: "Alex Pro" }));
      return;
    }
    if (req.url.startsWith("/api/v4/projects")) {
      res.end(
        JSON.stringify([
          {
            id: 7,
            name: "affluences-api",
            path_with_namespace: "affluences/affluences-api",
            description: "API Affluences",
            http_url_to_repo: repo,
            ssh_url_to_repo: repo,
            web_url: "https://gitlab.com/affluences/affluences-api",
            visibility: "private",
          },
        ])
      );
      return;
    }
    res.writeHead(404).end("{}");
  });
  mockForge.listen(0, "127.0.0.1");
  await once(mockForge, "listening");
  const forgeUrl = "http://127.0.0.1:" + mockForge.address().port;

  let browser;
  try {
    browser = await launch(temp, repo, {
      VEDR_CONFIG_DIR: path.join(temp, "cfg"),
      VEDR_TEST_KEYCHAIN_DIR: path.join(temp, "kc"),
      VEDR_GIT_CONFIG_GLOBAL: path.join(temp, ".gitconfig"),
      VEDR_SSH_CONFIG: path.join(temp, ".ssh/config"),
    });
    await browser.wait("document.querySelector('#profile-switcher-btn')?.textContent.includes('Affluences')", "Profile switcher renders Affluences");

    // Open Preferences -> Profiles and set Affluences identity email to pro@affluences.com
    await browser.evaluate("document.querySelector('#profile-switcher-btn').click()");
    await browser.evaluate("document.querySelector('[data-open-settings=\"profiles\"]').click()");
    await browser.wait("document.querySelector('[data-set-edit-profile]') !== null", "Profiles section opens");
    await browser.evaluate("document.querySelector('[data-set-edit-profile]').click()");
    await browser.wait("document.querySelector('#set-profile-form') !== null", "Profile editor form opens");
    await browser.evaluate(`
      document.querySelector('#set-profile-form input[name="gitName"]').value = 'Alex Pro';
      document.querySelector('#set-profile-form input[name="gitEmail"]').value = 'pro@affluences.com';
      document.querySelector('#set-profile-form button[type="submit"]').click();
    `);
    await browser.wait("document.querySelector('#settings-feedback')?.textContent.includes('enregistré')", "Profile saved");

    await browser.evaluate("document.querySelector('[data-settings-nav=updates]').click()");
    await browser.wait("document.querySelector('#update-version')?.value === '1.2.0'", "Stable selected");
    assert.equal(await browser.evaluate("document.querySelector('#update-install').disabled"), true);
    await browser.evaluate("document.querySelector('#update-older').click()");
    await browser.wait("document.querySelector('#update-version').options.length === 2", "Previous versions");
    await browser.evaluate(`const chooseVersion = (id, value) => {
        const field = document.getElementById(id);
        field.value = value;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      };
      chooseVersion('update-version', '1.1.0');
      document.querySelector('#update-notes').click();
      document.querySelector('#update-install').click();`);
    assert.equal(await browser.evaluate("window.releaseUrl"), "https://github.com/Shengael/vedr/releases/tag/v1.1.0");
    await browser.wait("window.installTarget === '1.1.0' && document.querySelector('.settings-section').textContent.includes('Signature invalide')", "Rollback failure remains visible");
    await browser.evaluate("chooseVersion('update-channel', 'nightly'); document.querySelector('#update-install').click()");
    await browser.wait("window.installTarget === '1.3.0-nightly.7'", "Explicit nightly target");

    // Connect mock GitLab account in Keychain & test connection via unified Preferences -> Integrations
    await browser.evaluate("document.querySelector('[data-settings-nav=\"integrations\"]').click()");
    await browser.wait("document.querySelector('[data-int-provider=\"gitlab-self\"]') !== null", "Integrations tabs ready");
    await browser.evaluate("document.querySelector('[data-int-provider=\"gitlab-self\"]').click()");
    await browser.wait("document.querySelector('#set-integration-form') !== null", "GitLab PAT form ready");
    await browser.evaluate(`
      document.querySelector('#set-integration-form input[name="name"]').value = 'Mock GitLab';
      document.querySelector('#set-integration-form input[name="baseUrl"]').value = ${JSON.stringify(forgeUrl)};
      document.querySelector('#set-integration-form input[name="token"]').value = 'glpat-demo';
      document.querySelector('#set-integration-form').requestSubmit();
    `);
    await browser.wait("document.querySelector('[data-int-test]') !== null", "GitLab account added");
    await browser.evaluate("document.querySelector('[data-int-test]').click()");
    await browser.wait("document.querySelector('#settings-feedback')?.textContent.includes('@alex')", "GitLab connection tested successfully");
    await browser.evaluate("document.querySelector('#settings-exit').click()");

    // Open repo, click WIP, open Commit dialog -> Identity Guardrail Banner triggers!
    await browser.evaluate("document.querySelector('#welcome-open').click()");
    await browser.wait("document.querySelector('[data-commit=\"wip\"]') !== null", "WIP row visible");
    await browser.evaluate("document.querySelector('[data-commit=\"wip\"]').click()");
    await browser.wait("document.querySelector('[data-action=\"create-commit\"]:enabled') !== null", "Create commit button visible");
    await browser.evaluate("document.querySelector('[data-action=\"create-commit\"]').click()");
    await browser.wait("document.querySelector('#identity-guard-banner:not([hidden])')?.textContent.includes('pro@affluences.com')", "Pre-commit identity mismatch warning banner appears");

    // Click 'Appliquer au dépôt' -> updates local git config & hides banner
    await browser.evaluate("document.querySelector('[data-identity-apply=\"repo\"]').click()");
    await browser.wait("document.querySelector('#identity-guard-banner').hidden === true", "Applying identity resolves mismatch banner");
    assert.equal(git(repo, "config", "--local", "--get", "user.email"), "pro@affluences.com");
    await browser.evaluate("document.querySelector('#restore-dialog [value=\"cancel\"]').click()");

    // Open Clone modal -> switch to GitLab tab -> search remote repos -> verify repo appears!
    await browser.evaluate("document.querySelector('#clone-repository-open').click()");
    await browser.wait("document.querySelector('#network-dialog').open", "Clone modal opens");
    await browser.evaluate("document.querySelector('[data-clone-provider=\"gitlab\"]').click()");
    await browser.wait("document.querySelector('.forge-repo-item')?.textContent.includes('affluences/affluences-api')", "GitLab remote repo search populates picker");
    assert.equal(browser.events.length, 0, "Zero runtime exceptions");
  } finally {
    mockForge.close();
    await browser?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
