// Integrated docked bottom PTY terminal (zsh) with multi-tabs & full VT/ANSI rendering.

/** @type {Partial<Record<number, string>>} */
const ANSI_FG = {
  30: "#475569", 31: "#f87171", 32: "#4ade80", 33: "#fbbf24",
  34: "#60a5fa", 35: "#c084fc", 36: "#2dd4bf", 37: "#e2e8f0",
  90: "#64748b", 91: "#fca5a5", 92: "#86efac", 93: "#fde047",
  94: "#93c5fd", 95: "#d8b4fe", 96: "#5eead4", 97: "#f8fafc",
};

/** @type {Partial<Record<number, string>>} */
const ANSI_BG = {
  40: "#1e293b", 41: "#7f1d1d", 42: "#14532d", 43: "#78350f",
  44: "#1e3a8a", 45: "#581c87", 46: "#134e4a", 47: "#cbd5e1",
  100: "#334155", 101: "#991b1b", 102: "#166534", 103: "#92400e",
  104: "#1d4ed8", 105: "#6b21a8", 106: "#115e59", 107: "#f1f5f9",
};

const PALETTE_16 = [
  "#475569", "#f87171", "#4ade80", "#fbbf24", "#60a5fa", "#c084fc", "#2dd4bf", "#e2e8f0",
  "#64748b", "#fca5a5", "#86efac", "#fde047", "#93c5fd", "#d8b4fe", "#5eead4", "#f8fafc",
];

/** @param {number} n */
function color256(n) {
  if (!Number.isInteger(n) || n < 0 || n > 255) return null;
  if (n < 16) return PALETTE_16[n];
  if (n < 232) {
    const idx = n - 16;
    const levels = [0, 95, 135, 175, 215, 255];
    const r = levels[Math.floor(idx / 36) % 6];
    const g = levels[Math.floor(idx / 6) % 6];
    const b = levels[idx % 6];
    return `rgb(${String(r)},${String(g)},${String(b)})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${String(gray)},${String(gray)},${String(gray)})`;
}

/** @param {string} s */
function escHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[/** @type {"&" | "<" | ">" | '"' | "'"} */ (c)]));
}

/** @param {TerminalStyle} st */
function styleKey(st) {
  const fg = st.inverse ? (st.bg || "#0a0c0f") : st.fg;
  const bg = st.inverse ? (st.fg || "#e2e8f0") : st.bg;
  const parts = [];
  if (fg) parts.push("color:" + fg);
  if (bg) parts.push("background:" + bg);
  if (st.bold) parts.push("font-weight:650");
  if (st.dim) parts.push("opacity:0.7");
  if (st.italic) parts.push("font-style:italic");
  if (st.underline) parts.push("text-decoration:underline");
  return parts.join(";");
}

/** @param {string} params @param {TerminalStyle} st */
function applySgr(params, st) {
  if (!params) {
    st.fg = null; st.bg = null; st.bold = false; st.dim = false;
    st.italic = false; st.underline = false; st.inverse = false;
    return;
  }
  const tokens = params.split(";");
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.includes(":")) {
      const sub = tok.split(":").map((v) => (v === "" ? NaN : Number(v)));
      if ((sub[0] === 38 || sub[0] === 48) && sub[1] === 5 && Number.isInteger(sub[2])) {
        const col = color256(sub[2]);
        if (sub[0] === 38) st.fg = col; else st.bg = col;
      } else if ((sub[0] === 38 || sub[0] === 48) && sub[1] === 2) {
        // Colon form may have colorspace id: 38:2::R:G:B or 38:2:R:G:B
        const offset = sub.length >= 6 ? 3 : 2;
        const [r, g, b] = [sub[offset], sub[offset + 1], sub[offset + 2]];
        if ([r, g, b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
          const col = `rgb(${String(r)},${String(g)},${String(b)})`;
          if (sub[0] === 38) st.fg = col; else st.bg = col;
        }
      } else if (sub[0] === 4) {
        st.underline = sub[1] !== 0;
      }
      continue;
    }
    const code = tok === "" ? 0 : Number(tok);
    if (code === 0) {
      st.fg = null; st.bg = null; st.bold = false; st.dim = false;
      st.italic = false; st.underline = false; st.inverse = false;
    } else if (code === 1) {
      st.bold = true;
    } else if (code === 2) {
      st.dim = true;
    } else if (code === 3) {
      st.italic = true;
    } else if (code === 4) {
      st.underline = true;
    } else if (code === 7) {
      st.inverse = true;
    } else if (code === 22) {
      st.bold = false; st.dim = false;
    } else if (code === 23) {
      st.italic = false;
    } else if (code === 24) {
      st.underline = false;
    } else if (code === 27) {
      st.inverse = false;
    } else if (code === 39) {
      st.fg = null;
    } else if (code === 49) {
      st.bg = null;
    } else if (ANSI_FG[code]) {
      st.fg = ANSI_FG[code];
    } else if (ANSI_BG[code]) {
      st.bg = ANSI_BG[code];
    } else if (code === 38 || code === 48) {
      const mode = Number(tokens[i + 1]);
      if (mode === 5 && i + 2 < tokens.length) {
        const col = color256(Number(tokens[i + 2]));
        if (code === 38) st.fg = col; else st.bg = col;
        i += 2;
      } else if (mode === 2 && i + 4 < tokens.length) {
        const r = Number(tokens[i + 2]);
        const g = Number(tokens[i + 3]);
        const b = Number(tokens[i + 4]);
        if ([r, g, b].every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
          const col = `rgb(${String(r)},${String(g)},${String(b)})`;
          if (code === 38) st.fg = col; else st.bg = col;
        }
        i += 4;
      }
    }
  }
}

