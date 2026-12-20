import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { appPreferences, isAppSettings, preferenceStore } from "../prototype/preferences.mjs";

test("rapid edits serialize and rebase on the server response", async () => {
  const calls = [];
  const store = preferenceStore(async () => ({theme: "vedr", tabSize: 4}), async (snapshot) => {
    calls.push(snapshot);
    return {...snapshot, tabSize: Math.min(8, snapshot.tabSize)};
  });
  await Promise.all([store.save({tabSize: 24}), store.save({theme: "chat-dark"}), store.save({theme: "iris-light"})]);
  assert.deepEqual(calls, [
    {theme: "vedr", tabSize: 24}, {theme: "chat-dark", tabSize: 8}, {theme: "iris-light", tabSize: 8},
  ]);
  assert.deepEqual(await store.load(), calls.at(-1));
});

test("rejected edits never contaminate the next snapshot", async () => {
  let reads = 0;
  const store = preferenceStore(async () => {
    if (++reads === 1) throw Error("load");
    return {theme: "vedr", tabSize: 4};
  }, async (snapshot) => {
    if (snapshot.theme === "iris-dark") throw Error("save");
    return snapshot;
  });
  await assert.rejects(store.load(), /load/);
  const failed = store.save({theme: "iris-dark"});
  const next = store.save({tabSize: 8});
  await assert.rejects(failed, /save/);
  assert.deepEqual(await next, {theme: "vedr", tabSize: 8});
});

test("the IPC guard requires every declared preference and rejects invalid responses", async () => {
  const declaration = await readFile(new URL("../prototype/preferences.d.ts", import.meta.url), "utf8");
  const values = {string: "", boolean: false, number: 0, "Record<string, boolean>": {}};
  const defaults = Object.fromEntries([...declaration.matchAll(/^  (\w+): (.+);$/gm)].map(([, key, type]) => [key, values[type]]));
  assert.ok(isAppSettings(defaults));
  for (const key of Object.keys(defaults)) assert.equal(isAppSettings({...defaults, [key]: null}), false, key);
  assert.equal(isAppSettings({...defaults, repoSkipHooks: {repo: "true"}}), false);
  const store = appPreferences(async () => ({}));
  await assert.rejects(store.load(), /invalide/);
});
