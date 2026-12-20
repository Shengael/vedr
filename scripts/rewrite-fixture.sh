#!/bin/sh
set -eu
dest=${1:?Indiquez un nouveau dossier pour le dépôt de réécriture.}
mkdir "$dest"
cd "$dest"
export LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q -b rewrite-base
git config user.name "Camille Test"
git config user.email camille@example.invalid
git config commit.gpgsign false
commit_file() {
  printf '%s\n' "$2" > "$1"
  git add -- "$1"
  git commit -qm "$3"
}
commit_file shared.txt commun "Référence de départ"
git checkout -qb rewrite-target
commit_file shared.txt cible "Intitulé initial"
commit_file keep.txt intact "Étape à conserver"
commit_file drop.txt temporaire "Étape à retirer"
git branch rewrite-original
git checkout -qb rewrite-source rewrite-base
commit_file source-a.txt alpha "Apporte alpha"
commit_file source-b.txt bravo "Apporte bravo"
commit_file shared.txt incompatible "Provoque un conflit"
git checkout -qb rewrite-onto rewrite-base
commit_file onto.txt nouvelle-base "Prépare la nouvelle base"
git checkout -q rewrite-target
