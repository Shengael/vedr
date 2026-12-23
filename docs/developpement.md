# Développer Vedr

[Accueil](../README.md) · [Guide d’utilisation](guide.md)

- [Premier lancement](#premier-lancement-depuis-les-sources) · [Version de production](#version-de-production) · [Environnements isolés](#environnements-isolés)
- [Contrôles de développement](#contrôles-de-développement) · [Suites de tests](#suites-de-tests)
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

La signature ad hoc convient à l’usage local. Une distribution publique nécessite une signature Developer ID et une notarisation Apple.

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

- **Prod** stocke sa configuration dans `~/Library/Application Support/app.vedr.client/` et ses secrets dans le service Keychain `app.vedr.client`.
- **Dev et Debug** partagent le dossier `~/Library/Application Support/app.vedr.client.dev/` et le service Keychain `app.vedr.client.dev`. Les deux builds activent la fonctionnalité Cargo `dev-env`.
- **Test** (`VEDR_ENV=test`, `VEDR_CONFIG_DIR`, `VEDR_TEST_KEYCHAIN_DIR`) isole entièrement la configuration et le trousseau dans un dossier temporaire éphémère.

### Suites de tests

Le 23 décembre 2026, [la vérification locale complète](../scripts/quality.sh) a validé **80 tests Rust, 24 tests Node et 12 scénarios Chrome**, ainsi que les parcours natifs WKWebView. Les [tests d’interface](../tests/ui.test.mjs) vérifient notamment le choix d’une référence au survol et au clavier, le checkout par double-clic et les commandes proposées pour le fichier visé. Les résultats de la branche principale sont disponibles dans le [workflow macOS](https://github.com/Shengael/vedr/actions/workflows/quality.yml?query=branch%3Amain).

```sh
./scripts/test.sh
./scripts/test.sh --ui
./scripts/test-native-macos.sh
```

| Commande | Résultat et vérifications |
| --- | --- |
| [`build-macos.sh`](../scripts/build-macos.sh) | Construit et signe (ad hoc) `dist/Vedr.app`, `dist/Vedr Dev.app` ou `dist/Vedr Debug.app` et valide `Info.plist`. La distribution publique demanderait une notarisation distincte. |
| [`test.sh`](../scripts/test.sh) | Vérifie rustfmt puis les tests Rust sans fonctionnalités par défaut et les tests Node du graphe, du diff, du terminal, des [thèmes](../tests/themes.test.mjs) et des [préférences](../tests/preferences.test.mjs). |
| [`test.sh --ui`](../scripts/test.sh) | Ajoute les scénarios Chrome sur la session Rust via [ui_bridge.rs](../src-tauri/examples/ui_bridge.rs). Ils couvrent [l’enquête, les références sur un même commit, la réécriture et le réseau HTTPS](../tests/ui.test.mjs), les jalons [1](../tests/jalon1-ui.test.mjs) à [5](../tests/jalon5-ui.test.mjs) et les [régressions d’interface](../tests/ux-fixes-ui.test.mjs). |
| [`test-native-macos.sh`](../scripts/test-native-macos.sh) | Compile et exécute l’application native WKWebView + IPC Tauri en mode isolé (`VEDR_ENV=test`) sur les scénarios [native-smoke.js](../tests/native-smoke.js), [native-rewrite.js](../tests/native-rewrite.js) et [native-network.js](../tests/native-network.js) (incluant la vérification des permissions fenêtre `internal_toggle_maximize`). |

- Variables utiles : `VEDR_SCREENSHOTS` (PNG Chrome / TIFF natifs), `VEDR_NATIVE_CAPTURE` (captures natives complètes), `VEDR_CHROME`, `VEDR_UI_BRIDGE`, `CARGO_NET_OFFLINE=true`, `CARGO_HOME` (par défaut `.vedr-cache/cargo`).

## Choix techniques

- **Tauri 2 et WKWebView sans bundler.** Le bundle embarque directement HTML, CSS, modules ES JavaScript et polices locales sous CSP stricte (`src-tauri/tauri.conf.json`).
- **Rust et outils système sans shell.** `/usr/bin/git` en tableaux d’arguments, `/usr/bin/curl` (en-têtes sur stdin), `/usr/bin/security -i` (Trousseau macOS sur stdin), `/usr/bin/open` (URLs validées `http`/`https`) et `libc::openpty` (terminal PTY).
- **Chargement à la demande.** Pagination par 200 commits en ordre chronologique topologique (`git log --date-order`, sans jamais afficher un parent avant ses enfants ni remonter d’anciens ancêtres devant des branches plus récentes), rendu virtualisé des lignes, mise en cache bornée des indicateurs multi-dépôts et garde-fou à 8 Mio par fichier Git.

### Points d’entrée du code

| Pour modifier | Point de départ |
| --- | --- |
| Fenêtre, onglets, layout et contrôleur principal | [app.html](../prototype/app.html), [app.mjs](../prototype/app.mjs), [app.css](../prototype/app.css), [tabs.mjs](../prototype/tabs.mjs) |
| Thèmes et composants | [Palettes](../prototype/themes.css), [primitives](../prototype/design-system.css), [registre](../prototype/themes.mjs) |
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
