#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
export VEDR_ENV=test
export CARGO_HOME="${CARGO_HOME:-$root/.vedr-cache/cargo}"
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml --no-default-features
node --test tests/release.test.mjs tests/preferences.test.mjs tests/themes.test.mjs tests/graph.test.mjs tests/diff-viewer.test.mjs tests/terminal.test.mjs
case "${1:-}" in
  --ui)
    cargo build --locked --manifest-path src-tauri/Cargo.toml --no-default-features --example ui_bridge
    node --test tests/ui.test.mjs tests/jalon1-ui.test.mjs tests/jalon2-ui.test.mjs tests/jalon3-ui.test.mjs tests/jalon4-ui.test.mjs tests/jalon5-ui.test.mjs tests/ux-fixes-ui.test.mjs
    ;;
esac
