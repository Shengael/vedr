# Développer Vedr

[Accueil](../README.md) · [Guide d’utilisation](guide.md)

- [Premier lancement](#premier-lancement-depuis-les-sources) · [Version de production](#version-de-production) · [Environnements isolés](#environnements-isolés)
- [Distribution et mises à jour](#distribution-et-mises-à-jour) · [Contrôles de développement](#contrôles-de-développement) · [Suites de tests](#suites-de-tests)
- [Choix techniques](#choix-techniques) · [Points d’entrée du code](#points-dentrée-du-code)

## Construire et vérifier

### Premier lancement depuis les sources

Suivez les [étapes de lancement du README](../README.md#lancer-vedr-depuis-les-sources). Avec rustup, la version de Rust est sélectionnée par [rust-toolchain.toml](../rust-toolchain.toml). Au premier lancement du script, Cargo télécharge les dépendances manquantes. Le script signe l’application localement et vérifie sa signature.

Exécutez les commandes suivantes depuis la racine du dépôt.

### Version de production

Compilez la version optimisée pour macOS et vérifiez sa signature locale. Le script crée ou remplace `dist/Vedr.app` sans lancer l’application.

```sh
./scripts/build-macos.sh prod
codesign --verify --strict --verbose=2 "dist/Vedr.app"
```

Pour utiliser la nouvelle version, quittez toute instance de Vedr déjà ouverte, puis lancez `open "dist/Vedr.app"`. Cette version utilise les données de production. Pour tester avec des données séparées, choisissez [Dev ou Debug](#environnements-isolés).

Le mode `prod` de ce script utilise une signature ad hoc et la configuration de production. Il ne contient pas la clé publique des mises à jour officielles. Pour le remplacer, relancez le script ou installez un paquet officiel lorsqu’il sera disponible.

### Distribution et mises à jour

Le [workflow de distribution](../.github/workflows/release.yml) prépare des paquets pour quatre cibles. La première publication reste bloquée pendant la validation de la parité avec macOS. Le [guide utilisateur](guide.md#mettre-vedr-à-jour) décrit les changements de version.

#### Obtenir un paquet de test

Dans GitHub Actions, une fois le workflow disponible sur la branche principale, choisissez **Vedr distribution → Run workflow**. À la fin de l’exécution, téléchargez l’archive `validation-<cible>` et décompressez-la. Ces archives sont conservées sept jours. Le lancement manuel produit uniquement **Vedr Dev**, même si la publication automatique est activée.

| Système | Cible du script | Cible Rust | Installation initiale | Paquet de mise à jour signé |
| --- | --- | --- | --- | --- |
| Mac Apple Silicon | `darwin-aarch64` | `aarch64-apple-darwin` | DMG | `.app.tar.gz` |
| Mac Intel | `darwin-x86_64` | `x86_64-apple-darwin` | DMG | `.app.tar.gz` |
| Windows x64 | `windows-x86_64` | `x86_64-pc-windows-msvc` | EXE (NSIS) | Même EXE |
| Linux x64 | `linux-x86_64` | `x86_64-unknown-linux-gnu` | AppImage | Même AppImage |

#### Construire Vedr Dev localement

Installez les [prérequis Tauri](https://v2.tauri.app/start/prerequisites/), la cible Rust du tableau et [Node.js](../.node-version). Depuis la racine du dépôt, installez la CLI de distribution dans le cache du projet. Elle sert à créer les paquets et à les signer. Le frontend reste chargé directement par la webview.

```sh
npm install --prefix .vedr-cache/release-tools --ignore-scripts --no-save "@tauri-apps/cli@2.13.1"
```

Sur macOS ou Linux, remplacez `darwin-aarch64` par la cible du script correspondant à la machine.

```sh
export CARGO_HOME="$PWD/.vedr-cache/cargo"
GITHUB_RUN_NUMBER=1 node scripts/release.mjs validate darwin-aarch64
```

Sur Windows x64, dans PowerShell, utilisez les commandes suivantes.

```powershell
$env:CARGO_HOME = Join-Path $PWD ".vedr-cache/cargo"
$env:GITHUB_RUN_NUMBER = "1"
node scripts/release.mjs validate windows-x86_64
```

Le [script de distribution](../scripts/release.mjs) écrit dans `dist/validation/`. Avec une version de base `0.1.0`, le numéro d’exécution `1` produit `0.1.1-nightly.1` en local. Chaque compilation de validation utilise une paire de clés temporaire. Cargo respecte `Cargo.lock` avec `--locked` et accepte `CARGO_NET_OFFLINE=true` après mise en cache. Les outils de packaging peuvent nécessiter leurs propres téléchargements.

#### Ce que vérifie la validation

Le [test de signature](../src-tauri/examples/verify_update.rs) vérifie le paquet de mise à jour et son fichier `.sig`, puis contrôle le rejet d’une version falsifiée et d’un paquet modifié. Sur Mac et Linux, il remplace également une installation temporaire. Sur Windows, il s’arrête avant l’exécution de l’installateur. Le workflow manuel vérifie séparément que l’installation silencieuse Windows et le lancement de l’AppImage Linux ouvrent une fenêtre.

**La validation Dev ne couvre pas le cycle complet depuis les préférences.** L’installation intégrée est désactivée en Dev, en Test et dans les compilations locales sans clé publique. Les [tests Chrome](../tests/jalon3-ui.test.mjs) simulent le catalogue et les réponses de l’installateur. Le [catalogue](../src-tauri/src/forge.rs) interroge les publications de `Shengael/vedr` par pages de 100. Vedr ignore les brouillons et les publications sans `vedr.json`. Les [adresses de téléchargement](../src-tauri/src/updates.rs) ciblent aussi ce dépôt.

Pour tester le parcours complet avant la première publication publique, il reste à prévoir un catalogue de préproduction avec des paquets signés et une application de test configurée pour ce catalogue et sa clé, isolée des données utilisateur. Le workflow actuel ne fournit pas cet environnement.

#### Avant toute publication

1. Laisser la variable GitHub Actions `VEDR_PARITY_APPROVED` absente ou à `false`. Vérifier sur chaque cible l’installation, la réouverture des dépôts, les raccourcis, le terminal, le presse-papiers, les éditeurs, la corbeille, les comptes et le coffre, le clone, les opérations Git locales et distantes, les conflits et les worktrees. Comparer les résultats à macOS. En préproduction, vérifier également l’annulation, le passage stable → nightly → stable, le retour à une version précise, le redémarrage et la conservation des données dans un environnement isolé.
2. Créer et sauvegarder hors du dépôt une paire de [clés de mise à jour Tauri](https://v2.tauri.app/plugin/updater/). Renseigner la variable `VEDR_UPDATER_PUBLIC_KEY` avec le contenu de la clé publique, puis les secrets `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Conserver la même paire entre versions. Protéger les tags de publication et les droits d’accès aux secrets.
3. Configurer les secrets de [signature et notarisation Apple](https://v2.tauri.app/distribute/sign/macos/) `APPLE_CERTIFICATE` (certificat Developer ID Application au format P12 encodé en base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (mot de passe d’application) et `APPLE_TEAM_ID`. La signature Tauri couvre les mises à jour Windows. La signature Authenticode de l’installateur initial reste à configurer séparément.
4. Seulement après validation de la parité, régler `VEDR_PARITY_APPROVED` sur `true`. Cela active aussi les nightlies quotidiennes à 02 h 17 UTC. Repasser la variable à `false` pour bloquer les prochaines publications.

#### Publier une stable ou une nightly

Pour une stable, aligner les versions de [Cargo.toml](../src-tauri/Cargo.toml) et [tauri.conf.json](../src-tauri/tauri.conf.json), actualiser [Cargo.lock](../src-tauri/Cargo.lock) avec `cargo check --manifest-path src-tauri/Cargo.toml`, vérifier les changements puis pousser le tag correspondant `vX.Y.Z`. Le script refuse un tag qui ne correspond pas à la version déclarée.

Une nightly incrémente le correctif et ajoute le numéro d’exécution, par exemple `0.1.1-nightly.42` à partir de `0.1.0`. Elle reste une préversion GitHub.

La publication attend les quatre paquets et la réussite du workflow de qualité macOS. Elle inclut les signatures, `SHA256SUMS`, les notes et le manifeste `vedr.json`. Le [panneau des mises à jour](../prototype/updates.mjs) consulte les versions publiées à son ouverture. Le [code natif](../src-tauri/src/updates.rs) impose l’adresse du paquet pour la plateforme et vérifie la version signée choisie, y compris pour un retour en arrière. Chaque installation demande confirmation.

### Contrôles de développement

WKWebView charge les modules JavaScript directement. Les contrôles de développement utilisent Node.js 26.15.1, npm 12.2.3, Clippy et rustfmt. Pour la suite complète, prévoyez aussi Google Chrome et Python 3. Les versions sont fixées dans [rust-toolchain.toml](../rust-toolchain.toml), [.node-version](../.node-version) et [package.json](../package.json).

```sh
npm ci --strict-peer-deps --ignore-scripts
npm run check:frontend
./scripts/quality.sh
```

[quality.sh](../scripts/quality.sh) exécute les contrôles du front, rustfmt et Clippy avec les avertissements bloquants sur trois configurations, puis les tests Rust, Node, Chrome et WKWebView. Le [workflow macOS](../.github/workflows/quality.yml) lance ce script. Avec le cache Cargo déjà alimenté, utiliser `CARGO_NET_OFFLINE=true`.

TypeScript 7.1.2 vérifie les fichiers JS et JSDoc avec `strict`, `checkJs` et `noEmit`. ESLint utilise `strictTypeChecked` et TypeScript 6.0.3 pour respecter la plage supportée par son analyseur. Les commandes `npm run typecheck` et `npm run lint` exécutent directement les deux analyseurs sur tout le front, y compris la démo autonome et les déclarations de types. Toute erreur et tout avertissement ESLint font échouer la CI. Les alias `typecheck:raw` et `lint:raw` restent disponibles.

Les types des réponses IPC sont déclarés dans les fichiers `.d.ts` de [prototype](../prototype). Garder ces contrats alignés sur les structures sérialisées par Rust lors des changements de commandes. Les types ne sont pas présents à l’exécution.

### Sécurité Rust

Le paquet interdit `unsafe_code` par défaut. Les exceptions locales couvrent les pseudo-terminaux POSIX, le renommage exclusif d’un clone et les captures WebKit des tests natifs. Toute modification de ces blocs doit expliquer les invariants de durée de vie, de propriété ou d’appel dans un commentaire `SAFETY`. Clippy bloque les blocs non documentés. Les tests qui changent l’environnement d’exécution configurent un processus enfant ou injectent un chemin temporaire. Les écritures JSON passent par un fichier temporaire privé dans le répertoire cible puis un remplacement atomique.

### Environnements isolés

```sh
./scripts/build-macos.sh prod   # dist/Vedr.app       (app.vedr.client)
./scripts/build-macos.sh dev    # dist/Vedr Dev.app   (app.vedr.client.dev + badge DEV)
./scripts/build-macos.sh debug  # dist/Vedr Debug.app (app.vedr.client.dev, non optimisé)
```

Pour reconstruire les deux applications optimisées après une modification de l’interface, lancer les compilations à la suite. Elles utilisent le même exécutable intermédiaire avant de le copier dans leurs bundles respectifs.

```sh
./scripts/build-macos.sh dev && ./scripts/build-macos.sh prod
```

Les versions officielles stables et nightly utilisent `app.vedr.client`. Les compilations Dev et Debug utilisent `app.vedr.client.dev` et partagent leurs préférences. Pour sauvegarder les réglages, quittez Vedr et copiez le dossier de l’environnement concerné. Les jetons restent dans le coffre du système.

| Système | Dossier de production | Coffre des jetons |
| --- | --- | --- |
| macOS | `~/Library/Application Support/app.vedr.client/` | Trousseau macOS |
| Windows | `%APPDATA%\app.vedr.client` | Gestionnaire d’identification Windows |
| Linux | `$XDG_CONFIG_HOME/app.vedr.client/` ou `~/.config/app.vedr.client/` | Secret Service |

Les tests utilisent `VEDR_ENV=test`, `VEDR_CONFIG_DIR` et `VEDR_TEST_KEYCHAIN_DIR` pour isoler les réglages et le coffre de test dans des dossiers temporaires.

### Suites de tests

Pour exécuter la suite complète sur macOS, lancez [`./scripts/quality.sh`](../scripts/quality.sh). Les [tests d’interface](../tests/ui.test.mjs) vérifient notamment le choix d’une référence au survol et au clavier, le checkout par double-clic et les commandes proposées pour le fichier visé. Les résultats de la branche principale sont disponibles dans le [workflow macOS](https://github.com/Shengael/vedr/actions/workflows/quality.yml?query=branch%3Amain).

```sh
./scripts/test.sh
./scripts/test.sh --ui
./scripts/test-native-macos.sh
```

| Commande | Résultat et vérifications |
| --- | --- |
| [`build-macos.sh`](../scripts/build-macos.sh) | Construit et signe (ad hoc) `dist/Vedr.app`, `dist/Vedr Dev.app` ou `dist/Vedr Debug.app` et valide `Info.plist`. La distribution publique demanderait une notarisation distincte. |
| [`test.sh`](../scripts/test.sh) | Vérifie rustfmt puis les tests Rust sans fonctionnalités par défaut et les tests Node de [version et de manifeste](../tests/release.test.mjs), du graphe, du diff, du terminal, des [thèmes](../tests/themes.test.mjs) et des [préférences](../tests/preferences.test.mjs). |
| [`test.sh --ui`](../scripts/test.sh) | Ajoute les scénarios Chrome sur la session Rust via [ui_bridge.rs](../src-tauri/examples/ui_bridge.rs). Ils couvrent [l’enquête, les références sur un même commit, la réécriture et le réseau HTTPS](../tests/ui.test.mjs), les jalons [1](../tests/jalon1-ui.test.mjs) à [5](../tests/jalon5-ui.test.mjs) et les [régressions d’interface](../tests/ux-fixes-ui.test.mjs). |
| [`test-native-macos.sh`](../scripts/test-native-macos.sh) | Compile et exécute l’application native WKWebView + IPC Tauri en mode isolé (`VEDR_ENV=test`) sur les scénarios [native-smoke.js](../tests/native-smoke.js), [native-rewrite.js](../tests/native-rewrite.js) et [native-network.js](../tests/native-network.js) (incluant la vérification des permissions fenêtre `internal_toggle_maximize`). |

- Variables utiles : `VEDR_SCREENSHOTS` (PNG Chrome / TIFF natifs), `VEDR_NATIVE_CAPTURE` (captures natives complètes), `VEDR_CHROME`, `VEDR_UI_BRIDGE`, `CARGO_NET_OFFLINE=true`, `CARGO_HOME` (par défaut `.vedr-cache/cargo`).

## Choix techniques

- **Tauri 2 sans bundler frontend.** WKWebView, WebView2 et WebKitGTK chargent directement HTML, CSS, modules ES JavaScript et polices locales sous CSP stricte (`src-tauri/tauri.conf.json`).
- **Rust et outils système.** [platform.rs](../src-tauri/src/platform.rs) sélectionne Git et curl. Les arguments Git sont séparés et les en-têtes HTTP passent sur stdin. Le terminal utilise `libc::openpty` sous Unix et `portable-pty` sous Windows.
- **Chargement à la demande.** Pagination par 200 commits en ordre chronologique topologique (`git log --date-order`, sans jamais afficher un parent avant ses enfants ni remonter d’anciens ancêtres devant des branches plus récentes), rendu virtualisé des lignes, mise en cache bornée des indicateurs multi-dépôts et garde-fou à 8 Mio par fichier Git. Le graphe affiche la date de commit (`%ct`), sur laquelle Git trie, et réserve la date d’auteur (`%at`) à l’inspecteur.

### Points d’entrée du code

| Pour modifier | Point de départ |
| --- | --- |
| Fenêtre, onglets, layout et contrôleur principal | [app.html](../prototype/app.html), [app.mjs](../prototype/app.mjs), [app.css](../prototype/app.css), [tabs.mjs](../prototype/tabs.mjs) |
| Thèmes et composants | [Palettes](../prototype/themes.css), [primitives](../prototype/design-system.css), [registre](../prototype/themes.mjs) |
| Versions et mises à jour | [Panneau](../prototype/updates.mjs), [catalogue et installation](../src-tauri/src/updates.rs), [paquets et manifeste](../scripts/release.mjs), [workflow](../.github/workflows/release.yml) |
| Sauvegarde des préférences | [File des modifications](../prototype/preferences.mjs), [contrat IPC](../prototype/preferences.d.ts), [gestionnaire Rust](../src-tauri/src/settings.rs), [écriture atomique](../src-tauri/src/persistence.rs) |
| Démo statique et styles partagés | [index.html](../prototype/index.html), [vedr.js](../prototype/vedr.js), [vedr.css](../prototype/vedr.css) |
| Menus contextuels du graphe et des fichiers | [Actions selon la cible](../prototype/commit-menu.mjs), [menu macOS](../src-tauri/src/context_menu.rs), [exécution des commandes](../src-tauri/src/session.rs) |
| Graphe, voies, branches et diff riche | [git-graph.mjs](../prototype/git-graph.mjs), [branch-tree.mjs](../prototype/branch-tree.mjs), [diff-viewer.mjs](../prototype/diff-viewer.mjs) |
| Repo Management, workspaces et sélecteur rapide | [repo-hub.mjs](../prototype/repo-hub.mjs), [repo-switcher.mjs](../prototype/repo-switcher.mjs), [workspace.rs](../src-tauri/src/workspace.rs) |
| Profils, Préférences, OAuth, Keychain et Forges | [profiles.mjs](../prototype/profiles.mjs), [settings.mjs](../prototype/settings.mjs), [profiles.rs](../src-tauri/src/profiles.rs), [identity.rs](../src-tauri/src/identity.rs), [settings.rs](../src-tauri/src/settings.rs), [keychain.rs](../src-tauri/src/keychain.rs), [oauth.rs](../src-tauri/src/oauth.rs), [forge.rs](../src-tauri/src/forge.rs) |
| Launchpad, MR/PR, notifications et liens externes | [launchpad.mjs](../prototype/launchpad.mjs), [mr-pr.mjs](../prototype/mr-pr.mjs), [launchpad.rs](../src-tauri/src/launchpad.rs) |
| Clonage, réseau, réécritures et squash | [network.mjs](../prototype/network.mjs), [network.rs](../src-tauri/src/network.rs), [rewrite.mjs](../prototype/rewrite.mjs), [rewrite.rs](../src-tauri/src/rewrite.rs) |
| Branches, worktrees, conflits, terminal, logs et outils | [conflicts.mjs](../prototype/conflicts.mjs), [conflicts.rs](../src-tauri/src/conflicts.rs), [branch_ops.rs](../src-tauri/src/branch_ops.rs), [worktree_mgmt.rs](../src-tauri/src/worktree_mgmt.rs), [terminal.mjs](../prototype/terminal.mjs), [terminal.rs](../src-tauri/src/terminal.rs), [activity.mjs](../prototype/activity.mjs), [activity.rs](../src-tauri/src/activity.rs), [advanced-tools.mjs](../prototype/advanced-tools.mjs), [advanced_git.rs](../src-tauri/src/advanced_git.rs) |
| IPC Tauri, menus macOS, permissions fenêtre et cœur Git | [main.rs](../src-tauri/src/main.rs), [context_menu.rs](../src-tauri/src/context_menu.rs), [default.json](../src-tauri/capabilities/default.json), [tauri.conf.json](../src-tauri/tauri.conf.json), [session.rs](../src-tauri/src/session.rs), [lib.rs](../src-tauri/src/lib.rs), [worktree.rs](../src-tauri/src/worktree.rs), [index_selection.rs](../src-tauri/src/index_selection.rs), [stash.rs](../src-tauri/src/stash.rs) |

## Documents du projet

- [Périmètre du produit](../PRODUCT.md) · [Plan de route](../ROADMAP.md) · [Usages GitKraken](../gitkraken.md)
- [Charte illustrée](../charte_graphique_vedr.md) · [Système de design](../DESIGN.md) · [Conventions du dépôt](../AGENTS.md)
