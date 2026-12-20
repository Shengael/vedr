#!/bin/sh
set -eu
dest=${1:?Indiquez un nouveau dossier pour le dépôt de test.}
mkdir "$dest"
cd "$dest"
export LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q -b main
git config user.name "Camille Test"
git config user.email camille@example.invalid
git config commit.gpgsign false
mkdir -p src/auth tests/auth
printf '%s\n' 'export const sessionTimeout = 300;' > src/auth/session.ts
printf '%s\n' 'expect(sessionTimeout).toBeGreaterThan(0);' > tests/auth/session.test.ts
printf '%s\n' '{"name":"transit-api"}' > package.json
git add .
git commit -qm "Initialise le dépôt — repère ancien"
base=$(git rev-parse HEAD)
{
  i=1
  parent=$base
  while [ "$i" -le 410 ]; do
    message="Historique synthétique $i"
    printf 'commit refs/heads/main\nmark :%s\ncommitter Camille Test <camille@example.invalid> %s +0000\ndata %s\n%s\nfrom %s\n\n' "$i" "$((1760000000 + i))" "${#message}" "$message" "$parent"
    parent=:$i
    i=$((i + 1))
  done
  printf 'done\n'
} | git fast-import --quiet
git reset -q --hard HEAD
git tag -a v1.8.0 -m "Version de référence"
git checkout -qb fix/session-timeout
printf '%s\n' 'expect(sessionTimeout).toBeGreaterThan(0);' 'expect(renewed.expiresAt).toBeGreaterThan(renewed.renewedAt);' > tests/auth/session.test.ts
git add tests
git commit -qm "Ajoute un test de renouvellement de session"
printf '%s\n' 'export const sessionTimeout = 30;' > src/auth/session.ts
git add src
git commit -qm "Ajuste la durée de session"
git checkout -q main
git checkout -qb feature/token-rotation
printf '%s\n' 'export const tokenRotationWindow = 120;' > src/auth/rotation.ts
git add src
git commit -qm "Prépare la rotation des jetons"
git checkout -q main
printf 'transit-api\n' > README.md
git add README.md
git commit -qm "Documente l’API de transport"
git merge -q --no-ff feature/token-rotation -m "Fusionne la rotation des jetons"
git remote add origin https://example.invalid/transit-api.git
git update-ref refs/remotes/origin/main main
git update-ref refs/remotes/origin/feature/token-rotation feature/token-rotation
git update-ref refs/remotes/origin/fix/session-timeout fix/session-timeout
git branch --quiet --set-upstream-to=origin/main main
git branch --quiet --set-upstream-to=origin/main fix/session-timeout
git checkout -q fix/session-timeout