/** @param {string | null | undefined} raw */
export function ansiToHtml(raw) {
  const input = raw || "";
  if (!input) return "";

  /** @type {{ch: string, style: string}[][]} */
  const lines = [[]];
  let row = 0;
  let col = 0;
  let savedRow = 0;
  let savedCol = 0;
  /** @type {TerminalStyle} */
  const st = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, inverse: false };
  let curStyle = "";

  /** @param {number} r */
  const ensureRow = (r) => {
    while (lines.length <= r) lines.push([]);
  };

  /** @param {string} ch */
  const writeChar = (ch) => {
    ensureRow(row);
    const line = lines[row];
    while (line.length < col) line.push({ ch: " ", style: "" });
    line[col] = { ch, style: curStyle };
    col++;
  };

  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (ch === "\x1b") {
      if (i + 1 >= len) break;
      const next = input[i + 1];

      // CSI: ESC [ params intermediates final
      if (next === "[") {
        let j = i + 2;
        while (j < len && input.charCodeAt(j) >= 0x30 && input.charCodeAt(j) <= 0x3f) j++;
        const params = input.slice(i + 2, j);
        while (j < len && input.charCodeAt(j) >= 0x20 && input.charCodeAt(j) <= 0x2f) j++;
        const inter = input.slice(i + 2 + params.length, j);
        if (j >= len) break;
        const cmd = input[j];
        i = j + 1;

        const isPrivate = params.startsWith("?") || params.startsWith(">") || params.startsWith("<") || params.startsWith("=");
        if (cmd === "m" && !isPrivate && !inter) {
          applySgr(params, st);
          curStyle = styleKey(st);
        } else if (!isPrivate && !inter) {
          const n = Math.max(1, Number.parseInt(params || "1", 10) || 1);
          const p0 = Number.parseInt(params || "0", 10) || 0;
          if (cmd === "K") {
            ensureRow(row);
            const line = lines[row];
            if (p0 === 0) {
              line.length = Math.min(line.length, col);
            } else if (p0 === 1) {
              for (let k = 0; k < Math.min(col + 1, line.length); k++) line[k] = { ch: " ", style: "" };
            } else if (p0 === 2) {
              line.length = 0;
            }
          } else if (cmd === "J") {
            if (p0 === 2 || p0 === 3) {
              lines.length = 0;
              lines.push([]);
              row = 0;
              col = 0;
            } else if (p0 === 0) {
              ensureRow(row);
              lines[row].length = Math.min(lines[row].length, col);
              lines.length = row + 1;
            }
          } else if (cmd === "C") {
            col += n;
          } else if (cmd === "D") {
            col = Math.max(0, col - n);
          } else if (cmd === "G" || cmd === "`") {
            col = Math.max(0, n - 1);
          } else if (cmd === "A") {
            row = Math.max(0, row - n);
          } else if (cmd === "B") {
            row += n;
            ensureRow(row);
          } else if (cmd === "E") {
            row += n;
            col = 0;
            ensureRow(row);
          } else if (cmd === "F") {
            row = Math.max(0, row - n);
            col = 0;
          } else if (cmd === "H" || cmd === "f") {
            const parts = params.split(";");
            const targetRow = Math.max(1, Number.parseInt(parts[0] || "1", 10) || 1) - 1;
            const targetCol = Math.max(1, Number.parseInt(parts[1] || "1", 10) || 1) - 1;
            row = targetRow;
            col = targetCol;
            ensureRow(row);
          } else if (cmd === "P") {
            ensureRow(row);
            if (col < lines[row].length) lines[row].splice(col, n);
          } else if (cmd === "@") {
            ensureRow(row);
            const blanks = Array.from({ length: n }, () => ({ ch: " ", style: "" }));
            lines[row].splice(col, 0, ...blanks);
          } else if (cmd === "X") {
            ensureRow(row);
            for (let k = col; k < Math.min(col + n, lines[row].length); k++) {
              lines[row][k] = { ch: " ", style: "" };
            }
          } else if (cmd === "s") {
            savedRow = row;
            savedCol = col;
          } else if (cmd === "u") {
            row = savedRow;
            col = savedCol;
            ensureRow(row);
          }
        }
        continue;
      }

      // OSC (ESC ]) or DCS/SOS/PM/APC (ESC P/X/^/_) terminated by BEL or ST (ESC \)
      if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
        let j = i + 2;
        while (j < len) {
          if (input[j] === "\x07") {
            j += 1;
            break;
          }
          if (input[j] === "\x1b" && input[j + 1] === "\\") {
            j += 2;
            break;
          }
          j++;
        }
        i = j;
        continue;
      }

      // 3-byte charset/hash ESC sequences like ESC ( B, ESC ) 0, ESC # 8
      if ("()*+%#".includes(next)) {
        i = Math.min(len, i + 3);
        continue;
      }

      // 2-byte ESC sequences: ESC = (DECKPAM), ESC > (DECKPNM), ESC 7/8, ESC M, etc.
      if (next === "7") {
        savedRow = row;
        savedCol = col;
      } else if (next === "8") {
        row = savedRow;
        col = savedCol;
        ensureRow(row);
      } else if (next === "c") {
        lines.length = 0;
        lines.push([]);
        row = 0;
        col = 0;
      }
      i += 2;
      continue;
    }

    if (ch === "\r") {
      col = 0;
      i++;
      continue;
    }
    if (ch === "\n") {
      row++;
      col = 0;
      ensureRow(row);
      i++;
      continue;
    }
    if (ch === "\b") {
      col = Math.max(0, col - 1);
      i++;
      continue;
    }
    if (ch === "\t") {
      const spaces = 8 - (col % 8);
      for (let s = 0; s < spaces; s++) writeChar(" ");
      i++;
      continue;
    }

    const code = input.codePointAt(i);
    if (code === undefined) break;
    const step = code > 0xffff ? 2 : 1;
    // Strip remaining non-printable C0 control chars & DEL
    if ((code >= 0x00 && code < 0x20) || code === 0x7f) {
      i += step;
      continue;
    }
    writeChar(String.fromCodePoint(code));
    i += step;
  }

  return lines
    .map((line) => {
      // Trim trailing unstyled spaces so RPROMPT/PROMPT_SP padding never leaves excess blank columns
      let end = line.length;
      while (end > 0 && line[end - 1].ch === " " && !line[end - 1].style) end--;
      let html = "";
      let activeStyle = "";
      let chunk = "";
      const flush = () => {
        if (!chunk) return;
        const safe = escHtml(chunk);
        html += activeStyle ? '<span style="' + activeStyle + '">' + safe + "</span>" : safe;
        chunk = "";
      };
      for (let k = 0; k < end; k++) {
        const cell = line[k];
        if (cell.style !== activeStyle) {
          flush();
          activeStyle = cell.style;
        }
        chunk += cell.ch;
      }
      flush();
      return html;
    })
    .join("\n");
}

