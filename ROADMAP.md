# Plan de route Vedr — Synthèse GitKraken, GitHub Desktop et Nebula

Ce document retrace la conception, les choix techniques effectifs et l’état de livraison des 5 jalons post-MVP de Vedr, élaborés à partir de trois sources :
- le périmètre produit ([PRODUCT.md](PRODUCT.md), [gitkraken.md](gitkraken.md), [DESIGN.md](DESIGN.md)) ;
- l’analyse des **8 écrans GitKraken** les plus utilisés au quotidien (environnement pro **GitLab.com / Affluences** ~86 dépôts + perso **GitHub.com / Shengael**) ;
- l’audit de **[desktop/desktop](https://github.com/desktop/desktop)** (GitHub Desktop) et de **[ryolay/nebula](https://github.com/ryolay/nebula)**.

> **Les cinq jalons sont livrés.** Le [guide de vérification](docs/developpement.md#suites-de-tests) centralise les commandes, les résultats de référence et le suivi de la CI.

---

## 1. Couverture des 8 vues GitKraken utilisées au quotidien

| Vue observée | Usage réel ciblé | État dans Vedr |
| --- | --- | --- |
| **1. Repository Management** | Gestion de **86–100 dépôts** (`Work`, récents, ouverts, favoris) avec recherche, groupe GitLab, branche courante, compteurs **↑ / ↓**, résumé WIP et actions groupées (fetch/pull/close all). | **✅ Livré (Jalon 1)** — `repo-hub.mjs`, `workspace.rs`, `repo-switcher.mjs`. |
| **2. Launchpad** | Triage cross-dépôts : *Ready to Merge* (CI, `+add/−del`, **Merge** direct), *Failing CI*, *Needs My Review*, *Unassigned Reviewers*, *Waiting For Review*, *Draft*, **WIPs**, **My Issues**, filtres Workspace / Forge / Labels. | **✅ Livré (Jalon 5 + évolutions)** — `launchpad.mjs`, `launchpad.rs` (+ whitelist groupes/projets, notifications in-app, bouton **Ouvrir**). |
| **3. Vue principale dépôt** | Barre d’onglets (dépôts + worktrees), barre d’actions, badge MR/PR (`!561`), **inspecteur à droite** (message, parent, liste Path/Tree + *View all files*) et **terminal intégré** sous le graphe. | **✅ Livré (Jalons 1, 2, 4, 5)** — `app.html`, `app.mjs`, `tabs.mjs`, `terminal.mjs`. |
| **4. Panneau gauche** | Sections comptées (*Locales* et *Distantes* filtrables, *Stashs*, *Worktrees*, *Pull / Merge Requests*, *Issues*, *Sous-modules*, *Git LFS*). | **✅ Livré (Jalons 4 & 5)** — `branch-tree.mjs`, `worktree_mgmt.rs`, `mr-pr.mjs`, `advanced_git.rs`. |
| **5. Vue Diff (Split)** | Ouverture du diff **en grand au centre au simple clic sur un fichier**, repli automatique du panneau gauche en rail d’icônes, liste des fichiers conservée à droite, **Split** / Inline / Hunk / File View, coloration syntaxique, diff intra-ligne, navigation hunks, `Blame`/`History`, éditeur externe. | **✅ Livré (Jalon 2 + polish)** — `diff-viewer.mjs`, `#central-diff-view`. |
| **6. Modal Clone** | Onglets `URL`, `GitLab`, `GitHub` (instances self-managed via le sélecteur de compte), destination par profil, recherche dans les dépôts distants, **Shallow Clone** et **Sparse Checkout**. | **✅ Livré (Jalon 3)** — `network.mjs`, `network.rs`, `forge.rs`. |
| **7 & 8. Profils & Préférences** | Bascule rapide `Affluences` ↔ `Shengael` avec identité Git attendue, comptes GitLab/GitHub, workspaces, favoris, dépôts récents, onglets et dossier de clonage par profil. Préférences (`⌘,`). | **✅ Livré (Jalon 3 + Préférences/OAuth)** — `profiles.mjs`, `settings.mjs`, `oauth.rs`, `keychain.rs`. |

---

## 2. Inspirations open source & choix d’implémentation effectifs

### A. Inspirations reprises de `desktop/desktop` (GitHub Desktop)
- **Prédiction de conflits sans toucher au worktree** : `git merge-tree --write-tree` dans [conflicts.rs](src-tauri/src/conflicts.rs).
- **Rafraîchissement multi-dépôts borné** : chargement progressif en deux temps (lecture directe `.git` sans sous-processus puis pool borné jusqu’à 8 workers via un seul `git status --porcelain=v2 --branch -z`) + cache TTL 12 s + mise en pause dans [workspace.rs](src-tauri/src/workspace.rs).
- **Diff de niveau IDE** : modes Split (hachures d’alignement) / Inline / Hunk / File View, *Ignore whitespace*, expansion du contexte, recherche intra-diff, coloration syntaxique, diff intra-ligne et diff d’images (*2-up*, *swipe*, *onion-skin*) dans [diff-viewer.mjs](prototype/diff-viewer.mjs).
- **Modale Hook Failed** : affichage complet de la sortie d’un hook rejeté avec option *Ignorer (`--no-verify`)* dans [branch_ops.rs](src-tauri/src/branch_ops.rs) et [app.mjs](prototype/app.mjs).
- **Plomberie worktree** : parsing `git worktree list --porcelain -z` dans [worktree_mgmt.rs](src-tauri/src/worktree_mgmt.rs).

### B. Inspirations reprises de `ryolay/nebula` (réécrites en Rust/Tauri sans dépendance externe)
- **Identités Git ancrées dans `~/.gitconfig` + `includeIf` + garde-fou avant commit** : [identity.rs](src-tauri/src/identity.rs).
- **Routage de compte par dépôt sans écriture sur disque** : `GIT_CONFIG_COUNT` / `extraheader` en mémoire + modèle de forge unifié GitLab/GitHub dans [forge.rs](src-tauri/src/forge.rs) et [network.rs](src-tauri/src/network.rs).
- **Résolveur de conflits guidé bloc par bloc (`1`/`2`/`3`/`4`, `Entrée`, *Continue / Skip / Abort*)** : [conflicts.rs](src-tauri/src/conflicts.rs) et [conflicts.mjs](prototype/conflicts.mjs).
- **Prévisualisation de création MR/PR + templates** : [launchpad.rs](src-tauri/src/launchpad.rs) et [mr-pr.mjs](prototype/mr-pr.mjs).
- **Fast-forward sans checkout (`git update-ref`), assistant `~/.ssh/config`, et commandes backend Pull multi-modes / Push `--force-with-lease`** : [branch_ops.rs](src-tauri/src/branch_ops.rs) et [identity.rs](src-tauri/src/identity.rs).

### C. Choix techniques

- **API des forges.** [Le client HTTP](src-tauri/src/forge.rs) transmet les en-têtes à curl sur l’entrée standard. Les jetons restent hors des arguments de la commande.
- **Secrets.** [Vedr](src-tauri/src/keychain.rs) utilise le Trousseau macOS, le Gestionnaire d’identification Windows ou Secret Service sous Linux. Les tests disposent d’un coffre temporaire isolé.
- **Terminal intégré.** [Le terminal](src-tauri/src/terminal.rs) utilise `libc::openpty` sous Unix et `portable-pty` sous Windows. Le [rendu ANSI](prototype/terminal.mjs) reste en JavaScript sans bundler.
- **Mises à jour.** Le [module natif](src-tauri/src/updates.rs) utilise le plugin Tauri pour vérifier la signature du paquet et la version demandée. Les dépendances sont verrouillées dans [Cargo.lock](src-tauri/Cargo.lock).

---

## 3. Socle Vedr préservé

- **Stack native macOS** : Rust (édition 2024), Tauri 2, WKWebView, `/usr/bin/git` sans shell, zéro dépendance à `gh`/`glab` CLI.
- **Moteur d’enquête historique** : graphe paginé (200 commits/page), Solo, Épingle de premier parent, comparaison A/B, historique (`--follow`) + blame avec retour exact à la comparaison.
- **Sûreté des écritures** : confirmations explicites, réécritures pré-validées en worktree temporaire, Undo/Redo, et isolation stricte `prod` / `dev` / `test`.
- **Accessibilité et sobriété visuelle** : direction *Obsidian Sky / Basalt / Falcon Amber / Nordic Teal* ([DESIGN.md](DESIGN.md)), navigation clavier et sens non réduit à la couleur.

---

## 4. État des 5 jalons & évolutions livrées

### ✅ Jalon 1 — Multi-dépôts, Onglets & *Repository Management*
- Barre d’onglets persistante (dépôts + worktrees, pastille WIP, glisser-déposer, `⌘1`–`⌘9`, `⌘T`, `⌘W`), sessions multi-dépôts indépendantes ([session.rs](src-tauri/src/session.rs), [tabs.mjs](prototype/tabs.mjs)).
- Hub *Repository Management* (*Dépôts ouverts*, *Favoris*, *Récents*, *Tous les dépôts*, Workspaces locaux, recherche, compteurs `↑/↓`, résumé WIP, actions groupées *Fetch all*, *Pull all (FF)*, *Fermer les onglets*), chargement progressif avec loader squelette et worker borné (jusqu’à 8 threads, cache TTL 12 s) ([repo-hub.mjs](prototype/repo-hub.mjs), [workspace.rs](src-tauri/src/workspace.rs)).
- Tests : [jalon1_workspace.rs](src-tauri/tests/jalon1_workspace.rs) (dont scan de 86 dépôts) + [jalon1-ui.test.mjs](tests/jalon1-ui.test.mjs).

### ✅ Jalon 2 — Refonte de l’inspecteur & Diff de niveau IDE
- Inspecteur droit redimensionnable affichant métadonnées et liste complète des fichiers (**Path / Tree / Tous**), sans panneau code étriqué.
- Ouverture du **Diff central plein écran** au simple clic sur un fichier avec repli automatique du panneau gauche en rail d’icônes (`×` ou `Échap` pour revenir au graphe).
- Modes **Split** (hachures), **Inline**, **Hunk**, **File View**, coloration syntaxique, diff intra-ligne, recherche intra-diff (`⌘F`), navigation par hunk (`⌥↑`/`⌥↓`), *Sans espaces*, expansion du contexte, *Word wrap*, diff d’images, ouverture dans l’éditeur externe et restauration depuis un ancien commit ([diff-viewer.mjs](prototype/diff-viewer.mjs), [app.mjs](prototype/app.mjs)).
- Tests : [jalon2_diff.rs](src-tauri/tests/jalon2_diff.rs), [diff-viewer.test.mjs](tests/diff-viewer.test.mjs), [jalon2-ui.test.mjs](tests/jalon2-ui.test.mjs).

### ✅ Jalon 3 — Profils Pro/Perso, Identités Git & Comptes GitLab / GitHub
- Profils nommés (`Affluences`, `Shengael`), lecture/génération `includeIf` dans `~/.gitconfig`, garde-fou d’identité avant commit, assistant `~/.ssh/config` avec aperçu ([profiles.rs](src-tauri/src/profiles.rs), [identity.rs](src-tauri/src/identity.rs)).
- Connecteurs **GitLab REST v4** et **GitHub REST** avec stockage exclusif Keychain ([forge.rs](src-tauri/src/forge.rs), [keychain.rs](src-tauri/src/keychain.rs)).
- Modal de clonage multi-providers avec recherche dans les dépôts distants, **Shallow Clone** et **Sparse Checkout** ([network.mjs](prototype/network.mjs), [network.rs](src-tauri/src/network.rs)).
- Tests : [jalon3_profiles_forge.rs](src-tauri/tests/jalon3_profiles_forge.rs), [jalon3-ui.test.mjs](tests/jalon3-ui.test.mjs).

### ✅ Jalon 4 — Flux Git quotidien, Conflits, Worktrees, Terminal & Activity Logs
- Gestion complète des **Worktrees** (création, ouverture en onglet, verrouillage, suppression, prune) ([worktree_mgmt.rs](src-tauri/src/worktree_mgmt.rs)).
- **Résolveur de conflits guidé** en dialogue modal (`1`/`2`/`3`/`4`, `Entrée`, binaires, *Continue / Skip / Abort*) + prédiction `git merge-tree` ([conflicts.rs](src-tauri/src/conflicts.rs), [conflicts.mjs](prototype/conflicts.mjs)).
- Opérations branches UI (création, renommage, suppression via icône au survol ou menu contextuel `-d`/`-D`, glisser-déposer Merge/Rebase/Fast-forward, fast-forward sans checkout, Reset soft/mixed/hard, Revert) et Undo/Redo élargi (`branch_ops.rs`) ; Pull multi-modes et Push `--force-with-lease`/tags prêts côté backend Rust ([branch_ops.rs](src-tauri/src/branch_ops.rs)).
- **Terminal PTY intégré**, **Activity Logs** (opérations tracées) et modale **Hook Failed** sur commit ([terminal.rs](src-tauri/src/terminal.rs), [activity.rs](src-tauri/src/activity.rs)).
- Tests : [jalon4_workflow.rs](src-tauri/tests/jalon4_workflow.rs), [jalon4-ui.test.mjs](tests/jalon4-ui.test.mjs).

### ✅ Jalon 5 — Launchpad cross-dépôts, Workflow MR/PR & Finitions graphe
- **Launchpad** (6 groupes actionnables + Merge direct, WIPs, My Issues, All, Snoozed, filtres Workspace / Forge / Labels / Texte) ([launchpad.rs](src-tauri/src/launchpad.rs), [launchpad.mjs](prototype/launchpad.mjs)).
- Sections `PULL / MERGE REQUESTS` & `ISSUES` dans le dépôt, badges `!N`/`#N` sur le graphe, création de MR/PR avec templates et `merge-tree`, **View changes** pour ouvrir la comparaison A/B dans le mode courant (Split par défaut), *Start branch from issue* et copie de liens forge ([mr-pr.mjs](prototype/mr-pr.mjs)).
- Avatars d’auteurs, *Smart Branch Visibility*, profondeur du graphe, recherche dans les diffs (`-S`/`-G`), assistant `git bisect`, Git LFS et sous-modules ([advanced_git.rs](src-tauri/src/advanced_git.rs), [advanced-tools.mjs](prototype/advanced-tools.mjs)).
- Tests : [jalon5_launchpad_advanced.rs](src-tauri/tests/jalon5_launchpad_advanced.rs), [jalon5-ui.test.mjs](tests/jalon5-ui.test.mjs).

### ✅ Évolutions UX & Fiabilité livrées post-Jalon 5
- **Connexion navigateur OAuth** : GitLab OAuth 2.0 + PKCE S256 (`http://127.0.0.1:41839/callback`) avec rafraîchissement automatique du `refresh_token`, et GitHub Device Flow ([oauth.rs](src-tauri/src/oauth.rs), [oauth_browser_flow.rs](src-tauri/tests/oauth_browser_flow.rs)).
- **Écran Préférences complet** (`⌘,` + menu natif `Vedr > Settings…`) et **sélecteur rapide de dépôt** filtrable ([settings.mjs](prototype/settings.mjs), [settings.rs](src-tauri/src/settings.rs), [repo-switcher.mjs](prototype/repo-switcher.mjs), [ux-fixes-ui.test.mjs](tests/ux-fixes-ui.test.mjs)).
- **Fenêtre macOS native intégrée** : barre `Overlay` (`hiddenTitle: true`), capabilities Tauri 2 ([default.json](src-tauri/capabilities/default.json)), déplacement et double-clic zoom/centrage sur `#tab-bar`.
- **Isolation `prod` / `dev` / `debug` / `test`** : Dev et Debug partagent un environnement distinct de la production. Les tests utilisent des répertoires temporaires ([build-macos.sh](scripts/build-macos.sh), [workspace.rs](src-tauri/src/workspace.rs), [keychain.rs](src-tauri/src/keychain.rs)).
- **Launchpad enrichi** : filtrage strict des MR personnelles (sans fuite de MR publiques GitLab), **whitelist de projets et de groupes** (ex. `affluences/affluences-services`) par combobox dynamique à ajout/suppression instantanés, **cloche de notifications in-app** et bouton **Ouvrir** dans le navigateur sur chaque MR/Issue/CI.
- **Squash direct multi-commits** : *Opérations → Squash plusieurs commits…*, bouton *Tout squash en 1 commit* dans le rebase interactif et *Squash…* sur une plage A/B ([rewrite.mjs](prototype/rewrite.mjs)).
- **Fiabilité branches, worktrees, terminal & responsive** : renommage et suppression de branche dans l’UI (icône corbeille au survol + menu contextuel natif avec `-d`/`-D`), indentation hiérarchique par profondeur (`--depth`), suppression sûre du worktree actif avec fermeture d’onglet / retour au dépôt principal / prune / `--force`, sélecteur rapide filtrant uniquement les dépôts principaux avec purge automatique des chemins supprimés, rendu VT/ANSI enrichi (couleurs 16/256/TrueColor, curseur/effacement, suppression des modes privés et `ESC =`/`ESC >`, saisie par ligne, hors modes TUI plein écran) + streaming UTF-8 incrémental + redimensionnement PTY au `resize` de la fenêtre ([terminal.mjs](prototype/terminal.mjs), [terminal.rs](src-tauri/src/terminal.rs), [terminal.test.mjs](tests/terminal.test.mjs)), et layout responsive sans troncature de l’inspecteur droit ni de la barre d’actions.

---

### Après les cinq jalons

- **[Démarrage et chargement](docs/guide.md#démarrage-et-chargement).** Vedr affiche la progression de la restauration des onglets et signale les opérations Git en cours. Le [test de démarrage](tests/jalon1-ui.test.mjs) retarde l’envoi de la commande `startup_repository` à Rust pour vérifier la visibilité de l’écran, la prise en compte du mouvement réduit et la disparition de l’écran à la reprise.
- **[Graphe et menus contextuels](docs/guide.md#menus-du-graphe).** Une seule étiquette et un compteur `+N` remplacent les noms côte à côte. La liste s’ouvre au survol ou avec `⌥↓`. Les [tests du graphe](tests/graph.test.mjs) vérifient l’ordre des références et les actions disponibles. Le [scénario Chrome](tests/ui.test.mjs) vérifie que le graphe reste en place et que le double-clic change de branche ou extrait un tag en HEAD détachée.
- **[Dates du graphe](docs/guide.md#lire-les-dates).** Le graphe affiche la date de commit qui sert au tri, et l’inspecteur ajoute la date d’auteur quand elle diffère. Un [test Rust](src-tauri/tests/repository.rs) reproduit des commits rebasés et le [scénario Chrome](tests/jalon2-ui.test.mjs) contrôle les deux dates.
- **[Menu des fichiers](docs/guide.md#menu-des-fichiers).** Le [menu contextuel](prototype/commit-menu.mjs) distingue les versions Git du fichier local. Les [tests Rust](src-tauri/tests/jalon2_diff.rs) couvrent le diff externe après renommage et le refus des liens symboliques et des chemins internes à Git pour les actions locales.
- **[Profils](docs/guide.md#changer-de-profil).** Le [gestionnaire de workspaces](src-tauri/src/workspace.rs) reprend les données existantes et restaure les onglets par profil. Les [comptes de forge](src-tauri/src/profiles.rs) sont filtrés selon le profil actif. Les [tests OAuth](src-tauri/tests/oauth_browser_flow.rs) vérifient l’isolation après rechargement.
- **[Apparence](docs/guide.md#choisir-un-thème) et messages temporaires.** Les sept palettes sont disponibles en modes Système, Clair et Sombre. Les [tests d’interface](tests/ux-fixes-ui.test.mjs) vérifient le suivi du système, la sauvegarde du choix, la bascule entre profils et la fermeture automatique des confirmations.
- **[Indexation partielle en Split](docs/guide.md#examiner-les-modifications-locales).** Les boutons de ligne sont disponibles sur les suppressions à gauche et les ajouts à droite. Chaque bloc conserve sa commande dans l’en-tête du diff texte du WIP. Le [parcours de test](tests/ui.test.mjs) contrôle le contenu de l’index après chaque action.
- **Typage.** TypeScript contrôle le JavaScript et les contrats IPC. Les [contrôles du front](package.json) appliquent le mode strict à tous les modules, démo comprise.
- **Fiabilité.** Les gestionnaires partagent une [écriture JSON atomique](src-tauri/src/persistence.rs). Les exceptions Rust pour les appels natifs sont localisées et documentées. Le [workflow macOS](.github/workflows/quality.yml) vérifie chaque push et chaque pull request. Les onglets ouverts synchronisent `HEAD`/références au `focus` et au changement d’onglet (`refreshIfChanged`), l’auto-fetch met à jour la session sans l’invalider et « Actualiser » récupère une session expirée ; *Repository Management* se charge en deux temps (loader squelette + métadonnées locales `.git` puis indicateurs via un seul `git status --porcelain=v2`) dans une grille 3 lignes dédiée hors vue dépôt qui empêche tout chevauchement avec `.status-bar` ; dans les vues Diff et Fichier, le padding de gouttière `.diff-row` est strictement limité aux enfants directs (`.diff-row > span, .diff-row > code`) afin d’éviter tout espace fantôme autour des tokens de coloration syntaxique `.tok-*` (couvert par [diff-viewer.test.mjs](tests/diff-viewer.test.mjs) et [jalon2-ui.test.mjs](tests/jalon2-ui.test.mjs)).
- **Audit UI/UX & polish complet.** Cloisonnement strict de `.app-bar` et `.status-bar` par vue (`data-active-view`), colonnes de branches alignées à piste fixe et masquage automatique de `#welcome` dans le Hub, Launchpad restructuré sur 2 lignes alignées à `32 px` avec loader centré + cartes skeleton et libellés unifiés en français, unification Profils → Préférences (sidebar groupée/filtrable, onglets horizontaux dans Intégrations, sélection visuelle du mode et de la palette, réglages éditeur/diff/terminal/densité/auto-fetch réellement câblés), confirmations en 2 clics sur actions destructives et avertissement Push cross-branch, aperçu des blocs résolus dans le résolveur de conflits, terminal redimensionnable, modale de raccourcis (`⌘/`) et mise à niveau WCAG AA (contrastes CTA/bordures/avatars/placeholders, rôles `tablist`/`tab`, `:focus-within` et cibles `>= 24 px`).

## 5. Distribution en validation

Les [paquets de validation](docs/developpement.md#obtenir-un-paquet-de-test) ciblent les Mac Apple Silicon et Intel, Windows x64 et Linux x64. Le [panneau des mises à jour](docs/guide.md#mettre-vedr-à-jour) permet de choisir une stable, une nightly ou une version antérieure dans une installation officielle.

Avant la première publication, il reste à confirmer la parité sur les systèmes natifs, à vérifier le cycle complet de mise à jour avec redémarrage et à configurer les [clés de publication et la notarisation Apple](docs/developpement.md#avant-toute-publication).

## 6. Pistes futures éventuelles (hors périmètre initial)

- **Câblage UI de commandes backend déjà prêtes** : sélecteur de mode Pull (FF/Merge/Rebase) et options Push (`--force-with-lease`, `--tags`) dans le dialogue réseau et copie de liens de forge pour les tags et les MR/PR.
- **Optimisations optionnelles** : notifications système macOS (actuellement volontairement limitées à la cloche in-app), support GitHub GraphQL si les quotas REST devenaient insuffisants, ou Cloud Patches / Teams façon GitKraken si le besoin apparaît.
