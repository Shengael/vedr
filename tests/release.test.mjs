import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseVersion, manifest } from "../scripts/release.mjs";

test("release tags match the declared version and nightlies are distinct", () => {
  assert.equal(releaseVersion("1.2.9", "v1.2.9"), "1.2.9");
  assert.equal(releaseVersion("1.2.9", "", "42"), "1.2.10-nightly.42");
  assert.throws(() => releaseVersion("1.2.9", "v1.2.10"));
  assert.throws(() => releaseVersion("1.2.9", "", "01"));
  assert.throws(() => releaseVersion("1.2.9", "", undefined));
});

test("manifest binds all four targets to a single tag and requires every package", t => {
  const dir = mkdtempSync(join(tmpdir(), "vedr-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const version = "1.3.0-nightly.4";
  const signature = Buffer.from("comment\nsignature\ntrusted comment: timestamp:0\tversion:" + version + "\nproof").toString("base64");
  const targets = {
    "darwin-x86_64": "app.tar.gz", "darwin-aarch64": "app.tar.gz",
    "linux-x86_64": "AppImage", "windows-x86_64": "exe",
  };
  for (const [platform, ext] of Object.entries(targets)) {
    const file = join(dir, "Vedr-" + platform + "." + ext);
    writeFileSync(file, "fixture");
    writeFileSync(file + ".sig", signature);
    if (platform.startsWith("darwin")) writeFileSync(join(dir, "Vedr-" + platform + ".dmg"), "fixture");
  }
  const result = manifest(version, dir);
  assert.equal(result.version, version);
  assert.equal(Object.keys(result.platforms).length, 4);
  for (const [platform, ext] of Object.entries(targets)) {
    assert.deepEqual(result.platforms[platform], {
      signature, url: `https://github.com/Shengael/vedr/releases/download/v${version}/Vedr-${platform}.${ext}`,
    });
  }
  assert.throws(() => manifest("1.3.0", dir), /Signature incompatible/);
  rmSync(join(dir, "Vedr-windows-x86_64.exe"));
  assert.throws(() => manifest(version, dir), /ENOENT/);
});
