#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
export CARGO_HOME="${CARGO_HOME:-$root/.vedr-cache/cargo}"
export VEDR_ENV=test
npm run check:frontend
cargo fmt --manifest-path src-tauri/Cargo.toml --check
for features in --no-default-features --all-features; do
  cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets "$features" -- -D warnings
done
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin vedr
./scripts/test.sh --ui
./scripts/test-native-macos.sh
