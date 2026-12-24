# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Le premier utilisateur est le développeur de Vedr. Il travaille au quotidien sur un parc d’environ 80 à 100 dépôts Git professionnels hébergés sur **GitLab.com** (profil `Affluences`, souvent avec plusieurs worktrees ouverts en parallèle) et sur ses dépôts personnels hébergés sur **GitHub.com** (profil `Shengael`). Il alterne entre suivi multi-dépôts (MR/PR, WIP, synchro) et enquêtes précises dans l’historique pour isoler une régression à partir d’une version, d’une branche ou d’un fichier.

## Product Purpose

Vedr est un client Git de bureau centré sur la lisibilité de l’historique et conçu pour remplacer GitKraken au quotidien sur un environnement pro/perso (GitLab + GitHub). Le parcours de référence part d’une comparaison entre deux commits, ouvre le diff en grand format, suit une piste dans l’historique d’un fichier, puis revient à la comparaison au même point.

## Operating Context

La [distribution](docs/developpement.md#distribution-et-mises-à-jour) cible macOS (Apple Silicon et Intel), Windows x64 et Linux x64. La première publication attend la validation complète des ports Windows et Linux. Les installations officielles permettront de choisir une stable, une nightly ou une version antérieure dans Vedr, avec vérification de la signature et redémarrage après confirmation.

Le script local macOS cible par défaut la machine de compilation et se décline en trois modes de compilation (`prod` → `dist/Vedr.app` / `app.vedr.client`, `dev` → `dist/Vedr Dev.app` / `app.vedr.client.dev`, `debug` → `dist/Vedr Debug.app` / `app.vedr.client.dev`), avec signature ad hoc pour usage local. Les modes dev et debug partagent les mêmes préférences et le même service de trousseau, séparés de la production. Les tests automatisés utilisent un environnement `test` éphémère (`VEDR_ENV=test`, `VEDR_CONFIG_DIR`, `VEDR_TEST_KEYCHAIN_DIR`) garantissant zéro pollution des données utilisateur et du Trousseau macOS. Vedr gère en parallèle des dépôts ordinaires, des worktrees liés et des dépôts nus dans des onglets persistants. [Configuration Tauri](src-tauri/tauri.conf.json) · [Construction locale](scripts/build-macos.sh) · [Plan de route](ROADMAP.md)

## Stack

Rust (édition 2024), Tauri 2 et la webview du système (WKWebView, WebView2 ou WebKitGTK). [Les adaptations Windows et Linux](src-tauri/src/platform.rs) conservent les appels Git sans shell, le coffre de secrets natif et un terminal interactif. Sur Mac, le moteur appelle `/usr/bin/git` sans shell, `/usr/bin/curl` pour les API GitLab/GitHub (jetons passés par stdin, jamais dans `argv`), `/usr/bin/security -i` pour le Trousseau macOS et POSIX `libc::openpty` pour le terminal intégré — sans dépendance à `gh`/`glab` CLI et sans bundler frontend (HTML, CSS, modules ES JavaScript et polices locales servis directement sous CSP stricte).

## Capabilities and Constraints

Dans **Préférences → Apparence UI**, les utilisateurs peuvent comparer sept palettes en mode clair et sombre ou suivre l’apparence du système. Le changement est immédiat et le choix est conservé pour les prochains lancements dans le même environnement. La géométrie du graphe reste stable pour permettre de suivre les mêmes commits pendant le changement.

Le [profil actif](docs/guide.md#changer-de-profil) détermine les dépôts affichés et les comptes proposés dans **Intégrations**. Les profils peuvent ouvrir le même dépôt. Les changements de fichiers et d’index y restent communs. Les préférences d’apparence sont partagées dans un même environnement.

### Livré (MVP + Jalons 1 à 5 + évolutions UX)

- **Multi-dépôts, Onglets & *Repository Management* (Jalon 1).** Barre d’onglets persistante (dépôts + worktrees distingués, pastille WIP, glisser-déposer, `⌘1`–`⌘9`, `⌘T`, `⌘W`, synchronisation automatique au retour sur la fenêtre ou l’onglet et auto-fetch conservant la session active), sélecteur rapide filtrant uniquement les dépôts principaux (hors worktrees liés et chemins supprimés), hub *Repository Management* (*Dépôts ouverts*, *Favoris*, *Récents*, *Tous les dépôts*, **Workspaces locaux** avec recherche, compteurs `↑/↓`, résumé WIP et actions groupées *Fetch all* / *Pull all (FF)* / *Fermer les onglets*), chargement progressif en deux temps (loader squelette + métadonnées locales `.git` puis rafraîchissement borné jusqu’à 8 workers via un seul `git status --porcelain=v2`, TTL 12 s, mise en pause).
- **Graphe et menus contextuels.** Quand plusieurs branches ou tags pointent sur un même commit, la [colonne Branches / Tags](docs/guide.md#lire-les-branches-et-les-tags) affiche en priorité la branche active. Le compteur `+N` donne accès aux autres noms à la souris ou au clavier. La [date affichée](docs/guide.md#lire-les-dates) est la date de commit, qui ordonne aussi les lignes. Les [actions du graphe](docs/guide.md#menus-du-graphe) dépendent de la branche, du tag ou du commit visé.
- **[Menu des fichiers](docs/guide.md#menu-des-fichiers).** Depuis l’inspecteur, le clic droit donne accès à l’historique, au blame et au diff externe. La restauration d’une version et la mise à la corbeille du fichier local demandent confirmation et préservent l’index.
- **Inspecteur droit & Diff central plein écran (Jalon 2).** Disposition 3 colonnes : panneau Références à gauche, graphe au centre, inspecteur à droite affichant métadonnées du commit et liste complète des fichiers (**Path / Tree / Tous**). Un simple clic sur un fichier ouvre immédiatement le **Diff central pleine largeur** (repli auto du panneau gauche en rail d’icônes, retour par `×` ou `Échap`) en modes **Split** (hachures d’alignement et indexation partielle des diffs texte du WIP), **Inline**, **Hunk** ou **File View**, avec coloration syntaxique, diff intra-ligne, recherche intra-diff (`⌘F`), navigation par hunk (`⌥↑`/`⌥↓`), *Ignore whitespace*, expansion de contexte, *Word wrap*, diff d’images (*2-up*, *swipe*, *onion-skin*), ouverture dans l’éditeur externe et restauration d’un fichier depuis un ancien commit.
- **Profils pro/perso, Préférences, OAuth & Forges (Jalon 3).** Onglets, workspaces, favoris, dépôts récents et comptes GitLab/GitHub distincts par profil (`Affluences` / `Shengael`), écran **Préférences** complet (`⌘,` + menu natif `Vedr > Settings…`, catégories globales et par dépôt), synchronisation d’identités avec `~/.gitconfig` (`includeIf`) + garde-fou d’email avant commit, connecteurs natifs **GitLab REST v4** et **GitHub REST** (connexion navigateur **GitLab OAuth 2.0 + PKCE** avec renouvellement automatique de `refresh_token`, **GitHub Device Flow**, ou PAT), stockage des jetons dans le [coffre du système](docs/developpement.md#environnements-isolés), assistant `~/.ssh/config` avec aperçu, et clonage multi-providers avec **Shallow Clone** et **Sparse Checkout**.
- **Flux quotidien, Conflits, Worktrees, Terminal & Activity Logs (Jalon 4).** Gestion complète des **Worktrees** (création, ouverture en onglet, verrouillage, suppression sûre y compris du worktree actif avec fermeture auto d’onglet, retour au dépôt principal et `--force` si dirty, prune), **résolveur de conflits guidé** en dialogue modal bloc par bloc au clavier (`1` Mine, `2` Theirs, `3` Both, `4` Theirs first, `Entrée` suivant, *Continue / Skip / Abort*) + prédiction `git merge-tree`, opérations sur branches dans l’UI (création, renommage, suppression via bouton au survol ou menu contextuel `-d`/`-D`, checkout, glisser-déposer Merge/Rebase/Fast-forward, fast-forward sans checkout `git update-ref`, Reset soft/mixed/hard, Revert ; options avancées Pull/Push prêtes côté backend Rust), **Undo/Redo** (pile réécriture + pile opérations locales), **[terminal intégré](docs/guide.md#terminal-intégré-journal-dactivité-et-outils-avancés)** ancré sous le graphe (saisie par ligne avec `Ctrl+C`/`Ctrl+D`, rendu VT/ANSI enrichi couleurs 16/256/TrueColor et curseur/effacement, streaming UTF-8 incrémental, sans modes TUI plein écran), **Activity Logs** (opérations Git tracées) et modale **Hook Failed** sur échec d’un hook de commit.
- **Réécriture & Squash direct.** Cherry-pick multi-commits ordonné, rebase interactif (`pick`, `reword`, `squash`, `fixup`, `drop`) testé en worktree temporaire, plus raccourcis **Squash plusieurs commits…**, **Tout squash en 1 commit** et **Squash…** depuis une plage A/B.
- **Launchpad cross-dépôts, MR/PR & Outils avancés (Jalon 5).** Onglet épinglé **Launchpad** (*Mes MR / PR* en 6 groupes dont *Ready to Merge* avec **Merge** direct, *Projets suivis*, *WIPs*, *My Issues*, *All*, *Snoozed*, filtres Workspace / Forge / Labels / Texte), **whitelist de projets et de groupes** (ex. `affluences/affluences-services`) via combobox dynamique à ajout/suppression instantanés, **cloche de notifications in-app** pour les nouvelles MR et mises à jour, bouton **Ouvrir** dans le navigateur sur chaque MR/Issue/CI (`/usr/bin/open`), sections *Pull / Merge Requests* et *Issues* dans le dépôt avec badge `!N` sur le graphe, création de MR/PR avec templates et `merge-tree`, **View changes** pour comparer les versions A/B dans le mode courant (Split par défaut), *Start branch from issue*, copie de liens vers les commits et les branches distantes sur la forge, avatars d’auteurs, *Smart Branch Visibility*, profondeur du graphe (plafonnée à 300 commits/page), recherche dans les diffs (`-S`/`-G`), assistant `git bisect`, Git LFS et sous-modules.
- **Limites connues.** Vedr permet de parcourir l’historique des dépôts nus. Le WIP, l’indexation et la création de commits exigent une copie de travail. Sur Mac, la signature locale est ad hoc. Le workflow de publication exige une signature Developer ID et une notarisation Apple.

## Product Principles

- Rendre l’origine d’un changement facile à retrouver.
- Garder visibles le dépôt courant, l’état examiné et les deux bornes d’une comparaison.
- Permettre de poursuivre une piste puis de retrouver son contexte exact.
- Donner la portée d’une écriture avant validation : indiquer l’index pour un commit, la version source pour une restauration et la destination pour une publication.
- Garder `~/.gitconfig` comme source de vérité des identités Git, stocker les jetons dans le coffre natif de chaque système, et isoler strictement les environnements `prod`, `dev` et `test`.

## Accessibility & Inclusion

Le clavier permet de suivre le parcours d’enquête, d’ouvrir et parcourir les diffs et de revenir au point de départ. Les états importants sont identifiables par leur texte ou leur forme en plus de la couleur. La validation visuelle et avec les technologies d’assistance se fait à taille réelle dans WKWebView. [Critères de validation](charte_graphique_vedr.md#7-validation)

## Evidence on Hand

[Guide principal](docs/guide.md) · [Plan de route](ROADMAP.md) · [Inventaire des usages GitKraken](gitkraken.md) · [Charte et états annotés](charte_graphique_vedr.md) · [Système de design](DESIGN.md) · [Tests moteur Git](src-tauri/tests/repository.rs) · [Tests Jalons 1–5 & OAuth](src-tauri/tests/) · [Tests UI Chrome](tests/ui.test.mjs)
