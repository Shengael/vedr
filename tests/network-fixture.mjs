import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";

const fixtureName = "vedr-network";
const copyName = "vedr-clone";
const publicCopyName = "vedr-clone-public";
const sampleFile = "published.txt";
const remoteFile = "remote-update.txt";
const divergenceFile = "remote-divergence.txt";

function fixturePaths(directory) {
  return {
    local: path.join(directory, fixtureName),
    bare: path.join(directory, "private.git"),
    writer: path.join(directory, "writer"),
    copy: path.join(directory, copyName),
    publicCopy: path.join(directory, publicCopyName),
    home: path.join(directory, "home"),
  };
}

function fixtureEnv(directory) {
  const { home } = fixturePaths(directory);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") &&
      !/^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key))),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    NO_PROXY: "127.0.0.1",
  };
}

function git(directory, ...args) {
  return execFileSync("/usr/bin/git", [
    "-C", directory, "-c", "user.name=Vedr Test", "-c", "user.email=vedr@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], { encoding: "utf8", env: fixtureEnv(path.dirname(directory)), stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function commit(directory, file, content, message) {
  writeFileSync(path.join(directory, file), content + "\n");
  git(directory, "add", "--", file);
  git(directory, "commit", "-qm", message);
  return git(directory, "rev-parse", "HEAD");
}

function startBackend(request, response, parsed, directory, env, user) {
  const backend = spawn("/usr/bin/git", ["http-backend"], {
    env: {
      ...env,
      GIT_PROJECT_ROOT: directory,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: parsed.pathname,
      QUERY_STRING: parsed.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      CONTENT_LENGTH: request.headers["content-length"] ?? "",
      HTTP_GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
      REMOTE_USER: user,
      REMOTE_ADDR: "127.0.0.1",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let headers = Buffer.alloc(0);
  backend.stdin.on("error", () => {});
  request.pipe(backend.stdin);
  backend.stdout.on("data", (chunk) => {
    if (response.headersSent) {
      response.write(chunk);
      return;
    }
    headers = Buffer.concat([headers, chunk]);
    const separator = headers.indexOf("\r\n\r\n");
    if (separator < 0) return;
    let status = 200;
    for (const header of headers.subarray(0, separator).toString("ascii").split("\r\n")) {
      const index = header.indexOf(":");
      const key = header.slice(0, index);
      const value = header.slice(index + 1).trim();
      if (key.toLowerCase() === "status") status = Number(value.split(" ")[0]);
      else response.setHeader(key, value);
    }
    response.writeHead(status);
    response.write(headers.subarray(separator + 4));
    headers = null;
  });
  backend.on("error", () => { if (!response.headersSent) response.writeHead(500).end(); });
  backend.on("close", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
}

export async function makeNetworkFixture(directory) {
  const { home, bare, local } = fixturePaths(directory);
  mkdirSync(home);
  mkdirSync(local);
  mkdirSync(bare);
  const env = fixtureEnv(directory);
  const token = randomBytes(24).toString("hex");
  const authorization = "Basic " + Buffer.from("vedr-test:" + token).toString("base64");
  const key = path.join(home, "loopback-key.pem");
  const cert = path.join(home, "loopback-cert.pem");
  const certConfig = path.join(home, "loopback-cert.cnf");
  writeFileSync(certConfig, `[req]
distinguished_name = subject
x509_extensions = extensions
prompt = no
[subject]
CN = 127.0.0.1
[extensions]
subjectAltName = IP:127.0.0.1
basicConstraints = critical,CA:TRUE
keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign
`);
  execFileSync("/usr/bin/openssl", [
    "req", "-new", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
    "-config", certConfig, "-keyout", key, "-out", cert,
  ], { env, stdio: "pipe" });
  const requests = [];
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    const url = new URL(request.url, "https://127.0.0.1");
    if (!/^\/(?:private|public|blocked)\.git\/(?:info\/refs|git-upload-pack|git-receive-pack)$/.test(url.pathname)) {
      response.writeHead(404).end();
      return;
    }
    const blocked = url.pathname.startsWith("/blocked.git/");
    const anonymous = url.pathname.startsWith("/public.git/");
    const authorizationHeader = request.headers.authorization;
    const authenticated = authorizationHeader === authorization;
    requests.push({ blocked, authenticated, hasAuthorization: Boolean(authorizationHeader), path: url.pathname, method: request.method });
    if (blocked) {
      response.writeHead(403, { "Content-Type": "text/plain" }).end("Access denied");
    } else if (anonymous) {
      if (url.pathname.endsWith("/git-receive-pack") || url.searchParams.get("service") === "git-receive-pack") {
        response.writeHead(403).end();
        return;
      }
      url.pathname = url.pathname.replace("/public.git/", "/private.git/");
      startBackend(request, response, url, directory, env, "");
    } else if (!authenticated) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="Vedr test"' }).end();
    } else {
      startBackend(request, response, url, directory, env, "vedr-test");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const close = async () => {
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
  };
  try {
    const endpoint = "https://127.0.0.1:" + server.address().port;
    const privateUrl = endpoint + "/private.git";
    const blockedUrl = endpoint + "/blocked.git";
    const publicUrl = endpoint + "/public.git";
    const helper = path.join(home, "credential-helper");
    writeFileSync(path.join(home, "token"), token, { mode: 0o600 });
    writeFileSync(helper, `#!/bin/sh
[ "$1" = get ] || exit 0
while IFS= read -r line && [ -n "$line" ]; do
  [ "$line" != 'host=${new URL(endpoint).host}' ] || loopback=1
done
[ "\${loopback:-}" = 1 ] || exit 0
printf 'username=vedr-test\\npassword='
cat "$HOME/token"
printf '\\n'
`, { mode: 0o700 });
    writeFileSync(path.join(home, ".gitconfig"), `[credential]
  helper =
[credential "${endpoint}"]
  helper = "${helper}"
[http "${endpoint}"]
  sslCAInfo = "${cert}"
`);
    git(local, "init", "-q", "--initial-branch=main");
    const initial = commit(local, sampleFile, "première publication", "Première publication");
    git(bare, "init", "-q", "--bare", "--initial-branch=main");
    git(bare, "config", "http.receivepack", "true");
    git(local, "remote", "add", "origin", privateUrl);
    git(local, "remote", "add", "blocked", blockedUrl);
    const scenario = { localName: fixtureName, parent: directory, privateUrl, blockedUrl, publicUrl, copyName, publicCopyName };
    writeFileSync(path.join(directory, "scenario.json"), JSON.stringify(scenario));
    writeFileSync(path.join(directory, "initial"), initial);

    return {
      local, env, scenario, close,
      check(step) { checkNetworkState(directory, step); },
      verifyRequests() {
        assert.ok(requests.some((entry) => entry.blocked), "Git reached the denied endpoint");
        assert.ok(requests.some((entry) => entry.path.startsWith("/private.git/") && !entry.authenticated), "Git received a Basic challenge");
        const publicRequests = requests.filter((entry) => entry.path.startsWith("/public.git/"));
        assert.ok(publicRequests.some((entry) => entry.method === "POST" && entry.path.endsWith("/git-upload-pack")));
        assert.ok(publicRequests.every((entry) => !entry.hasAuthorization), "Public clone stays anonymous");
        for (const service of ["git-receive-pack", "git-upload-pack"]) {
          assert.ok(requests.some((entry) => entry.authenticated && entry.method === "POST" && entry.path.endsWith("/" + service)),
            "Git made an authenticated " + service + " request");
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function checkNetworkState(directory, step) {
  const { local, bare, writer, copy, publicCopy } = fixturePaths(directory);
  const save = (key, value) => writeFileSync(path.join(directory, key), value);
  const read = (key) => readFileSync(path.join(directory, key), "utf8");
  const working = (file) => readFileSync(path.join(local, file), "utf8").trim();
  const head = () => git(local, "rev-parse", "HEAD");
  const remoteHead = () => git(bare, "rev-parse", "refs/heads/main");
  const initial = read("initial");
  const checkClean = () => assert.equal(git(local, "status", "--porcelain"), "");
  switch (step) {
    case "clone-denied":
      assert.equal(existsSync(copy), false, "refused clone leaves no destination");
      break;
    case "push-canceled":
      assert.equal(git(bare, "for-each-ref", "--format=%(refname)"), "", "Cancel leaves the remote unpublished");
      assert.equal(git(local, "for-each-ref", "--format=%(upstream)", "refs/heads/main"), "");
      break;
    case "push-published":
      assert.equal(remoteHead(), initial);
      assert.equal(git(local, "rev-parse", "main@{upstream}"), initial);
      assert.equal(git(local, "config", "branch.main.remote"), "origin");
      assert.equal(git(local, "config", "branch.main.merge"), "refs/heads/main");
      assert.equal(git(bare, "show", "refs/heads/main:" + sampleFile), "première publication");
      git(local, "clone", "-q", bare, writer);
      save("advance", commit(writer, remoteFile, "avance distante", "Avance distante"));
      git(writer, "push", "-q", "origin", "main");
      break;
    case "push-not-fast-forward":
    case "push-denied":
    case "pull-denied":
      assert.equal(head(), initial);
      assert.equal(remoteHead(), read("advance"));
      assert.equal(existsSync(path.join(local, remoteFile)), false);
      checkClean();
      break;
    case "pull-fast-forward":
      assert.equal(head(), read("advance"));
      assert.equal(git(local, "rev-parse", "HEAD^"), initial);
      assert.equal(git(local, "rev-parse", "main@{upstream}"), head());
      assert.equal(working(remoteFile), "avance distante");
      checkClean();
      save("local-divergence", commit(local, "local.txt", "commit local", "Divergence locale"));
      save("remote-divergence", commit(writer, divergenceFile, "divergence distante", "Divergence distante"));
      git(writer, "push", "-q", "origin", "main");
      break;
    case "pull-diverged":
      assert.equal(head(), read("local-divergence"));
      assert.equal(remoteHead(), read("remote-divergence"));
      assert.equal(git(local, "rev-parse", "HEAD^"), read("advance"));
      assert.equal(existsSync(path.join(local, divergenceFile)), false);
      checkClean();
      writeFileSync(path.join(local, sampleFile), "version indexée\n");
      git(local, "add", "--", sampleFile);
      writeFileSync(path.join(local, sampleFile), "version locale\n");
      writeFileSync(path.join(local, "draft.txt"), "brouillon conservé\n");
      break;
    case "pull-dirty":
      assert.equal(head(), read("local-divergence"));
      assert.equal(working("draft.txt"), "brouillon conservé");
      assert.equal(existsSync(path.join(local, divergenceFile)), false);
      assert.equal(git(local, "status", "--porcelain"), "MM published.txt\n?? draft.txt");
      assert.equal(git(local, "show", ":" + sampleFile), "version indexée");
      assert.equal(working(sampleFile), "version locale");
      break;
    case "clone-private":
      assert.equal(git(copy, "rev-parse", "HEAD"), read("remote-divergence"));
      assert.equal(git(copy, "config", "remote.origin.url"), JSON.parse(read("scenario.json")).privateUrl);
      assert.equal(git(copy, "status", "--porcelain"), "");
      assert.equal(readFileSync(path.join(copy, divergenceFile), "utf8"), "divergence distante\n");
      assert.equal(existsSync(path.join(copy, "local.txt")), false);
      assert.equal(head(), read("local-divergence"));
      assert.equal(working("draft.txt"), "brouillon conservé");
      break;
    case "clone-public":
      assert.equal(git(publicCopy, "rev-parse", "HEAD"), read("remote-divergence"));
      assert.equal(git(publicCopy, "config", "remote.origin.url"), JSON.parse(read("scenario.json")).publicUrl);
      assert.equal(readFileSync(path.join(publicCopy, divergenceFile), "utf8"), "divergence distante\n");
      assert.equal(git(publicCopy, "status", "--porcelain"), "");
      break;
    default:
      throw Error("Unknown Git fixture checkpoint " + step);
  }
}

async function runNative(binary, directory) {
  const fixture = await makeNetworkFixture(directory);
  try {
    const child = spawn(binary, [fixture.local], {
      env: { ...fixture.env, VEDR_NATIVE_NETWORK: directory },
      stdio: "inherit",
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 65000);
    try {
      const [code, signal] = await once(child, "exit");
      assert.equal(code, 0, "network smoke test exited with " + (signal ?? code));
      fixture.verifyRequests();
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await fixture.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, argument, value] = process.argv.slice(2);
  if (command === "native") await runNative(argument, value);
  else if (command === "check") checkNetworkState(argument, value);
  else throw Error("Unknown network fixture command");
}
