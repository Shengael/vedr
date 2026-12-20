import assert from "node:assert/strict";
import test from "node:test";
import { ansiToHtml } from "../prototype/terminal.mjs";

test("ansiToHtml strips DECKPAM/DECKPNM (ESC = / ESC >) and private CSI modes cleanly", () => {
  const zshPrompt =
    "\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m   \r \r\x1b[0m\x1b[27m\x1b[24m\x1b[J" +
    "\x1b]7;file://host/Users/dev/appAuth\x07" +
    "\x1b[38;5;39m~/Doc/w/l/appAuth\x1b[0m " +
    "\x1b[38;5;170mrelease/0.27.0\x1b[0m " +
    "\x1b[38;2;74;222;128m❯\x1b[0m " +
    "\x1b[K\x1b[10C\x1b[90m17:51:50\x1b[0m\x1b[18D" +
    "\x1b[?2004h\x1b=";
  const html = ansiToHtml(zshPrompt);
  const text = html.replace(/<[^>]+>/g, "");
  assert.ok(!text.includes("="), "ESC = must never leak '=' into terminal output: " + text);
  assert.ok(!text.includes("%"), "PROMPT_SP '%' must be erased by CR + ED: " + text);
  assert.ok(text.includes("~/Doc/w/l/appAuth"), "Path preserved");
  assert.ok(text.includes("release/0.27.0"), "Branch preserved");
  assert.ok(text.includes("❯"), "Prompt arrow preserved");
  assert.ok(text.includes("17:51:50"), "RPROMPT preserved");
  // Ensure 38;5;39 was interpreted as 256-color blue (rgb), NOT ignored or misread as ANSI 39 reset
  assert.ok(html.includes("rgb(0,175,255)"), "256-color SGR 38;5;39 rendered accurately");
  assert.ok(html.includes("rgb(74,222,128)"), "TrueColor SGR 38;2;74;222;128 rendered accurately");
});

test("ansiToHtml handles carriage-return overwrites, backspace and surrogate pairs", () => {
  assert.equal(ansiToHtml("50%\r100%"), "100%");
  assert.equal(ansiToHtml("abx\b \bc"), "abc");
  assert.equal(ansiToHtml("icon: \u{F024B} ok\x1b(B\x1b>"), "icon: \u{F024B} ok");
});
