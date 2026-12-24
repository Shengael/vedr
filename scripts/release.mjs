import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const targets = {
  "darwin-aarch64": ["aarch64-apple-darwin", "app,dmg", "macos", "app.tar.gz"],
  "darwin-x86_64": ["x86_64-apple-darwin", "app,dmg", "macos", "app.tar.gz"],
  "windows-x86_64": ["x86_64-pc-windows-msvc", "nsis", "nsis", "exe"],
  "linux-x86_64": ["x86_64-unknown-linux-gnu", "appimage", "appimage", "AppImage"],
};

export function releaseVersion(base, tag, run) {
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw Error("Version de base invalide");
  if (tag) {
    if (tag !== "v" + base) throw Error("Le tag doit correspondre à la version de Vedr");
    return base;
  }
  if (!/^[1-9]\d*$/.test(run)) throw Error("Numéro de nightly invalide");
  return base.replace(/\d+$/, patch => String(Number(patch) + 1)) + "-nightly." + run;
}

function read(path) {
  return readFileSync(path, "utf8").trim();
}

function version() {
  const base = JSON.parse(read("src-tauri/tauri.conf.json")).version;
  const cargo = read("src-tauri/Cargo.toml").match(/^version = "([^"]+)"$/m)?.[1];
  if (base !== cargo) throw Error("Versions Cargo et Tauri différentes");
  return releaseVersion(base, process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : "", process.env.GITHUB_RUN_NUMBER);
}

function build(target, validation) {
  const [triple, bundles, folder, ext] = targets[target];
  const cli = ".vedr-cache/release-tools/node_modules/@tauri-apps/cli/tauri.js";
  const env = { ...process.env };
  if (validation) {
    // Disposable key pair, never written to disk or shared with a production build.
    const keys = execFileSync(process.execPath, [cli, "signer", "generate", "--ci"], { encoding: "utf8" });
    env.TAURI_SIGNING_PRIVATE_KEY = keys.match(/Private:[^\n]*\n(\S+)/)?.[1];
    env.VEDR_UPDATER_PUBLIC_KEY = keys.match(/Public:\s+(\S+)/)?.[1];
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  }
  const pubkey = env.VEDR_UPDATER_PUBLIC_KEY?.trim();
  if (!pubkey || !env.TAURI_SIGNING_PRIVATE_KEY) throw Error("Clés de signature manquantes");
  if (folder === "macos") {
    if (validation) {
      for (const key of Object.keys(env)) if (key.startsWith("APPLE_")) delete env[key];
      env.APPLE_SIGNING_IDENTITY = "-";
    } else if (!env.APPLE_CERTIFICATE || !env.APPLE_ID || !env.APPLE_TEAM_ID || !env.APPLE_PASSWORD) {
      throw Error("Certificat et identifiants de notarisation Apple requis");
    }
  }
  const config = {
    version: version(),
    plugins: { updater: { pubkey } },
    bundle: { createUpdaterArtifacts: true },
    ...(validation ? { identifier: "app.vedr.client.dev", productName: "Vedr Dev" } : {}),
  };
  execFileSync(process.execPath, [cli, "build", "--ci", "--target", triple, "--bundles", bundles,
    "--config", JSON.stringify(config), ...(validation ? ["--features", "dev-env"] : []), "--", "--locked"],
    { env, stdio: "inherit" });

  const root = join("src-tauri/target", triple, "release/bundle");
  if (folder === "macos") {
    const app = join(root, "macos", validation ? "Vedr Dev.app" : "Vedr.app");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
    if (!validation) execFileSync("/usr/bin/xcrun", ["stapler", "validate", app], { stdio: "inherit" });
  }
  const out = validation ? "dist/validation" : "dist/release";
  mkdirSync(out, { recursive: true });
  function collect(dir, suffix, signed) {
    const source = join(root, dir);
    const files = readdirSync(source).filter(name => name.endsWith("." + suffix));
    if (files.length !== 1) throw Error("Paquet absent ou ambigu dans " + source);
    const file = join(source, files[0]);
    const dest = join(out, "Vedr-" + target + "." + suffix);
    copyFileSync(file, dest);
    if (signed) copyFileSync(file + ".sig", dest + ".sig");
  }
  collect(folder, ext, true);
  const verifyEnv = { ...process.env, VEDR_ENV: "test", VEDR_UPDATER_PUBLIC_KEY: pubkey };
  for (const key of Object.keys(verifyEnv)) {
    if (key.startsWith("APPLE_") || key.startsWith("TAURI_SIGNING_")) delete verifyEnv[key];
  }
  execFileSync("cargo", ["run", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--features",
    "release-test", "--example", "verify_update", "--", join(out, "Vedr-" + target + "." + ext), config.version],
    { env: verifyEnv, stdio: "inherit" });
  if (folder === "macos") collect("dmg", "dmg", false);
}

export function manifest(version, directory) {
  const platforms = {};
  for (const [target, [, , folder, ext]] of Object.entries(targets)) {
    const name = "Vedr-" + target + "." + ext;
    const signature = read(join(directory, name + ".sig"));
    const comment = Buffer.from(signature, "base64").toString().split("\n")[2];
    if (!comment?.split("\t").includes("version:" + version)) throw Error("Signature incompatible pour " + target);
    const assets = folder === "macos" ? [name, "Vedr-" + target + ".dmg"] : [name];
    for (const file of assets) {
      const info = statSync(join(directory, file));
      if (!info.isFile() || !info.size) throw Error("Paquet invalide " + file);
    }
    platforms[target] = { signature, url: "https://github.com/Shengael/vedr/releases/download/v" + version + "/" + name };
  }
  return { version, platforms };
}

if (import.meta.main) {
  const [action, target] = process.argv.slice(2);
  if (action === "version") console.log(version());
  else if (action === "manifest") {
    const dir = "dist/release";
    const json = manifest(version(), dir);
    writeFileSync(join(dir, "vedr.json"), JSON.stringify(json, null, 2));
    const sums = readdirSync(dir).filter(name => name !== "SHA256SUMS").sort().map(name =>
      createHash("sha256").update(readFileSync(join(dir, name))).digest("hex") + "  " + name);
    writeFileSync(join(dir, "SHA256SUMS"), sums.join("\n") + "\n");
  } else if (action === "build" || action === "validate") build(target, action === "validate");
  else throw Error("Commande de distribution inconnue");
}