/** @typedef {{fg: string | null, bg: string | null, bold: boolean, dim: boolean, italic: boolean, underline: boolean, inverse: boolean}} TerminalStyle */
/** @typedef {{id: number, title: string, cwd: string, alive: boolean}} TerminalInfo */
/** @typedef {{spawn: TerminalInfo, poll: {id: number, alive: boolean, data: string}, close: null, write: null, resize: null}} TerminalResults */
/**
 * @param {{
 *   $: import("./git-tools-types.js").Selector,
 *   esc: import("./git-tools-types.js").Escape,
 *   icon: import("./git-tools-types.js").Icon,
 *   invoke?: NonNullable<Window["__TAURI__"]>["core"]["invoke"],
 *   getCwd?: () => string | null | undefined,
 *   onStatus?: import("./git-tools-types.js").Status
 * }} options
 */
export function createTerminalController({ $, esc, icon, invoke, getCwd, onStatus }) {
  const dock = /** @type {HTMLElement | null} */ ($("#terminal-dock"));
  /** @type {(TerminalInfo & {buffer: string})[]} */
  const sessions = [];
  /** @type {number | null} */
  let activeId = null;
  /** @type {number | undefined} */
  let pollTimer;

  /**
   * @template {keyof TerminalResults} Action
   * @param {Action} action
   * @param {Record<string, string | number>} params
   * @returns {Promise<TerminalResults[Action] | null>}
   */
  async function call(action, params) {
    if (!invoke) return null;
    return invoke("terminal_request", { request: { action, ...params } });
  }

  function activeSession() {
    return sessions.find((s) => s.id === activeId) || null;
  }

  function computeSize() {
    const screen = dock?.querySelector("#terminal-screen");
    const width = screen?.clientWidth || dock?.clientWidth || 860;
    const height = screen?.clientHeight || 160;
    const cols = Math.max(40, Math.min(220, Math.floor((width - 24) / 7.4)));
    const rows = Math.max(6, Math.min(60, Math.floor((height - 16) / 17.5)));
    return { cols, rows };
  }

  /** @param {string | null} cwdOverride */
  async function spawnNew(cwdOverride = null) {
    const cwd = cwdOverride || getCwd?.();
    if (!cwd) {
      onStatus?.("Ouvrez un dépôt pour démarrer le terminal intégré.");
      return null;
    }
    try {
      const { cols, rows } = computeSize();
      const info = await call("spawn", { cwd, cols, rows });
      if (!info) return null;
      const entry = { ...info, buffer: "" };
      sessions.push(entry);
      activeId = entry.id;
      show();
      render();
      startPolling();
      focusInput();
      return entry;
    } catch (err) {
      onStatus?.("Impossible de lancer le terminal : " + String(err));
      return null;
    }
  }

  function focusInput() {
    const input = dock?.querySelector("#terminal-input");
    if (input instanceof HTMLInputElement) input.focus();
  }

  function show() {
    if (!dock) return;
    dock.hidden = false;
    startPolling();
  }

  function hide() {
    if (!dock) return;
    dock.hidden = true;
    stopPolling();
  }

  async function toggle() {
    if (!dock) return;
    if (!dock.hidden) {
      hide();
      return;
    }
    if (!sessions.length) {
      await spawnNew();
    } else {
      show();
      render();
      focusInput();
    }
  }

  /** @param {number} id */
  async function closeTab(id) {
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    sessions.splice(idx, 1);
    await call("close", { id }).catch(() => {});
    if (activeId === id) {
      activeId = sessions[Math.min(idx, sessions.length - 1)]?.id || null;
    }
    if (!sessions.length) {
      hide();
    } else {
      render();
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = window.setInterval(() => { void pollTerminal(); }, 80);
  }

  async function pollTerminal() {
    if (!dock || dock.hidden) return;
    const cur = activeSession();
    if (!cur) return;
    try {
      const res = await call("poll", { id: cur.id });
      if (!res) return;
      cur.alive = res.alive;
      if (res.data) {
        cur.buffer = (cur.buffer + res.data).slice(-120000);
        const screen = dock.querySelector("#terminal-screen");
        if (screen) {
          screen.innerHTML = ansiToHtml(cur.buffer);
          screen.scrollTop = screen.scrollHeight;
        }
      }
    } catch {
      // Ignore transient poll errors while closing.
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  }

  /** @param {string} data */
  async function sendData(data) {
    const cur = activeSession();
    if (!cur) return;
    await call("write", { id: cur.id, data }).catch(() => {});
  }

  function render() {
    if (!dock) return;
    const cur = activeSession();
    const tabsHtml = sessions
      .map(
        (s) =>
          '<div class="term-tab' +
          (s.id === activeId ? " is-active" : "") +
          '">' +
          '<button type="button" data-term-select="' +
          String(s.id) +
          '">' +
          icon("terminal", true) +
          "<span>" +
          esc(s.title) +
          "</span></button>" +
          '<button type="button" class="repo-tab-close" data-term-close="' +
          String(s.id) +
          '" aria-label="Fermer le terminal">' +
          icon("close", true) +
          "</button></div>"
      )
      .join("");
    dock.innerHTML =
      '<div class="terminal-resize-handle" role="separator" aria-orientation="horizontal" aria-label="Redimensionner le terminal" tabindex="0"></div>' +
      '<header class="terminal-head">' +
      '<div class="term-tabs">' +
      tabsHtml +
      '<button type="button" class="icon-button" data-term-new aria-label="Nouvel onglet terminal" title="Nouvel onglet terminal">' +
      icon("plus", true) +
      "</button></div>" +
      '<span class="term-cwd" title="' +
      esc(cur?.cwd || "") +
      '">' +
      esc(cur?.cwd || "") +
      "</span>" +
      '<button type="button" class="icon-button" data-term-clear aria-label="Effacer le terminal" title="Effacer l’affichage">' +
      icon("clear", true) +
      "</button>" +
      '<button type="button" class="icon-button" data-term-hide aria-label="Masquer le terminal">' +
      icon("close", true) +
      "</button></header>" +
      '<pre id="terminal-screen" class="terminal-screen" tabindex="0">' +
      ansiToHtml(cur?.buffer || "") +
      "</pre>" +
      '<form id="terminal-cmd-form" class="terminal-input-row">' +
      '<span class="term-prompt" aria-hidden="true">$</span>' +
      '<input id="terminal-input" type="text" aria-label="Commande terminal" placeholder="Saisir une commande (Entrée pour exécuter, Ctrl+C pour interrompre)…" autocomplete="off" spellcheck="false">' +
      '<button type="button" class="button" data-term-sigint title="Envoyer Ctrl+C">^C</button>' +
      "</form>";
    const screen = dock.querySelector("#terminal-screen");
    if (screen) screen.scrollTop = screen.scrollHeight;
  }

  dock?.addEventListener("pointerdown", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest(".terminal-resize-handle")) return;
    event.preventDefault();
    const startY = event.clientY;
    const startH = dock.getBoundingClientRect().height;
    const onMove = (/** @type {PointerEvent} */ moveEv) => {
      const nextH = Math.max(140, Math.min(Math.round(window.innerHeight * 0.65), Math.round(startH + (startY - moveEv.clientY))));
      dock.style.flexBasis = String(nextH) + "px";
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  dock?.addEventListener("click", (event) => {
    const btn = event.target instanceof Element ? event.target.closest("button") : null;
    if (!btn) return;
    if (btn.hasAttribute("data-term-new")) {
      void spawnNew();
    } else if (btn.hasAttribute("data-term-hide")) {
      hide();
    } else if (btn.hasAttribute("data-term-clear")) {
      const cur = activeSession();
      if (cur) {
        cur.buffer = "";
        render();
      }
    } else if (btn.hasAttribute("data-term-sigint")) {
      void sendData("\x03");
    } else if (btn.dataset.termSelect) {
      activeId = Number(btn.dataset.termSelect);
      render();
      focusInput();
    } else if (btn.dataset.termClose) {
      void closeTab(Number(btn.dataset.termClose));
    }
  });

  dock?.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement) || event.target.id !== "terminal-cmd-form") return;
    event.preventDefault();
    const input = dock.querySelector("#terminal-input");
    if (!(input instanceof HTMLInputElement)) return;
    const cmd = input.value;
    input.value = "";
    void sendData(cmd + "\n");
  });

  dock?.addEventListener("keydown", (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void sendData("\x03");
    } else if (event.ctrlKey && event.key.toLowerCase() === "d") {
      event.preventDefault();
      void sendData("\x04");
    }
  });

  /** @type {number | undefined} */
  let resizeTimer;
  window.addEventListener("resize", () => {
    if (!dock || dock.hidden || !activeSession()) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const cur = activeSession();
      if (!cur || dock.hidden) return;
      const { cols, rows } = computeSize();
      call("resize", { id: cur.id, cols, rows }).catch(() => {});
    }, 120);
  });

  return {
    toggle,
    spawnNew,
    show,
    hide,
    sendData,
    isOpen: () => Boolean(dock && !dock.hidden),
  };
}
