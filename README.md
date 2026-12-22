# Vedr

[![Vedr quality](https://github.com/Shengael/vedr/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Shengael/vedr/actions/workflows/quality.yml)

Vedr est un client Git de bureau natif pour macOS conçu pour explorer, comparer, modifier l’historique et piloter un parc multi-dépôts GitLab et GitHub au quotidien. Il ouvre les dépôts ordinaires, les worktrees liés et les dépôts nus. Le bundle local se construit et se teste sur Apple Silicon.

- [Démarrage et chargement](#démarrage-et-chargement) · [Multi-dépôts, onglets et Launchpad](#multi-dépôts-onglets-et-launchpad) · [Graphe, inspecteur droit et diff plein écran](#graphe-inspecteur-droit-et-diff-plein-écran)
- [Branches, worktrees et conflits](#branches-worktrees-et-conflits) · [Modifications locales, index et stashs](#examiner-les-modifications-locales)
- [Réécriture et squash](#réécrire-lhistorique-et-squash) · [Profils, Préférences, OAuth et clonage](#profils-préférences-oauth-et-clonage)
- [Terminal intégré, Journal d’activité et outils avancés](#terminal-intégré-journal-dactivité-et-outils-avancés) · [Points d’entrée du code](#points-dentrée-du-code) · [Construire et vérifier](#construire-et-vérifier)

**Accès rapide** · [Menus du graphe](#menus-du-graphe) · [Changer de profil](#changer-de-profil) · [Choisir un thème](#choisir-un-thème) · [Version de production](#version-de-production)

Le [périmètre produit](PRODUCT.md) décrit les usages livrés, le [plan de route](ROADMAP.md) synthétise l’architecture des 5 jalons réalisés, la [charte illustrée](charte_graphique_vedr.md) présente l’identité de marque et les parcours, le [système de design](DESIGN.md) précise les tokens et composants, l’[inventaire GitKraken](gitkraken.md) évalue la parité fonctionnelle et [AGENTS.md](AGENTS.md) rassemble les conventions techniques du dépôt.

## Démarrage et chargement

Après avoir [construit l’application](#construire-et-vérifier), ouvrez **Vedr** pour utiliser vos données de production. **Vedr Dev** et **Vedr Debug** partagent un [environnement séparé](#environnements-isolés).

Le « V » de Vedr apparaît pendant l’ouverture de la session. Si Vedr restaure plusieurs onglets, le compteur indique celui en cours de traitement. Vedr ignore les dépôts devenus indisponibles et affiche *Repository Management* si aucun onglet ne peut être restauré. L’écran de démarrage n’impose aucune durée minimale.

Une fine barre en haut de la fenêtre signale l’ouverture d’un dépôt, un changement de branche ou une opération sur les fichiers de travail. Elle indique une activité en cours, sans estimer le temps restant. Pour un *Fetch*, une lecture de diff ou une actualisation du Launchpad, l’indicateur apparaît directement dans la commande ou la vue concernée.

Les messages temporaires du dépôt disparaissent après 4,5 secondes. Le délai passe à 10 secondes pour **Afficher ce commit**. Le survol ou le focus clavier suspend la fermeture. Le délai repart quand vous quittez le message. Vous pouvez aussi le fermer avec **×**. Dans les préférences, les confirmations disparaissent après 4,5 secondes et les erreurs restent visibles.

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
2. **Inspecteur droit & Diff central plein écran.** Cliquer sur un commit garde le graphe visible au centre et affiche à droite les métadonnées (message complet, auteur, date, parents, actions *Lien Forge*, *Revert*, *Reset…*) et la **liste complète des fichiers** (bascule **Path / Tree** et bouton **Tous** / *View all files*). **Un simple clic sur n’importe quel fichier** ouvre immédiatement le **Diff central plein écran** dans le mode courant (**Split** par défaut), replie le panneau gauche en rail d’icônes de 40 px et conserve la liste des fichiers à droite pour enchaîner la revue. Cliquer sur **`×`** ou appuyer sur `Échap` ramène au graphe à la même position de scroll.
3. **Outils du diff.** Sous **Diff**, choisissez **Split**, **Inline** ou **Hunk**. Le choix reste actif quand vous passez au fichier suivant. Pour régler le mode initial, ouvrez **Préférences → Éditeur & Diff → Mode Diff par défaut**. La vue **Fichier** affiche le contenu complet. Utilisez `⌥↑` et `⌥↓` pour parcourir les blocs, ou `⌘F` pour chercher dans le diff. Pour les fichiers texte, Vedr colore la syntaxe, met en évidence les changements mot à mot et propose **Sans espaces**, l’expansion du contexte (+20 lignes ou fichier complet) et le retour à la ligne (*Word wrap*). Les images se comparent côte à côte, par glissement ou par superposition. **Éditer** ouvre l’éditeur externe. **Restaurer depuis ce commit** permet de récupérer une ancienne version.
4. **Comparer A/B, Historique & Blame.** Sélectionner `A`, puis **Comparer A/B** et `B` (ou `Maj + clic` sur `B`). Un merge seul propose un sélecteur de parent. Dans le diff central, ouvrir **Historique** (`--follow`, 200 commits) ou **Blame** (1 500 lignes) ; cliquer sur une ligne révèle son commit dans le graphe, puis **Retour à la comparaison** restaure la comparaison, le fichier et le défilement.

### Lire les branches et les tags

La colonne **Branches / Tags**, à gauche du graphe, relie chaque groupe d’étiquettes à son commit. L’icône d’écran indique une branche locale, le nuage une branche distante et la coche la branche active. Si `main` et `origin/main` pointent sur le même commit, les deux icônes peuvent accompagner un seul nom. Survolez l’étiquette pour lire le nom complet ou le compteur **+N** pour découvrir les références supplémentaires.

Sur une ligne sans étiquette de branche, le survol ou le focus clavier peut faire apparaître un nom atténué. Vedr suit les premiers parents depuis les références connues et privilégie la branche épinglée, puis la branche active. Un commit peut appartenir à plusieurs branches. Cette indication laisse le menu du commit inchangé.

Dans le graphe, `↑`, `↓`, `Début` et `Fin` déplacent le focus. Le séparateur vertical de l’inspecteur droit se redimensionne à la souris ou avec `←`/`→`.

### Menus du graphe

Faites un clic droit sur une branche dans le panneau gauche, sur son étiquette ou sur son dernier commit. Si plusieurs branches partagent la ligne, faites un clic droit directement sur le nom voulu. Sur la ligne elle-même, Vedr privilégie la branche active, puis une branche locale, puis une distante. Une étiquette groupée cible la branche locale. Pour viser sa branche distante, faites un clic droit sur son nom dans **Distantes**.

| Cible du clic droit | Actions proposées selon l’état du dépôt |
| --- | --- |
| Branche active | **Pull**, **Push**, définition du suivi amont, renommage et application d’un patch. |
| Autre branche locale | Checkout, création d’un worktree depuis la branche ou le commit, fusion, rebase, renommage et suppression locale. |
| Branche distante, par exemple `origin/main` | **Checkout → Extraire « origin/main » en local…** pour travailler sur cette branche. **Fusionner** ou **Rebaser** pour intégrer ses changements à la branche active. **Avancer** apparaît si le graphe chargé confirme que le fast-forward est possible. |
| Commit qui n’est en tête d’aucune branche | Checkout en HEAD détachée, création d’une branche ou d’un worktree, cherry-pick, rebase, reset ou revert selon le commit. |

Pour **comparer deux commits**, sélectionnez le premier puis faites un clic droit sur le second et choisissez **Comparer avec le commit sélectionné**. Les autres actions visent le commit cliqué, même si la sélection est ailleurs.

- **Tags.** Créez un tag léger ou un tag annoté avec un message. Le tag est créé localement sur le commit visé.
- **Copie.** Copiez le SHA, le nom de branche ou, pour une référence distante, le lien vers la branche sur la forge. Le lien du commit utilise le dépôt distant ciblé ou `origin` quand il est disponible.
- **Patch.** **Copier le patch du commit** est disponible hors commits de fusion. Sur la branche active, **Appliquer un patch…** applique le texte collé à la copie de travail. Inspectez ensuite le WIP avant d’indexer les changements.
- **Historique.** Sur `HEAD` avec un seul parent, vous pouvez modifier le message ou retirer le commit. Sur un ancêtre relié à `HEAD` par une suite linéaire de commits chargés, le rebase interactif porte sur les commits qui suivent cet ancêtre.

## Branches, worktrees et conflits

Avant de confirmer une suppression distante, vérifiez le nom de la branche et l’adresse du serveur dans le dialogue. Vedr vérifie que les adresses de fetch et de push concordent et utilise `--force-with-lease` avec le SHA connu localement pour refuser une suppression si la branche a changé sur le serveur. La suppression locale reste indépendante.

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

Opérations de branches exposées dans l’interface : création, **renommage**, **suppression** (bouton corbeille au survol sur chaque branche locale non active + menu natif au clic droit avec suppression sûre `-d` et proposition automatique de forçage `-D` si non fusionnée), **glisser-déposer d’une branche sur une autre** (Merge, Rebase, Fast-forward), fast-forward sans checkout (`git update-ref`), **Reset** (`soft` / `mixed` / `hard`) et **Revert**. Les dossiers de branches s’indentent hiérarchiquement par niveau de profondeur (`--depth`). La section **Worktrees** permet de lister (`git worktree list --porcelain -z`), créer, ouvrir en onglet, verrouiller, supprimer et pruner les worktrees — y compris lorsque le worktree supprimé est actuellement ouvert (l’onglet se ferme automatiquement, la vue rebascule sur le dépôt principal, un prune nettoie un dossier déjà disparu et un dialogue propose `--force` s’il contient des modifications locales).

### Résolveur de conflits guidé

Vedr prédit les conflits sans toucher au worktree via `git merge-tree --write-tree`. Lorsqu’un merge, rebase, cherry-pick ou revert entre en conflit, un bandeau dédié s’affiche au-dessus du graphe et ouvre le dialogue modal du **résolveur de conflits** : résolution bloc par bloc au clavier (`1` branche courante, `2` branche entrante, `3` Les deux, `4` entrante d’abord, `Entrée` pour valider et passer au fichier suivant) avec aperçu du résultat retenu, gestion des conflits binaires / suppression-modification, et boutons **Continue / Skip / Abort**.

## Examiner les modifications locales

La ligne **WIP · Modifications locales** apparaît au-dessus de `HEAD` (ou en tête avant le premier commit) dès que la copie de travail contient des changements. Elle liste **Indexés**, **Non indexés** et **Non suivis** ; un clic sur un fichier ouvre son diff en grand format.

- **Indexation complète ou partielle.** Pour le fichier entier, utilisez **Indexer** ou **Désindexer**. Pour une sélection partielle, ouvrez **Diff → Split** sur un fichier texte compatible du WIP. Dans **Non indexés**, utilisez **Indexer le bloc** ou le **+** en marge de la ligne ajoutée ou supprimée. Dans **Indexés**, utilisez **Désindexer le bloc** ou le **−**. Les zones hachurées servent à aligner les deux versions. La vue **Fichier** montre une seule version.
- **Restauration & poubelle.** **Restaurer le fichier** ramène un fichier non indexé à l’index ou un fichier indexé à `HEAD` (avec confirmation explicite et protection contre l’écrasement de fichiers non suivis ou ignorés). La poubelle annule toutes les modifications suivies.
- **Créer un commit.** Vérifie l’identité Git attendue pour le dépôt (bandeau d’alerte avant commit si divergence) et exécute les hooks configurés. En cas d’échec d’un hook de commit (`pre-commit`, `commit-msg`), la modale **Hook Failed** affiche la sortie complète du terminal avec choix *Annuler* ou *Ignorer (`--no-verify`)*.

### Stashs

La section **Stashs** liste les stashs du dépôt (fichiers suivis et non suivis). Depuis le WIP, **Créer un stash** met les changements de côté (option *Inclure les fichiers non suivis*). Sur un stash sélectionné : **Restaurer le fichier**, **Réappliquer le stash**, **Pop** (réapplique puis supprime uniquement en cas de réussite) ou supprimer via la poubelle, toujours avec confirmation.

## Réécrire l’historique et squash

Depuis **Opérations** au-dessus du graphe (sur une branche locale propre) :

- **Cherry-pick…** sélectionne et ordonne plusieurs commits sans fusion (**Monter** / **Descendre** / **Retirer**).
- **Rebase interactif…** sélectionne la base exclue et la nouvelle base cible, puis permet de réordonner et choisir `pick`, `reword`, `squash`, `fixup` ou `drop` par commit — avec un bouton **Tout squash en 1 commit** pour fusionner toute la plage en un clic.
- **Squash plusieurs commits…** ouvre directement l’éditeur en mode *Squash de commits* : sélectionne le commit parent juste avant les commits à fusionner, pré-remplit le 1er commit en `reword` (message combiné éditable) et les suivants en `fixup`. Accessible aussi via le bouton **Squash…** d’une comparaison de plage (`Maj + clic`).
- **Undo / Redo.** Deux piles distinctes coexistent pendant la session : **Opérations → Annuler / Rétablir la réécriture** (`rewrite.rs`) pour les cherry-picks, rebases et squashs, et les boutons **Undo / Redo** de la barre supérieure (`branch_ops.rs`) pour les commits, créations, renommages et suppressions de branche, fast-forwards, merges, rebases, resets et reverts. Toute réécriture est pré-validée dans un worktree temporaire : en cas de conflit, la branche source reste intacte.

## Profils, Préférences, OAuth et clonage

### Changer de profil

1. Dans le sélecteur en haut à droite ou sous **Préférences → Profil actif** (`⌘,`), choisissez le profil à configurer. Pour en créer un, allez dans **Profils → Ajouter un profil**, enregistrez-le puis cliquez sur **Activer**.
2. Ouvrez **Intégrations**. Vérifiez le nom du profil dans le titre, choisissez GitLab ou GitHub et connectez le compte voulu. Le bouton **Tester** vérifie la connexion. Répétez l’opération dans l’autre profil pour lui associer ses propres comptes.
3. Depuis **+** ou `⌘T`, créez un workspace ou ouvrez vos dépôts. En revenant à ce profil, vous retrouvez l’ordre des onglets et le dépôt actif. Si aucun dépôt actif ne peut être restauré, **Repository Management** s’affiche. Si vous changez de profil depuis **Intégrations**, cette section reste ouverte pour le nouveau profil.

| Portée | Données et réglages |
| --- | --- |
| Profil actif | Workspaces, favoris, dépôts récents, onglets de dépôts et worktrees, onglet actif, comptes GitLab et GitHub, identité Git attendue et dossier de clonage par défaut. |
| Environnement Vedr | Mode d’apparence, palette, préférences générales et mode de diff par défaut. Dev et Debug partagent ces réglages. |
| Dépôt Git | Fichiers, index, branches et configuration Git locale. Si vous ouvrez le même dépôt dans deux profils, vous retrouvez les mêmes modifications sur disque. |

**Exemple.** Ouvrez deux dépôts professionnels avec le profil *Affluences*, puis passez à *Shengael* pour ouvrir un projet personnel. Au retour sur *Affluences*, les deux onglets professionnels réapparaissent et le projet personnel reste dans *Shengael*.

**Première ouverture après la mise à jour.** Vedr attribue les anciens onglets, favoris, dépôts récents et éléments sans profil au profil actif de cet environnement. Les workspaces et comptes déjà attribués conservent leur propriétaire. Si un autre profil semble vide, revenez au profil utilisé avant la mise à jour.

**Supprimer un profil.** Dans **Intégrations**, déconnectez d’abord ses comptes. Activez ensuite un autre profil et confirmez la suppression dans **Profils**. Vedr oublie les workspaces et les onglets associés. Les dépôts restent sur disque.

### Choisir un thème

Dans **Préférences → Apparence UI**, choisissez le mode **Système**, **Clair** ou **Sombre**. Les trois miniatures montrent le graphe dans la palette sélectionnée. **Système** suit les changements d’apparence de macOS.

Chaque carte présente les variantes claire et sombre d’une même palette. Choisissez **Vedr**, **Neutre**, **Chat**, **Bosquet**, **Océan**, **Braise** ou **Iris**. Le changement est immédiat et le choix est conservé au prochain lancement. Vedr sombre est utilisé à la première ouverture et en cas de préférence inconnue.

### Identités, comptes et clonage

Les profils séparent les connexions aux forges dans Vedr. Changer de profil ne réécrit pas l’identité Git du dépôt, les règles SSH ou les identifiants gérés par Git. Pour vérifier l’identité avant un commit, Vedr privilégie les règles associées à l’URL d’origine, puis au dossier du dépôt. À défaut, il utilise le profil actif.

Si **Tester** fonctionne dans **Intégrations** mais que **Pull** ou **Push** échoue, vérifiez aussi les accès Git du dépôt. Pour SSH, vérifiez la clé chargée dans l’agent et l’hôte connu. Pour HTTPS, vérifiez le gestionnaire d’identifiants Git. Gardez les jetons et mots de passe hors des URL.

- **Identités Git & SSH.** Lit `~/.gitconfig` et `includeIf "gitdir:..."`, signale les écarts avant commit et génère les règles `includeIf` à la demande. L’assistant SSH affiche un aperçu exact avant toute écriture dans `~/.ssh/config`.
- **Comptes GitLab & GitHub + Keychain.** Stockage exclusif des jetons dans le **Trousseau macOS** (`/usr/bin/security -i` par stdin, jamais dans `argv`). Connexion par **navigateur** (**GitLab OAuth 2.0 + PKCE** sur `http://127.0.0.1:41839/callback` avec rafraîchissement automatique du `refresh_token`, **GitHub Device Flow** sans secret client) ou par **Personal Access Token** (PAT). Les requêtes API passent par `/usr/bin/curl` sans dépendance à `gh`/`glab`.
- **Clonage & synchronisation.** Le modal **Cloner…** propose trois onglets (`URL`, `GitLab`, `GitHub` — les instances self-managed se sélectionnent via le compte associé), avec recherche dans les dépôts distants, **Shallow Clone** (`--depth`) et **Sparse Checkout**. **Fetch** met à jour les références de suivi ; **Pull** avance la branche par *fast-forward* dans l’interface ; **Push** publie la branche courante sans forçage avec option de suivi amont et bandeau d’avertissement ambre si la branche distante ciblée diffère de la branche locale *(les variantes backend `PullBranchMode` FF/Merge/Rebase et `PushBranchOptions` `--force-with-lease`/`--tags` dans `session.rs` → `pull_with_mode`/`push_with_options` dans `branch_ops.rs` ne sont pas encore exposées dans le dialogue réseau)*.

## Terminal intégré, Journal d’activité et outils avancés

- **Terminal intégré.** Dock shell multi-onglets redimensionnable verticalement (`$SHELL`, fallback `/bin/zsh`) ancré sous le graphe (saisie par ligne avec `Ctrl+C` / `Ctrl+D`), ouvert directement dans le dossier du dépôt ou worktree actif via POSIX `libc::openpty`, avec rendu VT/ANSI enrichi (couleurs 16/256/TrueColor, séquences curseur et effacement, suppression des modes privés et de `ESC =`/`ESC >`, streaming UTF-8 incrémental préservant les caractères multi-octets entre deux lectures, redimensionnement PTY au `resize` de la fenêtre et polices Nerd Font en fallback ; hors modes TUI plein écran comme l’écran alternatif `?1049h`).
- **Journal d’activité (`Journal`).** Journal consultable et filtrable des opérations Git tracées (`branch_ops`, `conflicts`, `worktree_mgmt`, `launchpad`, `advanced_git`), affichant la commande exécutée, son horodatage, sa durée, son statut et sa sortie dépliable.
- **MR / PR & Issues dans le dépôt.** Sections dédiées dans le panneau gauche, badge `!N`/`#N` sur les branches du graphe, création de MR/PR avec [détection du premier modèle disponible dans le dépôt ouvert](src-tauri/src/launchpad.rs) et prévisualisation `merge-tree`, **View changes** pour ouvrir la comparaison A/B dans le mode courant (Split par défaut), *Start branch from issue* et copie du lien d’un commit depuis **Lien Forge** ou du lien d’une branche distante depuis les [menus du graphe](#menus-du-graphe).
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
| Menus contextuels du graphe | [Actions selon la cible](prototype/commit-menu.mjs), [menu macOS](src-tauri/src/context_menu.rs), [exécution des commandes](src-tauri/src/session.rs) |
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

Lors du premier build, Cargo télécharge les dépendances manquantes. Le script signe le bundle localement et vérifie sa signature.

### Version de production

Depuis la racine du dépôt, compilez la version optimisée pour macOS et vérifiez sa signature locale. Le script crée ou remplace `dist/Vedr.app` sans lancer l’application.

```sh
./scripts/build-macos.sh prod
codesign --verify --strict --verbose=2 "dist/Vedr.app"
```

Pour utiliser la nouvelle version, quittez toute instance de Vedr déjà ouverte, puis lancez `open "dist/Vedr.app"`. Cette version utilise les données de production. Pour tester avec des données séparées, choisissez [Dev ou Debug](#environnements-isolés).

La signature ad hoc convient à l’usage local. Une distribution publique nécessite une signature Developer ID et une notarisation Apple.

### Contrôles de développement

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

La vérification locale du 22 décembre 2026 a validé 79 tests Rust, 23 tests JavaScript et 11 scénarios Chrome, ainsi que les parcours natifs WKWebView. Elle couvre notamment la restauration des onglets par profil, la séparation des comptes, le mode Système, la fermeture des messages et l’indexation partielle en Split. Les résultats de la branche principale sont disponibles dans le [workflow macOS](https://github.com/Shengael/vedr/actions/workflows/quality.yml?query=branch%3Amain).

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
