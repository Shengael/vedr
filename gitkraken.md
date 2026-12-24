# GitKraken Desktop — mes usages et leur couverture dans Vedr

J’utilise GitKraken au quotidien pour piloter mes dépôts professionnels sur **GitLab.com** (`Affluences`, ~86 dépôts) et mes dépôts personnels sur **GitHub.com** (`Shengael`), comprendre l’origine d’un problème et intervenir sur l’historique Git. Le design, la lisibilité du graphe et la rapidité de bascule entre dépôts, diffs et MR/PR comptent particulièrement.

Les mentions **Couvert**, **Partiel** et **Absent** reflètent l’état réel livré dans Vedr (MVP + Jalons 1 à 5 + évolutions UX). Le [guide de Vedr](docs/guide.md) détaille les gestes et le [plan de route](ROADMAP.md) synthétise l’architecture réalisée.

## Apparence et lisibilité

- **Couvert** — Comparer les palettes dans [les préférences de Vedr](docs/guide.md#choisir-un-thème), suivre l’apparence du système ou choisir le mode clair ou sombre et retrouver le choix enregistré au lancement suivant.
- **Partiel** — Le choix porte sur les thèmes fournis. Le sélecteur ne permet pas de composer ni d’importer une palette personnelle.

## Visualisation, diff et diagnostic de l’historique

- **Couvert** — Lire les divergences et les fusions dans le graphe, avec les branches, les tags et les badges MR/PR (`!N` / `#N`). Rechercher un commit par sujet, auteur ou SHA au-delà de la page courante. Suivre l’historique d’un fichier (`--follow`) et utiliser le blame (1 500 premières lignes) depuis un commit ou une comparaison A/B, avec **Retour à la comparaison** restaurant le contexte et la position du graphe.
- **Couvert** — [Lire les branches et les tags](docs/guide.md#lire-les-branches-et-les-tags) sur un même commit. Survoler le nom affiché ou **+N** pour déplier la liste, puis double-cliquer sur la référence voulue pour le checkout ou faire un clic droit pour son menu. Les branches locale et distante de même nom peuvent partager une étiquette.
- **Couvert** — Comparer deux commits (ou une plage via `Maj + clic`), ou un commit et la copie de travail (WIP), et choisir le parent de référence sur un merge.
- **Couvert** — Filtrer le panneau des références, isoler une branche locale ou distante avec **Solo**, épingler une branche à gauche, configurer les colonnes (SHA, auteur, date, mémorisées par dépôt), activer les **avatars d’auteurs**, **Smart Branch Visibility** et la **profondeur du graphe** (réglable dans Colonnes / Préférences, plafonnée à 300 commits par page côté backend).
- **Couvert** — **Inspecteur droit + Diff central plein écran.** L’inspecteur droit affiche les métadonnées du commit et la liste complète des fichiers (**Path / Tree / Tous**). Un **simple clic sur un fichier** ouvre le diff en grand format au centre (repli automatique du panneau gauche en rail d’icônes, retour via `×` ou `Échap`) en modes **Split** (avec hachures d’alignement), **Inline**, **Hunk** et **File View**, avec coloration syntaxique, diff intra-ligne, *Sans espaces*, expansion de contexte, *Word wrap*, recherche intra-diff (`⌘F`), navigation par hunk (`⌥↑`/`⌥↓`), diff d’images (*2-up*, *swipe*, *onion-skin*) et ouverture dans l’éditeur externe.
- **Couvert** — Ouvrir le [menu d’un fichier](docs/guide.md#menu-des-fichiers) par clic droit en mode **Liste par chemin** ou **Arborescence**. Consulter l’historique ou le blame, comparer les versions dans un outil externe, copier le chemin, ouvrir le fichier local, ouvrir son dossier, le placer dans la corbeille ou restaurer une version.
- **Couvert** — **[Terminal intégré](docs/guide.md#terminal-intégré-journal-dactivité-et-outils-avancés)** (multi-onglets, saisie par ligne avec `Ctrl+C`/`Ctrl+D`, rendu VT/ANSI enrichi hors modes TUI plein écran) ancré sous le graphe, ouvert directement dans le dossier du dépôt ou worktree courant.
- **Couvert** — Recherche dans le contenu des diffs (`git log -S` / `-G`) et assistant `git bisect` intégré.

[Guide de l’interface](https://help.gitkraken.com/gitkraken-desktop/interface/) · [Diff, historique et blame](https://help.gitkraken.com/gitkraken-desktop/diff/) · [Recherche de commits](https://help.gitkraken.com/gitkraken-desktop/search/)

## Préparation, conflits et récupération des changements

- **Couvert** — Indexer, désindexer et créer un commit, avec sélection partielle par bloc (hunk) ou par ligne sur les diffs texte compatibles, y compris [en Split dans le WIP](docs/guide.md#examiner-les-modifications-locales), garde-fou d’identité avant commit et modale **Hook Failed** en cas de rejet d’un hook Git.
- **Couvert** — Abandonner les modifications suivies (par fichier ou globalement) et **restaurer directement un fichier depuis un ancien commit** dans la copie de travail (avec confirmation explicite et protection des fichiers non suivis ou ignorés).
- **Couvert** — Créer, inspecter, restaurer un fichier, réappliquer, supprimer ou faire un **Pop** sur un stash (y compris avec fichiers non suivis).
- **Couvert** — **Résolution guidée de conflits** (bandeau d’état + dialogue modal, choix *Mine / Theirs / Both / Theirs first* bloc par bloc au clavier `1`/`2`/`3`/`4`, `Entrée` pour valider et passer au fichier suivant, conflits binaires, *Continue / Skip / Abort*) et prédiction sans toucher au worktree via `git merge-tree`.

[Staging et abandon de changements](https://help.gitkraken.com/gitkraken-desktop/staging/) · [Stashes](https://help.gitkraken.com/gitkraken-desktop/stashing/)

## Réécriture de l’historique et gestion des branches

- **Couvert** — [Menu au clic droit](docs/guide.md#menus-du-graphe) adapté à la branche active, aux autres branches locales ou distantes, aux tags et aux commits de l’historique. On peut notamment définir le suivi, extraire une branche distante, créer un tag léger ou annoté, copier un patch ou l’appliquer sur la branche active.
- **Partiel** — La suppression locale et la suppression distante se confirment séparément. Vedr vérifie que la branche distante pointe encore sur le commit attendu avant de la supprimer.
- **Couvert** — Cherry-pick multi-commits ordonné, rebase interactif (`pick`, `reword`, `squash`, `fixup`, `drop`) testé en worktree temporaire, **Squash plusieurs commits…** direct (et bouton *Tout squash en 1 commit* + *Squash…* sur une plage A/B), création, **renommage** et **suppression** de branche (bouton corbeille au survol + menu contextuel au clic droit, suppression sûre `-d` avec bascule guidée vers `-D` si non fusionnée), **glisser-déposer d’une branche sur une autre** (Merge / Rebase / Fast-forward), fast-forward sans checkout (`git update-ref`), **Reset** (soft/mixed/hard) et **Revert**.
- **Partiel** — **Undo / Redo** multi-niveaux pendant la session via deux piles : *Opérations → Annuler / Rétablir la réécriture* (cherry-pick, rebase, squash) et *Undo / Redo* de la barre supérieure (commit, création de branche avec ou sans checkout, renommage et suppression de branche, fast-forward, merge, rebase, reset, revert). Le checkout simple et le Pull UI ne sont pas encore enregistrés dans cette pile.

[Branches et rebases](https://help.gitkraken.com/gitkraken-desktop/branching-and-merging/) · [Cherry-pick](https://help.gitkraken.com/gitkraken-desktop/cherrypick/) · [Undo/Redo](https://help.gitkraken.com/gitkraken-desktop/undo-and-redo/)

## Dépôts pro (GitLab.com) et perso (GitHub.com)

- **Couvert** — **Repository Management, Workspaces & onglets multi-dépôts.** Barre d’onglets persistante (dépôts + worktrees, `⌘1`–`⌘9`, `⌘T`, `⌘W`), sélecteur rapide filtrable (dépôts principaux uniquement, hors worktrees liés et chemins supprimés), hub *Repository Management* (*Dépôts ouverts*, *Favoris*, *Récents*, *Tous les dépôts*, Workspaces locaux avec branche, `↑/↓`, résumé WIP et actions groupées *Fetch all* / *Pull all (FF)* / *Fermer les onglets*) et rafraîchissement arrière-plan borné pour 86+ dépôts.
- **Couvert** — **Clonage multi-providers.** Onglets `URL`, `GitLab`, `GitHub` (instances self-managed via le compte associé), recherche dans les dépôts distants accessibles, destination mémorisée par profil, **Shallow Clone** (`--depth`) et **Sparse Checkout**.
- **Partiel** — **Synchronisation.** Checkout local/distant (réalignement, nouvelle branche ou ouverture de worktree), Fetch, Pull en *fast-forward* et Push sans forçage avec suivi amont dans l’interface. Les modes Pull *Merge*/*Rebase* et Push `--force-with-lease`/tags sont prêts dans le backend Rust (`branch_ops.rs`) mais pas encore exposés dans le dialogue réseau.
- **Couvert** — **Worktrees.** Section dédiée *Worktrees* dans le panneau gauche : lister, créer, ouvrir en onglet dédié, verrouiller, supprimer (y compris depuis l’onglet du worktree actif avec fermeture auto, retour au dépôt principal, prune si déjà absent et dialogue `--force` si dirty) et pruner.
- **Couvert** — **Profils pro/perso (`Affluences` ↔ `Shengael`), Préférences & OAuth.** [Chaque profil](docs/guide.md#changer-de-profil) conserve ses comptes GitLab/GitHub, workspaces, onglets, favoris, dépôts récents, dossier de clonage et identité Git attendue. Les changements sur disque restent visibles dans les profils qui ouvrent le même dépôt. Écran Préférences complet (`⌘,`), synchronisation `~/.gitconfig` + `includeIf` + garde-fou avant commit, assistant `~/.ssh/config` avec aperçu, **connexion navigateur OAuth** (GitLab PKCE + refresh auto, GitHub Device Flow) ou PAT. Les jetons sont conservés dans le [coffre du système](docs/developpement.md#environnements-isolés).
- **Couvert** — Visibilité et actions dédiées **Sous-modules** (`init`/`update`) et **Git LFS** (`lfs pull`).

[Workspaces et Repo Management](https://help.gitkraken.com/gitkraken-desktop/workspaces/) · [Profils](https://help.gitkraken.com/gitkraken-desktop/profiles/) · [Clonage](https://help.gitkraken.com/gitkraken-desktop/open-clone-init/) · [Sous-modules](https://help.gitkraken.com/gitkraken-desktop/desktop-working-with-repositories/) · [Git LFS](https://help.gitkraken.com/gitkraken-desktop/git-lfs/) · [Worktrees](https://help.gitkraken.com/gitkraken-desktop/worktrees/)

## Merge / Pull requests, journaux et liens directs

- **Couvert** — Sections `PULL / MERGE REQUESTS` et `ISSUES` dans le panneau gauche, badge MR/PR à côté du message de commit (`!N` / `#N`), création de MR/PR avec templates et `merge-tree`, **View changes** pour ouvrir la comparaison A/B dans le mode courant (Split par défaut), et *Start branch from issue*.
- **Couvert** — **Activity Logs** (opérations Git tracées, durée, statut et sortie) et modale **Hook Failed** en cas d’échec d’un hook de commit.
- **Partiel** — Copier le lien d’un commit depuis **Lien Forge** ou le [menu du graphe](docs/guide.md#menus-du-graphe), et celui d’une branche distante par clic droit. Le Launchpad ouvre les MR/PR dans le navigateur. Les liens de tags et de MR/PR restent à intégrer au menu de copie.

[Diff de PR](https://help.gitkraken.com/gitkraken-desktop/diff/) · [Activity Logs](https://help.gitkraken.com/gitkraken-desktop/activity-logs/) · [Liens directs](https://help.gitkraken.com/gitkraken-desktop/linking/)

## Launchpad (triage cross-dépôts GitLab & GitHub)

- **Couvert** — Onglet épinglé **Launchpad** avec :
  - **Mes MR / PR** (GitLab + GitHub) filtrables par Workspace, Forge, Labels et texte, regroupées en 6 états actionnables (*Ready to Merge* avec bouton **Merge** direct, *Failing CI* + *CI Logs*, *Needs My Review*, *Unassigned Reviewers*, *Waiting For Review*, *Draft*) et bouton **Ouvrir** dans le navigateur ;
  - **Projets suivis (Whitelist)** de projets et de groupes (ex. `affluences/affluences-services`) via combobox dynamique à ajout/suppression instantanés pour suivre les MR d’équipe même sans y être affecté ;
  - **Notifications in-app** via la cloche dans la barre supérieure (nouvelles MR et mises à jour) ;
  - **WIPs** (tous les dépôts modifiés du Workspace actif ouvrables en 1 clic), **My Issues**, **All** et **Snoozed**.
- **Absent (hors besoin déclaré)** — Fonctions SaaS propres à GitKraken (*Cloud Patches*, *Teams*, intégrations Jira/Trello, agents intégrés).

[Launchpad](https://help.gitkraken.com/gitkraken-desktop/gitkraken-launchpad/)
