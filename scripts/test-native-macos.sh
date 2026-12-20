#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
export CARGO_HOME="${CARGO_HOME:-$root/.vedr-cache/cargo}"
temp=$(mktemp -d "${TMPDIR:-/tmp}/vedr-smoke.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
export VEDR_ENV=test
export VEDR_CONFIG_DIR="$temp/vedr-config"
export VEDR_TEST_KEYCHAIN_DIR="$temp/vedr-keychain"
mkdir -p "$VEDR_CONFIG_DIR" "$VEDR_TEST_KEYCHAIN_DIR"
scripts/fixture.sh "$temp/transit-api"
git -C "$temp/transit-api" clone --bare --quiet . "$temp/origin.git"
git -C "$temp/transit-api" remote set-url origin "$temp/origin.git"
tip=$(git -C "$temp/origin.git" -c user.name="Vedr Test" -c user.email=vedr@example.invalid -c commit.gpgsign=false commit-tree 'refs/heads/main^{tree}' -p refs/heads/main -m "Avance distante")
git -C "$temp/origin.git" update-ref refs/heads/main "$tip"
printf '%s\n' '{' '  "brouillon": true,' '  "name":"transit-api-stash"' '}' > "$temp/transit-api/package.json"
cp "$temp/transit-api/package.json" "$temp/expected-worktree-package.json"
git -C "$temp/transit-api" stash push --quiet -m "Stash natif Vedr"
stash_before=$(git -C "$temp/transit-api" rev-parse refs/stash)
printf '%s\n' '{"name":"transit-api-modifié"}' > "$temp/transit-api/package.json"
echo "Brouillon WKWebView" > "$temp/transit-api/notes-wip.txt"
cargo build --locked --manifest-path src-tauri/Cargo.toml --features native-smoke "$@"
run_native() {
  python3 - "$root/src-tauri/target/debug/vedr" "$1" "$2" <<'PYTHON'
import subprocess
import sys
subprocess.run(sys.argv[1:3], timeout=int(sys.argv[3]), check=True)
PYTHON
}

run_native "$temp/transit-api" 35

cmp "$temp/transit-api/package.json" "$temp/expected-worktree-package.json"
test "$(git -C "$temp/transit-api" rev-parse refs/stash)" = "$stash_before"
test -z "$(git -C "$temp/transit-api" diff --cached --name-only)"
test "$(cat "$temp/transit-api/notes-wip.txt")" = "Brouillon WKWebView"

test "$(git -C "$temp/transit-api" stash list --format=%gd | wc -l | tr -d ' ')" = 1

test "$(git -C "$temp/transit-api" log -1 --format=%s)" = "Commit natif Vedr"
printf '%s\n' '{' '  "name":"transit-api-stash"' '}' > "$temp/expected-committed-package.json"
git -C "$temp/transit-api" show HEAD:package.json > "$temp/committed-package.json"
cmp "$temp/committed-package.json" "$temp/expected-committed-package.json"
test "$(git -C "$temp/transit-api" status --short)" = "$(printf ' M package.json\n?? notes-wip.txt\n')"

scripts/rewrite-fixture.sh "$temp/vedr-rewrite"
rewrite_refs() {
  git -C "$temp/vedr-rewrite" rev-parse rewrite-original rewrite-source rewrite-onto rewrite-base
}
refs_before=$(rewrite_refs)
if [ -n "${VEDR_SCREENSHOTS:-}" ]; then
  mkdir -p "$VEDR_SCREENSHOTS"
  export VEDR_NATIVE_CAPTURE="$VEDR_SCREENSHOTS"
fi
VEDR_NATIVE_REWRITE=1 run_native "$temp/vedr-rewrite" 45
test "$(rewrite_refs)" = "$refs_before"
scripts/verify-rewrite.sh "$temp/vedr-rewrite"

scripts/rewrite-fixture.sh "$temp/vedr-rewrite-wip"
dirty="$temp/vedr-rewrite-wip"
printf '%s\n' 'version indexée' > "$dirty/shared.txt"
git -C "$dirty" add -- shared.txt
printf '%s\n' 'version locale' > "$dirty/shared.txt"
printf '%s\n' brouillon > "$dirty/draft.txt"
VEDR_NATIVE_REWRITE=1 run_native "$dirty" 35
test "$(git -C "$dirty" rev-parse HEAD)" = "$(git -C "$dirty" rev-parse rewrite-original)"
test "$(git -C "$dirty" show :shared.txt)" = "version indexée"
test "$(cat "$dirty/shared.txt")" = "version locale"
test "$(cat "$dirty/draft.txt")" = "brouillon"
test "$(git -C "$dirty" status --porcelain)" = "$(printf 'MM shared.txt\n?? draft.txt\n')"

mkdir "$temp/network"
node tests/network-fixture.mjs native "$root/src-tauri/target/debug/vedr" "$temp/network"
