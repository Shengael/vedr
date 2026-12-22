import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { applyTheme, themes } from "../prototype/themes.mjs";

test("theme options select matching stylesheet palettes", async () => {
  const palette = await readFile(new URL("../prototype/themes.css", import.meta.url), "utf8");
  const ids = themes.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, [
    "vedr", "vedr-light",
    ...["neutral", "chat", "grove", "ocean", "ember", "iris"].flatMap((family) => [
      family + "-dark",
      family + "-light",
    ]),
  ]);
  assert.match(palette, /:root\s*\{\s*color-scheme: dark;/);
  for (const id of ids.slice(1)) {
    assert.ok(palette.includes(`[data-theme="${id}"] {`), id);
  }
  const lightSchemes = palette.match(/([^{}]+)\{\s*color-scheme: light;/)?.[1];
  for (const id of ids.filter((id) => id.endsWith("-light"))) {
    assert.ok(lightSchemes?.includes(`[data-theme="${id}"]`), id);
  }
});

test("applying themes updates the document and normalizes unsupported preferences", (context) => {
  const dataset = {};
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { dataset } } });
  context.after(() => Reflect.deleteProperty(globalThis, "document"));
  for (const { id } of themes) {
    assert.equal(applyTheme(id), id);
    assert.equal(dataset.theme, id);
  }
  for (const invalid of ["toString", "", "ocean", null, undefined, {}]) {
    assert.equal(applyTheme(invalid), "vedr");
    assert.equal(dataset.theme, "vedr");
  }
});
