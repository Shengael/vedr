# Vedr

[![Vedr quality](https://github.com/Shengael/vedr/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Shengael/vedr/actions/workflows/quality.yml)

Vedr est un client Git de bureau natif pour macOS conçu pour explorer, comparer, modifier l’historique et piloter un parc multi-dépôts GitLab et GitHub au quotidien. Il ouvre les dépôts ordinaires, les worktrees liés et les dépôts nus. Le bundle local se construit et se teste sur Apple Silicon.

- [Démarrage et chargement](#démarrage-et-chargement) · [Multi-dépôts, onglets et Launchpad](#multi-dépôts-onglets-et-launchpad) · [Graphe, inspecteur droit et diff plein écran](#graphe-inspecteur-droit-et-diff-plein-écran)
- [Branches, worktrees et conflits](#branches-worktrees-et-conflits) · [Modifications locales, index et stashs](#examiner-les-modifications-locales)
- [Réécriture et squash](#réécrire-lhistorique-et-squash) · [Profils, Préférences, OAuth et clonage](#profils-préférences-oauth-et-clonage)
- [Terminal intégré, Journal d’activité et outils avancés](#terminal-intégré-journal-dactivité-et-outils-avancés) · [Points d’entrée du code](#points-dentrée-du-code) · [Construire et vérifier](#construire-et-vérifier)

Le [périmètre produit](PRODUCT.md) décrit les usages livrés, le [plan de route](ROADMAP.md) synthétise l’architecture des 5 jalons réalisés, la [charte illustrée](charte_graphique_vedr.md) présente l’identité de marque et les parcours, le [système de design](DESIGN.md) précise les tokens et composants, l’[inventaire GitKraken](gitkraken.md) évalue la parité fonctionnelle et [AGENTS.md](AGENTS.md) rassemble les conventions techniques du dépôt.

## Démarrage et chargement

Après avoir [construit l’application](#construire-et-vérifier), ouvrir `dist/Vedr.app` (prod) ou `dist/Vedr Dev.app` (dev) dans le Finder.

Le « V » de Vedr apparaît pendant l’ouverture de la session. Si Vedr restaure plusieurs onglets, le compteur indique celui en cours de traitement. Vedr ignore les dépôts devenus indisponibles et affiche *Repository Management* si aucun onglet ne peut être restauré. L’écran de démarrage n’impose aucune durée minimale.

Une fine barre en haut de la fenêtre signale l’ouverture d’un dépôt, un changement de branche ou une opération sur les fichiers de travail. Elle indique une activité en cours, sans estimer le temps restant. Pour un *Fetch*, une lecture de diff ou une actualisation du Launchpad, l’indicateur apparaît directement dans la commande ou la vue concernée.

Avec **Réduire les animations** activé dans macOS, les indicateurs restent statiques et les vues changent sans transition.

## Multi-dépôts, onglets et Launchpad

- **Barre de titre intégrée & onglets.** La barre d’onglets intègre la barre macOS (`Overlay`) : glisser la barre pour déplacer la fenêtre, double-cliquer sur les zones libres pour zoomer/centrer sur tout l’écran. Chaque dépôt ou worktree s’ouvre dans son onglet dédié (icône distincte pour les worktrees, pastille WIP, glisser-déposer, flèches `←`/`→` au clavier, `⌘1`–`⌘9`, `⌘T` nouvel onglet / *Repository Management*, `⌘W` fermer l’onglet). La barre supérieure héberge aussi le badge `DEV` (hors prod), la cloche de notifications, les Préférences (`⌘,`), l’aide **Raccourcis clavier (`⌘/`)** et le sélecteur de profil. La barre d’actions dépôt (`.app-bar`) n’est affichée que dans la vue dépôt ; la barre de statut s’adapte à chaque vue.
- **Sélecteur rapide & *Repository Management*.** Cliquer sur le nom du dépôt dans la barre ouvre un sélecteur filtrable listant uniquement les **dépôts principaux** (ouverts, récents, favoris, workspaces), dédupliqués avec coche `✓` sur le dépôt actif, en excluant les worktrees liés et en purgeant automatiquement les dossiers supprimés ; `⌘O` ouvre le sélecteur Finder natif. Le hub *Repository Management* (`+` ou `⌘T`) masque automatiquement le bandeau d’accueil dès qu’au moins un dépôt ou Workspace existe, affiche un état de chargement dédié (spinner + lignes squelettes) lors du premier accès, aligne les colonnes de branches à position fixe et regroupe *Dépôts ouverts*, *Favoris*, *Récents*, *Tous les dépôts* et les **Workspaces locaux**, avec recherche, compteurs `↑ / ↓`, résumé WIP et actions groupées (*Tout fetch*, *Tout pull (FF)*, *Fermer les onglets*, suppression de Workspace confirmée en 2 clics). Un chargement progressif en deux temps affiche d’abord les métadonnées locales `.git` sans lancer de sous-processus, puis un worker Rust borné (jusqu’à 8 workers, une seule commande `git status --porcelain=v2 --branch -z` par dépôt, cache 12 s, mise en pause hors focus) enrichit les indicateurs `↑ / ↓` et WIP.
- **Launchpad (onglet épinglé à gauche).** Tableau de triage cross-dépôts **GitLab + GitHub** avec état de chargement centré + cartes skeleton, en-tête à deux lignes (onglets sans retour à la ligne + filtres alignés à `32 px` avec bouton *Réinitialiser*) :
  - **Mes MR / PR** regroupées en 6 catégories actionnables (*Prêtes à merger* avec bouton **Merger** `merge`/`squash`/`rebase` protégé par confirmation en 2 clics, *CI en échec* avec accès **Logs CI**, *À relire*, *Sans relecteur*, *En attente de revue*, *Brouillons*).
  - **Bouton Ouvrir** sur chaque MR/PR, Issue et Logs CI pour ouvrir directement la page dans le navigateur macOS par défaut (`/usr/bin/open`).
  - **Projets suivis (Whitelist).** Onglet dédié **Projets suivis** et panneau Whitelist avec champ à liste déroulante dynamique filtrant **groupes** (ex. `affluences/affluences-services`, badge `GROUPE`) et **projets** (badge `PROJET`) pour voir les MR ouvertes sur les dépôts gérés même sans y être affecté. Ajout (1 requête ciblée) et suppression (locale immédiate) quasi instantanés.
  - **Notifications in-app.** Cloche dans la barre supérieure avec compteur de nouvelles MR et mises à jour (sans bruit au démarrage à froid), horodatage relatif et popover cliquable pour sauter à la MR concernée.
  - Onglets **Mes MR / PR**, **Projets suivis**, **WIPs** (tous les dépôts modifiés du Workspace actif), **Mes issues**, **Toutes** et **En pause**, avec filtres *Workspace*, *Forge*, *Labels* et recherche texte.

## Graphe, inspecteur droit et diff plein écran

`⌘R` (**Actualiser**) relit les références locales à la demande (avec réouverture automatique si la session a expiré). Au retour dans la fenêtre (`focus`) ou lors du retour sur un onglet déjà ouvert, Vedr vérifie automatiquement les changements externes sur `HEAD` et les références (`refreshIfChanged`), met à jour le graphe, le WIP et les stashs, et conserve une session toujours valide lors de l’auto-fetch en arrière-plan. [Voir la démo statique](prototype/index.html) (`transit-api`) ; l’application réelle charge [app.html](prototype/app.html).

1. **Rechercher (`⌘F`).** Recherche un sujet de commit, un auteur ou un SHA au-delà de la page chargée (`Entrée` suivant, `Maj + Entrée` précédent, jusqu’aux 200 premières correspondances dans le périmètre actif). Lorsque le diff plein écran est ouvert, `⌘F` cible la recherche intra-diff.
2. **Inspecteur droit & Diff central plein écran.** Cliquer sur un commit garde le graphe visible au centre et affiche à droite les métadonnées (message complet, auteur, date, parents, actions *Lien Forge*, *Revert*, *Reset…*) et la **liste complète des fichiers** (bascule **Path / Tree** et bouton **Tous** / *View all files*). **Un simple clic sur n’importe quel fichier** ouvre immédiatement le **Diff central plein écran** en mode **Split** (côte à côte avec hachures d’alignement), replie le panneau gauche en rail d’icônes de 40 px et conserve la liste des fichiers à droite pour enchaîner la revue. Cliquer sur **`×`** ou appuyer sur `Échap` ramène au graphe à la même position de scroll.
3. **Outils du diff.** Bascule **Diff / Fichier**, modes **Split / Inline / Hunk** (avec désactivation explicite de *Split* pendant l’indexation WIP ligne/bloc), coloration syntaxique, diff intra-ligne mot à mot, navigation entre blocs (`⌥↑` / `⌥↓`), recherche intra-diff, **Sans espaces**, expansion du contexte (+20 / fichier complet), retour à la ligne (*Word wrap*), diff d’images (*2-up*, *swipe*, *onion-skin*), **Éditer** dans l’éditeur externe et **Restaurer depuis ce commit**.
4. **Comparer A/B, Historique & Blame.** Sélectionner `A`, puis **Comparer A/B** et `B` (ou `Maj + clic` sur `B`). Un merge seul propose un sélecteur de parent. Dans le diff central, ouvrir **Historique** (`--follow`, 200 commits) ou **Blame** (1 500 lignes) ; cliquer sur une ligne révèle son commit dans le graphe, puis **Retour à la comparaison** restaure la comparaison, le fichier et le défilement.

Le clic droit sur un commit ouvre un menu macOS (*Afficher le commit*, *Comparer avec le commit sélectionné*, *Copier le SHA*). Dans le graphe, `↑`, `↓`, `Début` et `Fin` déplacent le focus. Le séparateur vertical de l’inspecteur droit se redimensionne à la souris ou avec `←`/`→`.

## Branches, worktrees et conflits

### Panneau Références, Solo et Épingle

Le panneau gauche place *Locales* et *Distantes* en tête (filtrables par nom complet), suivies de *Stashs*, *Worktrees* (affichage 2 lignes + icônes SVG verrou/déverrou), *Merge / Pull Requests* (`+ Créer MR / PR` désactivé sans forge liée), *Issues*, *Sous-modules* et *Git LFS*. Les compteurs **↑ / ↓** indiquent l’avance et le retard sur la branche suivie.

- **Solo** limite le graphe et la recherche aux commits accessibles depuis une branche locale ou distante (**Quitter Solo** rétablit l’ensemble).
- **Épingler** fixe la chaîne des premiers parents d’une branche à gauche du graphe.
- **Colonnes** règle Auteur, Date et SHA (mémorisés par dépôt avec l’épingle), ainsi que les bascules de session **Avatars d’auteurs**, **Smart Branch Visibility** et **Profondeur du graphe** (les options `200` / `500` / `1 000` sont plafonnées à `300` commits par page côté backend Rust, et leurs valeurs par défaut viennent des Préférences globales).

### Checkout, opérations sur branches et Worktrees

Double-cliquer sur une branche (ou `⌘Entrée` au clavier) effectue le checkout :

- Branche locale disponible : bascule dans le worktree courant.
- Branche distante sans équivalent local : crée la branche locale de suivi.
- Branche distante avec nom local existant : propose **Réaligner**, **Créer la branche** ou **Annuler**.
- Branche déjà active dans un autre worktree : propose **Ouvrir le worktree** dans un onglet dédié.

Opérations de branches exposées dans l’interface : création, **renommage**, **suppression** (bouton corbeille au survol sur chaque branche locale non active + menu contextuel au clic droit `#branch-context-menu` avec suppression sûre `-d` et proposition automatique de forçage `-D` si non fusionnée), **glisser-déposer d’une branche sur une autre** (Merge, Rebase, Fast-forward), fast-forward sans checkout (`git update-ref`), **Reset** (`soft` / `mixed` / `hard`) et **Revert**. Les dossiers de branches s’indentent hiérarchiquement par niveau de profondeur (`--depth`). La section **Worktrees** permet de lister (`git worktree list --porcelain -z`), créer, ouvrir en onglet, verrouiller, supprimer et pruner les worktrees — y compris lorsque le worktree supprimé est actuellement ouvert (l’onglet se ferme automatiquement, la vue rebascule sur le dépôt principal, un prune nettoie un dossier déjà disparu et un dialogue propose `--force` s’il contient des modifications locales).

### Résolveur de conflits guidé

Vedr prédit les conflits sans toucher au worktree via `git merge-tree --write-tree`. Lorsqu’un merge, rebase, cherry-pick ou revert entre en conflit, un bandeau dédié s’affiche au-dessus du graphe et ouvre le dialogue modal du **résolveur de conflits** : résolution bloc par bloc au clavier (`1` branche courante, `2` branche entrante, `3` Les deux, `4` entrante d’abord, `Entrée` pour valider et passer au fichier suivant) avec aperçu du résultat retenu, gestion des conflits binaires / suppression-modification, et boutons **Continue / Skip / Abort**.

## Examiner les modifications locales

La ligne **WIP · Modifications locales** apparaît au-dessus de `HEAD` (ou en tête avant le premier commit) dès que la copie de travail contient des changements. Elle liste **Indexés**, **Non indexés** et **Non suivis** ; un clic sur un fichier ouvre son diff en grand format.

- **Indexation complète ou partielle.** **Indexer** / **Désindexer** agit sur le fichier entier ; dans un diff texte compatible, **Indexer le bloc** / **Désindexer le bloc** et les boutons **+** / **−** en marge agissent par hunk ou par ligne.
- **Restauration & poubelle.** **Restaurer le fichier** ramène un fichier non indexé à l’index ou un fichier indexé à `HEAD` (avec confirmation explicite et protection contre l’écrasement de fichiers non suivis ou ignorés). La poubelle annule toutes les modifications suivies.
- **Créer un commit.** Vérifie l’identité Git attendue pour le profil actif (bandeau d’alerte avant commit si divergence) et exécute les hooks configurés. En cas d’échec d’un hook de commit (`pre-commit`, `commit-msg`), la modale **Hook Failed** affiche la sortie complète du terminal avec choix *Annuler* ou *Ignorer (`--no-verify`)*.

### Stashs

La section **Stashs** liste les stashs du dépôt (fichiers suivis et non suivis). Depuis le WIP, **Créer un stash** met les changements de côté (option *Inclure les fichiers non suivis*). Sur un stash sélectionné : **Restaurer le fichier**, **Réappliquer le stash**, **Pop** (réapplique puis supprime uniquement en cas de réussite) ou supprimer via la poubelle, toujours avec confirmation.

## Réécrire l’historique et squash

Depuis **Opérations** au-dessus du graphe (sur une branche locale propre) :

- **Cherry-pick…** sélectionne et ordonne plusieurs commits sans fusion (**Monter** / **Descendre** / **Retirer**).
- **Rebase interactif…** sélectionne la base exclue et la nouvelle base cible, puis permet de réordonner et choisir `pick`, `reword`, `squash`, `fixup` ou `drop` par commit — avec un bouton **Tout squash en 1 commit** pour fusionner toute la plage en un clic.
- **Squash plusieurs commits…** ouvre directement l’éditeur en mode *Squash de commits* : sélectionne le commit parent juste avant les commits à fusionner, pré-remplit le 1er commit en `reword` (message combiné éditable) et les suivants en `fixup`. Accessible aussi via le bouton **Squash…** d’une comparaison de plage (`Maj + clic`).
- **Undo / Redo.** Deux piles distinctes coexistent pendant la session : **Opérations → Annuler / Rétablir la réécriture** (`rewrite.rs`) pour les cherry-picks, rebases et squashs, et les boutons **Undo / Redo** de la barre supérieure (`branch_ops.rs`) pour les commits, créations, renommages et suppressions de branche, fast-forwards, merges, rebases, resets et reverts. Toute réécriture est pré-validée dans un worktree temporaire : en cas de conflit, la branche source reste intacte.

## Profils, Préférences, OAuth et clonage

- **Profils & Préférences (`⌘,` ou menu `Vedr > Settings…`).** Bascule rapide en haut à droite (`Affluences` ↔ `Shengael`) isolant identité Git, comptes GitLab/GitHub, workspaces filtrés par profil et dossier de clone par défaut *(les onglets ouverts restent partagés globalement)*, avec raccourcis unifiés vers les sections de **Préférences**. L’écran **Préférences** organise les réglages en groupes filtrables (*Général* et *Notifications* ; *Profils*, *Intégrations* à onglets horizontaux, *SSH*, *Signature de commits* ; *Apparence UI* avec grille visuelle de 13 vignettes de thèmes, *Éditeur & Diff*, *Terminal intégré*, *Outils externes*) et par dépôt (*Git Hooks*, *Commit*, *LFS*, *Sparse Checkout*). Les préférences de densité compacte, police/taille/tabulation/numéros/coloration du diff, taille du terminal et auto-fetch s’appliquent directement dans l’interface ; la suppression d’un profil ou d’un compte Forge demande une confirmation en 2 clics.
- **Identités Git & SSH.** Lit `~/.gitconfig` et `includeIf "gitdir:..."`, signale les écarts avant commit et génère les règles `includeIf` à la demande. L’assistant SSH affiche un aperçu exact avant toute écriture dans `~/.ssh/config`.
- **Comptes GitLab & GitHub + Keychain.** Stockage exclusif des jetons dans le **Trousseau macOS** (`/usr/bin/security -i` par stdin, jamais dans `argv`). Connexion par **navigateur** (**GitLab OAuth 2.0 + PKCE** sur `http://127.0.0.1:41839/callback` avec rafraîchissement automatique du `refresh_token`, **GitHub Device Flow** sans secret client) ou par **Personal Access Token** (PAT). Les requêtes API passent par `/usr/bin/curl` sans dépendance à `gh`/`glab`.
- **Clonage & synchronisation.** Le modal **Cloner…** propose trois onglets (`URL`, `GitLab`, `GitHub` — les instances self-managed se sélectionnent via le compte associé), avec recherche dans les dépôts distants, **Shallow Clone** (`--depth`) et **Sparse Checkout**. **Fetch** met à jour les références de suivi ; **Pull** avance la branche par *fast-forward* dans l’interface ; **Push** publie la branche courante sans forçage avec option de suivi amont et bandeau d’avertissement ambre si la branche distante ciblée diffère de la branche locale *(les variantes backend `PullBranchMode` FF/Merge/Rebase et `PushBranchOptions` `--force-with-lease`/`--tags` dans `session.rs` → `pull_with_mode`/`push_with_options` dans `branch_ops.rs` ne sont pas encore exposées dans le dialogue réseau)*.

## Terminal intégré, Journal d’activité et outils avancés

- **Terminal intégré.** Dock shell multi-onglets redimensionnable verticalement (`$SHELL`, fallback `/bin/zsh`) ancré sous le graphe (saisie par ligne avec `Ctrl+C` / `Ctrl+D`), ouvert directement dans le dossier du dépôt ou worktree actif via POSIX `libc::openpty`, avec rendu VT/ANSI enrichi (couleurs 16/256/TrueColor, séquences curseur et effacement, suppression des modes privés et de `ESC =`/`ESC >`, streaming UTF-8 incrémental préservant les caractères multi-octets entre deux lectures, redimensionnement PTY au `resize` de la fenêtre et polices Nerd Font en fallback ; hors modes TUI plein écran comme l’écran alternatif `?1049h`).
- **Journal d’activité (`Journal`).** Journal consultable et filtrable des opérations Git tracées (`branch_ops`, `conflicts`, `worktree_mgmt`, `launchpad`, `advanced_git`), affichant la commande exécutée, son horodatage, sa durée, son statut et sa sortie dépliable.
- **MR / PR & Issues dans le dépôt.** Sections dédiées dans le panneau gauche, badge `!N`/`#N` sur les branches du graphe, création de MR/PR avec chargement automatique des templates (`.gitlab/merge_request_templates/`, `.github/pull_request_template.md`) et prévisualisation `merge-tree`, **`View changes`** branché sur la comparaison A/B Split, *Start branch from issue* et copie de lien direct vers un commit sur la forge (`Lien Forge`).
- **Outils avancés.** Recherche dans le contenu des diffs (`git log -S` / `-G`), assistant `git bisect`, gestion **Git LFS** (`lfs pull`) et **Sous-modules** (`init` / `update`).

## Choix techniques

- **Tauri 2 et WKWebView sans bundler.** Le bundle embarque directement HTML, CSS, modules ES JavaScript et polices locales sous CSP stricte (`src-tauri/tauri.conf.json`).
- **Rust et outils système sans shell.** `/usr/bin/git` en tableaux d’arguments, `/usr/bin/curl` (en-têtes sur stdin), `/usr/bin/security -i` (Trousseau macOS sur stdin), `/usr/bin/open` (URLs validées `http`/`https`) et `libc::openpty` (terminal PTY).
- **Chargement à la demande.** Pagination par 200 commits en ordre chronologique topologique (`git log --date-order`, sans jamais afficher un parent avant ses enfants ni remonter d’anciens ancêtres devant des branches plus récentes), rendu virtualisé des lignes, mise en cache bornée des indicateurs multi-dépôts et garde-fou à 8 Mio par fichier Git.

### Points d’entrée du code

| Pour modifier | Point de départ |
| --- | --- |
| Fenêtre, onglets, layout et contrôleur principal | [app.html](prototype/app.html), [app.mjs](prototype/app.mjs), [app.css](prototype/app.css), [tabs.mjs](prototype/tabs.mjs) |
| Thèmes et composants | [Palettes](prototype/themes.css), [primitives](prototype/design-system.css), [registre](prototype/themes.mjs) |
| Sauvegarde des préférences | [File des modifications](prototype/preferences.mjs), [contrat IPC](prototype/preferences.d.ts), [gestionnaire Rust](src-tauri/src/settings.rs), [écriture atomique](src-tauri/src/persistence.rs) |
| Démo statique et styles partagés | [index.html](prototype/index.html), [vedr.js](prototype/vedr.js), [vedr.css](prototype/vedr.css) |
| Graphe, voies, branches et diff riche | [git-graph.mjs](prototype/git-graph.mjs), [branch-tree.mjs](prototype/branch-tree.mjs), [diff-viewer.mjs](prototype/diff-viewer.mjs) |
| Repo Management, workspaces et sélecteur rapide | [repo-hub.mjs](prototype/repo-hub.mjs), [repo-switcher.mjs](prototype/repo-switcher.mjs), [workspace.rs](src-tauri/src/workspace.rs) |
| Profils, Préférences, OAuth, Keychain et Forges | [profiles.mjs](prototype/profiles.mjs), [settings.mjs](prototype/settings.mjs), [profiles.rs](src-tauri/src/profiles.rs), [identity.rs](src-tauri/src/identity.rs), [settings.rs](src-tauri/src/settings.rs), [keychain.rs](src-tauri/src/keychain.rs), [oauth.rs](src-tauri/src/oauth.rs), [forge.rs](src-tauri/src/forge.rs) |
| Launchpad, MR/PR, notifications et liens externes | [launchpad.mjs](prototype/launchpad.mjs), [mr-pr.mjs](prototype/mr-pr.mjs), [launchpad.rs](src-tauri/src/launchpad.rs) |
| Clonage, réseau, réécritures et squash | [network.mjs](prototype/network.mjs), [network.rs](src-tauri/src/network.rs), [rewrite.mjs](prototype/rewrite.mjs), [rewrite.rs](src-tauri/src/rewrite.rs) |
| Branches, worktrees, conflits, terminal, logs et outils | [conflicts.mjs](prototype/conflicts.mjs), [conflicts.rs](src-tauri/src/conflicts.rs), [branch_ops.rs](src-tauri/src/branch_ops.rs), [worktree_mgmt.rs](src-tauri/src/worktree_mgmt.rs), [terminal.mjs](prototype/terminal.mjs), [terminal.rs](src-tauri/src/terminal.rs), [activity.mjs](prototype/activity.mjs), [activity.rs](src-tauri/src/activity.rs), [advanced-tools.mjs](prototype/advanced-tools.mjs), [advanced_git.rs](src-tauri/src/advanced_git.rs) |
| IPC Tauri, menus macOS, permissions fenêtre et cœur Git | [main.rs](src-tauri/src/main.rs), [context_menu.rs](src-tauri/src/context_menu.rs), [default.json](src-tauri/capabilities/default.json), [tauri.conf.json](src-tauri/tauri.conf.json), [session.rs](src-tauri/src/session.rs), [lib.rs](src-tauri/src/lib.rs), [worktree.rs](src-tauri/src/worktree.rs), [index_selection.rs](src-tauri/src/index_selection.rs), [stash.rs](src-tauri/src/stash.rs) |

## Construire et vérifier

Prérequis sur macOS : Xcode Command Line Tools (`/usr/bin/git`, `/usr/bin/openssl`, `/usr/bin/curl`), Rust 1.100.1 (édition 2024, Cargo, Clippy et rustfmt), Node.js 26.15.1 et npm 12.2.3, Google Chrome (pour `--ui`) et Python 3 (pour le test natif WKWebView).

### Premier lancement depuis les sources

Sur un Mac Apple Silicon équipé des outils ci-dessus, construire une version locale isolée de la production.

```sh
git clone https://github.com/Shengael/vedr.git
cd vedr
./scripts/build-macos.sh dev
open "dist/Vedr Dev.app"
```

Le premier build télécharge les dépendances Cargo. Le script signe le bundle localement et vérifie sa signature. Pour la version de production, voir les [modes de compilation](#builds-isolés-prod--dev--debug).

### Thèmes et contrôles de développement

Dans **Préférences → Apparence UI → Thème**, Vedr propose 13 thèmes. La palette Vedr est sélectionnée par défaut. Neutre, Chat, Bosquet, Océan, Braise et Iris existent en versions claire et sombre. Le changement est immédiat et enregistré dans les préférences de l’environnement actif. Une préférence absente ou inconnue sélectionne Vedr.

Les modules JavaScript restent chargés directement par WKWebView. npm sert aux contrôles de développement. Les versions sont fixées dans [rust-toolchain.toml](rust-toolchain.toml), [.node-version](.node-version) et [package.json](package.json).

```sh
npm ci --strict-peer-deps --ignore-scripts
npm run check:frontend
./scripts/quality.sh
```

[quality.sh](scripts/quality.sh) exécute les contrôles du front, rustfmt et Clippy avec les avertissements bloquants sur trois configurations, puis les tests Rust, Node, Chrome et WKWebView. Le [workflow macOS](.github/workflows/quality.yml) lance ce script. Avec le cache Cargo déjà alimenté, utiliser `CARGO_NET_OFFLINE=true`.

TypeScript 7.1.2 vérifie les fichiers JS et JSDoc avec `strict`, `checkJs` et `noEmit`. ESLint utilise `strictTypeChecked` et TypeScript 6.0.3 pour respecter la plage supportée par son analyseur. Les commandes `npm run typecheck` et `npm run lint` exécutent directement les deux analyseurs sur tout le front, y compris la démo autonome et les déclarations de types. Toute erreur et tout avertissement ESLint font échouer la CI. Les alias `typecheck:raw` et `lint:raw` restent disponibles.

Les types des réponses IPC sont déclarés dans les fichiers `.d.ts` de [prototype](prototype). Garder ces contrats alignés sur les structures sérialisées par Rust lors des changements de commandes. Les types ne sont pas présents à l’exécution.

### Sécurité Rust

Le paquet interdit `unsafe_code` par défaut. Les exceptions locales couvrent les pseudo-terminaux POSIX, le renommage exclusif d’un clone et les captures WebKit des tests natifs. Toute modification de ces blocs doit expliquer les invariants de durée de vie, de propriété ou d’appel dans un commentaire `SAFETY`. Clippy bloque les blocs non documentés. Les tests qui changent l’environnement d’exécution configurent un processus enfant ou injectent un chemin temporaire. Les écritures JSON passent par un fichier temporaire privé dans le répertoire cible puis un remplacement atomique.

### Builds isolés (`prod` / `dev` / `debug`)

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

Le [premier passage sur GitHub Actions](https://github.com/Shengael/vedr/actions/runs/50649933028) a validé 73 tests Rust, 19 tests JavaScript, 10 scénarios Chrome et les parcours natifs WKWebView. Pour le résultat actuel, consulter le [workflow de la branche principale](https://github.com/Shengael/vedr/actions/workflows/quality.yml?query=branch%3Amain).

```sh
./scripts/test.sh
./scripts/test.sh --ui
./scripts/test-native-macos.sh
```

| Commande | Résultat et vérifications |
| --- | --- |
| [`build-macos.sh`](scripts/build-macos.sh) | Construit et signe (ad hoc) `dist/Vedr.app`, `dist/Vedr Dev.app` ou `dist/Vedr Debug.app` et valide `Info.plist`. La distribution publique demanderait une notarisation distincte. |
| [`test.sh`](scripts/test.sh) | Vérifie rustfmt puis les tests Rust sans fonctionnalités par défaut et les tests Node du graphe, du diff, du terminal, des [thèmes](tests/themes.test.mjs) et des [préférences](tests/preferences.test.mjs). |
| [`test.sh --ui`](scripts/test.sh) | Ajoute les **11 suites E2E Chrome** sur l’interface réelle et la session Rust via [ui_bridge.rs](src-tauri/examples/ui_bridge.rs) : [ui.test.mjs](tests/ui.test.mjs) (3 suites : enquête, réécriture, réseau HTTPS) + [jalon1-ui.test.mjs](tests/jalon1-ui.test.mjs) à [jalon5-ui.test.mjs](tests/jalon5-ui.test.mjs) + [ux-fixes-ui.test.mjs](tests/ux-fixes-ui.test.mjs) (3 suites). |
| [`test-native-macos.sh`](scripts/test-native-macos.sh) | Compile et exécute l’application native WKWebView + IPC Tauri en mode isolé (`VEDR_ENV=test`) sur les scénarios [native-smoke.js](tests/native-smoke.js), [native-rewrite.js](tests/native-rewrite.js) et [native-network.js](tests/native-network.js) (incluant la vérification des permissions fenêtre `internal_toggle_maximize`). |

- Variables utiles : `VEDR_SCREENSHOTS` (PNG Chrome / TIFF natifs), `VEDR_NATIVE_CAPTURE` (captures natives complètes), `VEDR_CHROME`, `VEDR_UI_BRIDGE`, `CARGO_NET_OFFLINE=true`, `CARGO_HOME` (par défaut `.vedr-cache/cargo`).
