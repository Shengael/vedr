# Vedr — Project Instructions

Vedr is a native macOS Git desktop client built with **Rust (edition 2024) + Tauri 2 + WKWebView** and a **zero-bundler ES module frontend** under `prototype/`.

## Architecture & Invariants

- **Zero frontend bundler & strict CSP:** UI files live in `prototype/` (`app.html`, `app.css`, `vedr.css`, `*.mjs`) and are loaded directly by Tauri with a strict CSP (`src-tauri/tauri.conf.json`). Do not introduce npm build steps or inline scripts.
- **Zero extra Cargo crates:** Keep `src-tauri/Cargo.toml` lean and offline-compatible (`--locked`, default `CARGO_HOME="$PWD/.vedr-cache/cargo"`).
  - Git commands run via `/usr/bin/git` with argument arrays (never via shell).
  - Forge HTTP APIs (GitLab REST v4, GitHub REST) run via `/usr/bin/curl` with auth headers over stdin (`--config -`), never in `argv`.
  - Secrets are stored exclusively in macOS Keychain via `/usr/bin/security -i` over stdin (never in plaintext files or `argv`).
  - Integrated terminal uses POSIX `libc::openpty` (`src-tauri/src/terminal.rs`).
- **Tauri 2 window capabilities:** Keep `src-tauri/capabilities/default.json` aligned with window drag/resize/maximize permissions (`core:window:allow-start-dragging`, `core:window:allow-internal-toggle-maximize`, etc.) for the integrated macOS `Overlay` titlebar.

- **Strict frontend checks.** Keep TypeScript strict with checkJs and noEmit, ESLint strictTypeChecked and zero warnings. Update JSDoc and the matching `.d.ts` contracts when Rust IPC responses change.
- **Rust safety.** Keep unsafe code denied by default. Scope unavoidable FFI exceptions to the smallest function, document invariants with `// SAFETY:` and test the safe wrapper. Prefer injected paths or child-process environments for tests.
- **Commit graph ordering.** Keep `Repository::scan` (`src-tauri/src/lib.rs`) on `git log --date-order`: it preserves the strict parent-after-child topological invariant required by `layoutGraph` (`prototype/git-graph.mjs`) while ordering parallel branches chronologically by commit date (avoiding `--topo-order`, which hoists old ancestors above newer branches). Display the commit date (`%ct`) in the graph, never the author date (`%at`), which a rebase leaves behind and makes a correct order look wrong.
- **Diff & file viewer styling.** Keep `.diff-row` gutter padding in `prototype/vedr.css` scoped to direct children (`.diff-row > span, .diff-row > code`) so nested syntax-highlighting token spans (`.tok-*`) inside `<code>` never inherit horizontal padding and inject phantom spaces.
- **Themes.** Define palettes in `prototype/themes.css`, register IDs in `prototype/themes.mjs`, and share component rules through `prototype/design-system.css`. Check the application and demo.

## Strict Environment Isolation (`prod` / `dev` / `test`)

**Never pollute the user's production state** (`~/Library/Application Support/app.vedr.client/` or the real macOS Keychain service `app.vedr.client`) during development or tests:

- **Prod** (`AppEnv::Prod`, default release): config in `~/Library/Application Support/app.vedr.client/`, Keychain service `app.vedr.client`, bundle `dist/Vedr.app`.
- **Dev** (`--features dev-env` or `VEDR_ENV=dev`): config in `~/Library/Application Support/app.vedr.client.dev/`, Keychain service `app.vedr.client.dev`, bundle `dist/Vedr Dev.app` (amber `DEV` badge in UI).
- **Test** (`VEDR_ENV=test`, `#[cfg(test)]`, `ui_bridge`, `scripts/test-native-macos.sh`): isolated temp config (`VEDR_CONFIG_DIR`) and `0600` temp keychain file (`VEDR_TEST_KEYCHAIN_DIR`), plus `open_external_http_url` is a no-op so tests never spawn a browser.
- When writing Rust tests that mutate `VEDR_CONFIG_DIR` or `VEDR_TEST_KEYCHAIN_DIR`, serialize access with a `Mutex` within the test binary to avoid cross-test env races.

## Build & Verification Commands

```sh
# Development checks only. The app loads ES modules directly.
npm ci --strict-peer-deps --ignore-scripts
npm run check:frontend

# Same checks as macOS CI, including all test suites
./scripts/quality.sh

# Rust formatting, Rust tests and Node unit tests
./scripts/test.sh

# Full suite including Chrome E2E tests (real Rust session via ui_bridge)
./scripts/test.sh --ui

# Native macOS WKWebView + Tauri IPC smoke tests (isolated VEDR_ENV=test)
./scripts/test-native-macos.sh

# Build signed macOS app bundles
./scripts/build-macos.sh prod   # -> dist/Vedr.app (app.vedr.client)
./scripts/build-macos.sh dev    # -> dist/Vedr Dev.app (app.vedr.client.dev)
./scripts/build-macos.sh debug  # -> dist/Vedr Debug.app (app.vedr.client.dev)
```

## Key Code Entry Points

- **Backend (`src-tauri/src/`):** `main.rs` (Tauri IPC), `context_menu.rs` (native macOS menu bar & context menus), `session.rs` (multi-repo sessions), `lib.rs` (Git reads/diffs/tree), `worktree.rs` & `index_selection.rs` (WIP/partial staging/commit), `stash.rs`, `rewrite.rs` (cherry-pick/interactive rebase/squash/undo), `network.rs` (clone/fetch/pull/push), `workspace.rs` (hub/workspaces/bounded updater/`AppEnv`), `profiles.rs`, `identity.rs` (`~/.gitconfig`/`includeIf`), `keychain.rs`, `oauth.rs` (GitLab PKCE + GitHub Device Flow), `forge.rs` (GitLab/GitHub APIs), `settings.rs`, `persistence.rs` (atomic JSON writes), `branch_ops.rs` (branch ops/reset/revert/extended undo), `conflicts.rs` (`merge-tree`/guided resolver), `worktree_mgmt.rs`, `terminal.rs` (POSIX PTY), `activity.rs`, `launchpad.rs` (triage/group & project whitelist/in-app notifications/external URL), `advanced_git.rs` (diff search `-S`/`-G`, bisect, submodules, LFS).
- **Frontend (`prototype/`):** `app.html`, `app.mjs`, `app.css`, `vedr.css`, `tabs.mjs`, `repo-hub.mjs`, `repo-switcher.mjs`, `git-graph.mjs`, `branch-tree.mjs`, `diff-viewer.mjs`, `rewrite.mjs`, `network.mjs`, `profiles.mjs`, `settings.mjs`, `preferences.mjs`, `conflicts.mjs`, `terminal.mjs`, `activity.mjs`, `launchpad.mjs`, `mr-pr.mjs`, `advanced-tools.mjs`, `navigation.mjs`, `form-text.mjs`, and `*.d.ts` (IPC contracts).
