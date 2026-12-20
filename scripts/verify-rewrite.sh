#!/bin/sh
set -eu
cd "${1:?Indiquez le dépôt réécrit.}"
export LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
test "$(git branch --show-current)" = rewrite-target
test -z "$(git status --porcelain)"
test ! -e .git/CHERRY_PICK_HEAD
test ! -e .git/rebase-merge
test ! -e .git/rebase-apply
if [ "${2:-}" = unchanged ]; then
  test "$(git rev-parse HEAD)" = "$(git rev-parse rewrite-original)"
  test "$(cat shared.txt)" = cible
  test "$(cat keep.txt)" = intact
  test "$(cat drop.txt)" = temporaire
  test ! -e source-a.txt
  test ! -e source-b.txt
  exit
fi
test "$(git rev-parse HEAD~2)" = "$(git rev-parse rewrite-onto)"
test "$(git log -2 --format=%s)" = "$(printf 'Intitulé réécrit\nÉtape à conserver\n')"
message=$(git log -1 --format=%B)
printf '%s\n' "$message" | grep -Fxq 'Détail conservé.'
printf '%s\n' "$message" | grep -Fxq 'Apporte bravo'
case "$message" in
  *"Intitulé initial"*|*"Apporte alpha"*) exit 1 ;;
esac
test "$(git ls-tree -r --name-only HEAD)" = "$(printf 'keep.txt\nonto.txt\nshared.txt\nsource-a.txt\nsource-b.txt\n')"
test "$(cat keep.txt)" = intact
test "$(cat onto.txt)" = nouvelle-base
test "$(cat shared.txt)" = cible
test "$(cat source-a.txt)" = alpha
test "$(cat source-b.txt)" = bravo
test ! -e drop.txt
