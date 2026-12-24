# Guide de Vedr

[Accueil](../README.md) · [Installer Vedr](../README.md#installer-vedr) · [Développement](developpement.md)

- [Mettre Vedr à jour et changer de version](#mettre-vedr-à-jour)
- [Ouvrir des dépôts et utiliser le Launchpad](#multi-dépôts-onglets-et-launchpad)
- [Explorer le graphe et comparer deux commits](#graphe-inspecteur-droit-et-diff-plein-écran)
- [Lire les branches et les tags](#lire-les-branches-et-les-tags) · [Lire les dates](#lire-les-dates) · [Menus du graphe](#menus-du-graphe) · [Menu des fichiers](#menu-des-fichiers)
- [Gérer les branches, les worktrees et les conflits](#branches-worktrees-et-conflits)
- [Indexer les modifications et gérer les stashs](#examiner-les-modifications-locales)
- [Réécrire l’historique](#réécrire-lhistorique-et-squash)
- [Configurer les profils, les thèmes et le clonage](#profils-préférences-oauth-et-clonage)
- [Utiliser le terminal et les outils avancés](#terminal-intégré-journal-dactivité-et-outils-avancés)

## Démarrage et chargement

Après l’[installation](../README.md#installer-vedr), ouvrez **Vedr** pour retrouver vos données de production. **Vedr Dev** et **Vedr Debug** partagent un [environnement séparé](developpement.md#environnements-isolés).

Le guide utilise les raccourcis macOS. Sous Windows et Linux, remplacez `⌘` par `Ctrl`. Par exemple, `Ctrl+O` ouvre un dépôt et `Ctrl+,` ouvre les préférences.

Le « V » de Vedr apparaît pendant l’ouverture de la session. Si Vedr restaure plusieurs onglets, le compteur indique celui en cours de traitement. Vedr ignore les dépôts devenus indisponibles et affiche *Repository Management* si aucun onglet ne peut être restauré. L’écran de démarrage n’impose aucune durée minimale.

Une fine barre en haut de la fenêtre signale l’ouverture d’un dépôt, un changement de branche ou une opération sur les fichiers de travail. Elle indique une activité en cours, sans estimer le temps restant. Pour un *Fetch*, une lecture de diff ou une actualisation du Launchpad, l’indicateur apparaît directement dans la commande ou la vue concernée.

Les messages temporaires du dépôt disparaissent après 4,5 secondes. Le délai passe à 10 secondes pour **Afficher ce commit**. Le survol ou le focus clavier suspend la fermeture. Le délai repart quand vous quittez le message. Vous pouvez aussi le fermer avec **×**. Dans les préférences, les confirmations disparaissent après 4,5 secondes et les erreurs restent visibles.

Avec **Réduire les animations** activé dans macOS, les indicateurs restent statiques et les vues changent sans transition.

## Mettre Vedr à jour

Ouvrez **Préférences → Mises à jour** pour voir la version installée et son canal. Le canal affiché dépend de la version installée. Changer la sélection filtre la liste sans lancer de téléchargement.

**Vous voyez « Les mises à jour intégrées nécessitent une installation officielle de Vedr » ?** Si vous utilisez un paquet de test **Vedr Dev**, installez le paquet Dev plus récent. Si vous avez compilé Vedr sur Mac, [relancez le script dans le même mode](developpement.md#environnements-isolés) (`dev`, `debug` ou `prod`).

### Passer de Stable à Nightly ou revenir en arrière

Dans une installation officielle, Vedr consulte les publications à l’ouverture du panneau. Vous pouvez relancer la recherche avec **Vérifier**.

1. Dans **Canal**, choisissez **Stable** ou **Nightly**. Une nightly peut être instable. Pour retrouver une stable après un essai, sélectionnez à nouveau **Stable**.
2. Dans **Version**, choisissez le numéro voulu. Pour remonter plus loin dans le catalogue, utilisez **Versions précédentes**. **Notes de version** ouvre la publication correspondante dans votre navigateur.
3. Enregistrez votre travail et terminez les commandes en cours dans les terminaux intégrés. Une stable et une nightly officielles partagent les mêmes données. Avant de revenir à une version antérieure, sauvegardez votre [dossier de configuration](developpement.md#environnements-isolés).
4. Cliquez sur **Installer et redémarrer…**. Vérifiez les deux numéros dans la fenêtre de confirmation. Vous pouvez encore annuler.

Vedr télécharge le paquet de votre système, vérifie sa signature et contrôle que la version signée correspond à votre choix. Le redémarrage ferme les terminaux intégrés. Après la relance, rouvrez **Mises à jour** pour vérifier la version installée.

### Si la mise à jour ne démarre pas

- **Le bouton est grisé.** Vérifiez si la version sélectionnée porte déjà la mention **installée**. Si la liste est vide, essayez **Versions précédentes** lorsque ce bouton est présent.
- **Une opération est en cours.** Attendez la fin de l’opération dans Vedr, puis relancez l’installation.
- **La signature ou la version est refusée.** Vedr conserve l’installation actuelle. Relancez la vérification et, si le problème persiste, signalez le numéro de version et le système concernés.

## Multi-dépôts, onglets et Launchpad

- **Barre de titre intégrée & onglets.** La barre d’onglets intègre la barre de titre sur macOS. Glissez une zone libre pour déplacer la fenêtre ou double-cliquez pour changer sa taille. Chaque dépôt ou worktree s’ouvre dans son onglet dédié (icône distincte pour les worktrees, pastille WIP, glisser-déposer, flèches `←`/`→` au clavier, `⌘1`–`⌘9`, `⌘T` nouvel onglet / *Repository Management*, `⌘W` fermer l’onglet). La barre supérieure héberge aussi le badge `DEV` en environnement de développement, la cloche de notifications, les Préférences (`⌘,`), l’aide **Raccourcis clavier (`⌘/`)** et le sélecteur de profil. La barre d’actions dépôt (`.app-bar`) n’est affichée que dans la vue dépôt ; la barre de statut s’adapte à chaque vue.
- **Sélecteur rapide & *Repository Management*.** Cliquer sur le nom du dépôt dans la barre ouvre un sélecteur filtrable listant uniquement les **dépôts principaux** (ouverts, récents, favoris, workspaces), dédupliqués avec coche `✓` sur le dépôt actif, en excluant les worktrees liés et en purgeant automatiquement les dossiers supprimés ; `⌘O` ouvre le sélecteur de dossiers du système. Le hub *Repository Management* (`+` ou `⌘T`) masque automatiquement le bandeau d’accueil dès qu’au moins un dépôt ou Workspace existe, affiche un état de chargement dédié (spinner + lignes squelettes) lors du premier accès, aligne les colonnes de branches à position fixe et regroupe *Dépôts ouverts*, *Favoris*, *Récents*, *Tous les dépôts* et les **Workspaces locaux**, avec recherche, compteurs `↑ / ↓`, résumé WIP et actions groupées (*Tout fetch*, *Tout pull (FF)*, *Fermer les onglets*, suppression de Workspace confirmée en 2 clics). Un chargement progressif en deux temps affiche d’abord les métadonnées locales `.git` sans lancer de sous-processus, puis un worker Rust borné (jusqu’à 8 workers, une seule commande `git status --porcelain=v2 --branch -z` par dépôt, cache 12 s, mise en pause hors focus) enrichit les indicateurs `↑ / ↓` et WIP.
- **Launchpad (onglet épinglé à gauche).** Tableau de triage cross-dépôts **GitLab + GitHub** avec état de chargement centré + cartes skeleton, en-tête à deux lignes (onglets sans retour à la ligne + filtres alignés à `32 px` avec bouton *Réinitialiser*) :
  - **Mes MR / PR** regroupées en 6 catégories actionnables (*Prêtes à merger* avec bouton **Merger** `merge`/`squash`/`rebase` protégé par confirmation en 2 clics, *CI en échec* avec accès **Logs CI**, *À relire*, *Sans relecteur*, *En attente de revue*, *Brouillons*).
  - **Bouton Ouvrir** sur chaque MR/PR, Issue et Logs CI pour ouvrir directement la page dans le navigateur par défaut.
  - **Projets suivis (Whitelist).** Onglet dédié **Projets suivis** et panneau Whitelist avec champ à liste déroulante dynamique filtrant **groupes** (ex. `affluences/affluences-services`, badge `GROUPE`) et **projets** (badge `PROJET`) pour voir les MR ouvertes sur les dépôts gérés même sans y être affecté. Ajout (1 requête ciblée) et suppression (locale immédiate) quasi instantanés.
  - **Notifications in-app.** Cloche dans la barre supérieure avec compteur de nouvelles MR et mises à jour (sans bruit au démarrage à froid), horodatage relatif et popover cliquable pour sauter à la MR concernée.
  - Onglets **Mes MR / PR**, **Projets suivis**, **WIPs** (tous les dépôts modifiés du Workspace actif), **Mes issues**, **Toutes** et **En pause**, avec filtres *Workspace*, *Forge*, *Labels* et recherche texte.

## Graphe, inspecteur droit et diff plein écran

`⌘R` (**Actualiser**) relit les références locales à la demande (avec réouverture automatique si la session a expiré). Au retour dans la fenêtre (`focus`) ou lors du retour sur un onglet déjà ouvert, Vedr vérifie automatiquement les changements externes sur `HEAD` et les références (`refreshIfChanged`), met à jour le graphe, le WIP et les stashs, et conserve une session toujours valide lors de l’auto-fetch en arrière-plan. [Voir la démo statique](../prototype/index.html) (`transit-api`) ; l’application réelle charge [app.html](../prototype/app.html).

1. **Rechercher (`⌘F`).** Recherche un sujet de commit, un auteur ou un SHA au-delà de la page chargée (`Entrée` suivant, `Maj + Entrée` précédent, jusqu’aux 200 premières correspondances dans le périmètre actif). Lorsque le diff plein écran est ouvert, `⌘F` cible la recherche intra-diff.
2. **Inspecteur droit & Diff central plein écran.** Cliquer sur un commit garde le graphe visible au centre et affiche à droite les métadonnées (message complet, auteur, [dates](#lire-les-dates), parents, actions *Lien Forge*, *Revert*, *Reset…*) et la **liste des fichiers modifiés**. Les boutons **Liste par chemin** et **Arborescence** changent la présentation. **Tous** affiche tous les fichiers du commit. **Un simple clic sur n’importe quel fichier** ouvre immédiatement le **Diff central plein écran** dans le mode courant (**Split** par défaut), replie le panneau gauche en rail d’icônes de 40 px et conserve la liste des fichiers à droite pour enchaîner la revue. Cliquer sur **`×`** ou appuyer sur `Échap` ramène au graphe à la même position de scroll.
3. **Outils du diff.** Sous **Diff**, choisissez **Split**, **Inline** ou **Hunk**. Le choix reste actif quand vous passez au fichier suivant. Pour régler le mode initial, ouvrez **Préférences → Éditeur & Diff → Mode Diff par défaut**. La vue **Fichier** affiche le contenu complet. Utilisez `⌥↑` et `⌥↓` pour parcourir les blocs, ou `⌘F` pour chercher dans le diff. Pour les fichiers texte, Vedr colore la syntaxe, met en évidence les changements mot à mot et propose **Sans espaces**, l’expansion du contexte (+20 lignes ou fichier complet) et le retour à la ligne (*Word wrap*). Les images se comparent côte à côte, par glissement ou par superposition. **Éditer** ouvre l’éditeur externe. **Restaurer depuis ce commit** permet de récupérer une ancienne version.
4. **Comparer A/B, Historique & Blame.** Sélectionner `A`, puis **Comparer A/B** et `B` (ou `Maj + clic` sur `B`). Un merge seul propose un sélecteur de parent. Dans le diff central, ouvrir **Historique** (`--follow`, 200 commits) ou **Blame** (1 500 lignes) ; cliquer sur une ligne révèle son commit dans le graphe, puis **Retour à la comparaison** restaure la comparaison, le fichier et la position dans le graphe.

### Lire les branches et les tags

Dans **Branches / Tags**, la coche indique la branche active, l’écran une branche locale et le nuage une branche distante. Le numéro de MR ou de PR (`!N` ou `#N`) apparaît à côté du message de commit.

**Quand plusieurs noms pointent sur un même commit**, Vedr affiche un seul nom et le nombre de noms supplémentaires. La branche active passe en premier, suivie de la branche épinglée, des autres branches locales, des branches distantes et des tags. En HEAD détachée, `HEAD` apparaît en premier sur le commit courant.

Supposons que `test` soit votre branche active et que `main`, `origin/main` et le tag `v1.2` pointent sur le même commit. Par défaut, vous voyez **✓ test +2** car Vedr regroupe `main` et `origin/main` sous un seul nom. Si vous épinglez `origin/main`, elle apparaît séparément dans la liste et le compteur passe à **+3**.

- **À la souris**, survolez le nom ou **+N** pour voir la liste sans déplacer le graphe. Un clic inspecte le commit. Un double-clic bascule sur la branche choisie ou extrait le commit du tag en **HEAD détachée**. Un clic droit ouvre le [menu de la référence visée](#menus-du-graphe).
- **Au clavier**, placez le focus sur la ligne et appuyez sur `⌥↓`. Parcourez les noms avec `↑` et `↓`. Appuyez sur `Entrée` pour lancer le checkout ou sur `Échap` pour revenir à la ligne.

Sur une ligne sans étiquette, le survol ou le focus clavier peut faire apparaître un **nom atténué**. Vedr suit les premiers parents depuis les références connues et privilégie la branche épinglée, puis la branche active. Un commit peut appartenir à plusieurs branches. Cette suggestion laisse le menu du commit inchangé.

Dans le graphe, `↑`, `↓`, `Début` et `Fin` déplacent le focus. Le séparateur vertical de l’inspecteur droit se redimensionne à la souris ou avec `←`/`→`.

### Lire les dates

La colonne **Date** affiche la **date de commit**, celle que Git utilise pour ordonner le graphe. L’historique d’un fichier affiche la même date.

Un rebase ou un amend renouvelle cette date et conserve la **date d’auteur**, celle de l’écriture initiale. Quand les deux diffèrent, l’inspecteur ajoute **Écrit le …** à côté de la date de commit. Par exemple, un commit écrit le 9 décembre et rebasé le 22 apparaît au 22 dans le graphe, avec **Écrit le 9 déc.** dans l’inspecteur.

Un commit reste toujours au-dessus de ses parents. Si l’horloge d’une machine était déréglée, une date peut donc sembler hors de l’ordre.

### Menus du graphe

Pour cibler une branche ou un tag, faites un clic droit sur son nom, y compris dans la liste dépliée. Si une étiquette réunit une branche locale et sa distante, elle cible la branche locale. Pour agir sur la distante, utilisez son nom dans **Distantes** à gauche.

Un clic droit sur le message du commit privilégie la branche active, puis une branche locale, puis une distante. Si aucune branche ne pointe sur ce commit, Vedr propose les actions du commit.

| Cible du clic droit | Actions proposées selon l’état du dépôt |
| --- | --- |
| Branche active | **Pull**, **Push**, définition du suivi amont, renommage et application d’un patch. |
| Autre branche locale | Checkout, création d’un worktree depuis la branche ou le commit, fusion, rebase, renommage et suppression locale. |
| Branche distante, par exemple `origin/main` | **Checkout → Extraire « origin/main » en local…** pour travailler sur cette branche. **Fusionner** ou **Rebaser** pour intégrer ses changements à la branche active. **Avancer** apparaît si le graphe chargé confirme que le fast-forward est possible. |
| Tag | **Checkout du tag** en HEAD détachée, **Copier le nom du tag** et actions sur le commit associé. |
| Commit qui n’est en tête d’aucune branche | Checkout en HEAD détachée, création d’une branche ou d’un worktree, cherry-pick, rebase, reset ou revert selon le commit. |

Pour **comparer deux commits**, sélectionnez le premier puis faites un clic droit sur le second et choisissez **Comparer avec le commit sélectionné**. Les autres actions visent le commit cliqué, même si la sélection est ailleurs.

- **Tags.** Créez un tag léger ou un tag annoté avec un message. Le tag est créé localement sur le commit visé.
- **Copie.** Copiez le SHA, le nom de branche ou, pour une référence distante, le lien vers la branche sur la forge. Le lien du commit utilise le dépôt distant ciblé ou `origin` quand il est disponible.
- **Patch.** **Copier le patch du commit** est disponible hors commits de fusion. Sur la branche active, **Appliquer un patch…** applique le texte collé à la copie de travail. Inspectez ensuite le WIP avant d’indexer les changements.
- **Historique.** Sur `HEAD` avec un seul parent, vous pouvez modifier le message ou retirer le commit. Sur un ancêtre relié à `HEAD` par une suite linéaire de commits chargés, le rebase interactif porte sur les commits qui suivent cet ancêtre.

### Menu des fichiers

Dans l’inspecteur, faites un clic droit sur le fichier voulu en mode **Liste par chemin** ou **Arborescence**, même si le diff affiche un autre fichier. Les commandes disponibles dépendent de la version examinée et de la présence du fichier sur disque.

| Commande | Version ou chemin utilisé |
| --- | --- |
| **Historique du fichier** ou **Blame du fichier** | Ouvre la vue correspondante à partir du commit consulté ou de **B** dans une comparaison A/B. Pour un fichier supprimé, Vedr utilise la version précédente (parent ou **A**). |
| **Ouvrir dans un outil de diff externe** | Compare des copies temporaires des deux versions Git dans VS Code. Sur macOS, Vedr peut aussi utiliser FileMerge (Xcode) si VS Code est absent. Si **Tous** est activé, désactivez-le pour retrouver cette commande dans la liste des fichiers modifiés. |
| **Copier le chemin du fichier** | Copie le chemin absolu dans la copie de travail, ou le chemin relatif au dépôt si le dépôt est nu. |
| Ouverture dans l’éditeur ou l’application par défaut, **Afficher dans le dossier** ou **Modifier dans un éditeur de texte** | Cible le fichier local, même si vous consultez un ancien commit. Choisissez l’éditeur dans **Préférences → Outils externes → Éditeur externe**. |
| **Placer dans la corbeille…** | Déplace le fichier local avec ses modifications dans la corbeille du système. |
| **Restaurer depuis ce commit…** | Remplace le fichier de travail par la version du commit consulté, ou de **B** dans une comparaison A/B. Le fichier doit exister dans cette version. |

La mise à la corbeille et la restauration demandent confirmation et laissent l’index intact.

Dans le WIP ou un stash, le menu propose la copie du chemin et les actions sur la copie de travail. Pour ouvrir, modifier, révéler ou mettre à la corbeille un fichier, il doit exister sur disque dans la copie de travail, hors de `.git` et sans lien symbolique dans le chemin.

## Branches, worktrees et conflits

Avant de confirmer une suppression distante, vérifiez le nom de la branche et l’adresse du serveur dans le dialogue. Vedr vérifie que les adresses de fetch et de push concordent et utilise `--force-with-lease` avec le SHA connu localement pour refuser une suppression si la branche a changé sur le serveur. La suppression locale reste indépendante.

### Panneau Références, Solo et Épingle

Le panneau gauche place *Locales* et *Distantes* en tête (filtrables par nom complet), suivies de *Stashs*, *Worktrees* (affichage 2 lignes + icônes SVG verrou/déverrou), *Merge / Pull Requests* (`+ Créer MR / PR` désactivé sans forge liée), *Issues*, *Sous-modules* et *Git LFS*. Les compteurs **↑ / ↓** indiquent l’avance et le retard sur la branche suivie.

- **Solo** limite le graphe et la recherche aux commits accessibles depuis une branche locale ou distante (**Quitter Solo** rétablit l’ensemble).
- **Épingler** fixe la chaîne des premiers parents d’une branche à gauche du graphe.
- **Colonnes** règle Auteur, Date et SHA (mémorisés par dépôt avec l’épingle), ainsi que les bascules de session **Avatars d’auteurs**, **Smart Branch Visibility** et **Profondeur du graphe** (les options `200` / `500` / `1 000` sont plafonnées à `300` commits par page côté backend Rust, et leurs valeurs par défaut viennent des Préférences globales).

### Checkout, opérations sur branches et Worktrees

Pour lancer le checkout, double-cliquez sur une branche. Au clavier, utilisez `⌘Entrée` dans le panneau gauche ou `Entrée` dans la [liste dépliée du graphe](#lire-les-branches-et-les-tags).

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
- **Restauration & poubelle.** **Restaurer le fichier** ramène un fichier non indexé à l’index ou un fichier indexé à `HEAD` (avec confirmation explicite et protection contre l’écrasement de fichiers non suivis ou ignorés). Dans le WIP, le bouton **Annuler les modifications suivies** (icône de corbeille) agit sur l’ensemble des fichiers suivis. Pour déplacer un seul fichier dans la corbeille du système, utilisez le [menu du fichier](#menu-des-fichiers).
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

Dans **Préférences → Apparence UI**, choisissez le mode **Système**, **Clair** ou **Sombre**. Les trois miniatures montrent le graphe dans la palette sélectionnée. **Système** suit les changements d’apparence du système.

Chaque carte présente les variantes claire et sombre d’une même palette. Choisissez **Vedr**, **Neutre**, **Chat**, **Bosquet**, **Océan**, **Braise** ou **Iris**. Le changement est immédiat et le choix est conservé au prochain lancement. Vedr sombre est utilisé à la première ouverture et en cas de préférence inconnue.

### Identités, comptes et clonage

Les profils séparent les connexions aux forges dans Vedr. Changer de profil ne réécrit pas l’identité Git du dépôt, les règles SSH ou les identifiants gérés par Git. Pour vérifier l’identité avant un commit, Vedr privilégie les règles associées à l’URL d’origine, puis au dossier du dépôt. À défaut, il utilise le profil actif.

Si **Tester** fonctionne dans **Intégrations** mais que **Pull** ou **Push** échoue, vérifiez aussi les accès Git du dépôt. Pour SSH, vérifiez la clé chargée dans l’agent et l’hôte connu. Pour HTTPS, vérifiez le gestionnaire d’identifiants Git. Gardez les jetons et mots de passe hors des URL.

- **Identités Git & SSH.** Lit `~/.gitconfig` et `includeIf "gitdir:..."`, signale les écarts avant commit et génère les règles `includeIf` à la demande. L’assistant SSH affiche un aperçu exact avant toute écriture dans `~/.ssh/config`.
- **Comptes GitLab et GitHub.** Connectez-vous par navigateur (GitLab OAuth avec PKCE et retour sur `http://127.0.0.1:41839/callback`, ou GitHub Device Flow) ou avec un jeton personnel (PAT). Vedr conserve les jetons dans le Trousseau macOS, le Gestionnaire d’identification Windows ou un coffre compatible Secret Service sous Linux. Sur Linux, vérifiez que le coffre est disponible et déverrouillé dans votre session.
- **Clonage & synchronisation.** Le modal **Cloner…** propose trois onglets (`URL`, `GitLab`, `GitHub` — les instances self-managed se sélectionnent via le compte associé), avec recherche dans les dépôts distants, **Shallow Clone** (`--depth`) et **Sparse Checkout**. **Fetch** met à jour les références de suivi ; **Pull** avance la branche par *fast-forward* dans l’interface ; **Push** publie la branche courante sans forçage avec option de suivi amont et bandeau d’avertissement ambre si la branche distante ciblée diffère de la branche locale *(les variantes backend `PullBranchMode` FF/Merge/Rebase et `PushBranchOptions` `--force-with-lease`/`--tags` dans `session.rs` → `pull_with_mode`/`push_with_options` dans `branch_ops.rs` ne sont pas encore exposées dans le dialogue réseau)*.

## Terminal intégré, Journal d’activité et outils avancés

- **Terminal intégré.** Le terminal s’ouvre sous le graphe dans le dépôt ou le worktree actif. Sous macOS et Linux, Vedr utilise `$SHELL` lorsqu’il désigne un fichier existant, sinon `/bin/zsh` sur Mac et `/bin/bash` sur Linux. Sous Windows, Vedr lance PowerShell. Vous pouvez ouvrir plusieurs onglets, redimensionner le panneau et saisir des commandes ligne par ligne. Le terminal prend en charge les couleurs ANSI, `Ctrl+C` et `Ctrl+D`. Pour les interfaces en plein écran, utilisez un terminal externe.
- **Journal d’activité (`Journal`).** Journal consultable et filtrable des opérations Git tracées (`branch_ops`, `conflicts`, `worktree_mgmt`, `launchpad`, `advanced_git`), affichant la commande exécutée, son horodatage, sa durée, son statut et sa sortie dépliable.
- **MR / PR & Issues dans le dépôt.** Sections dédiées dans le panneau gauche, badge `!N`/`#N` près du message de commit, création de MR/PR avec [détection du premier modèle disponible dans le dépôt ouvert](../src-tauri/src/launchpad.rs) et prévisualisation `merge-tree`, **View changes** pour ouvrir la comparaison A/B dans le mode courant (Split par défaut), *Start branch from issue* et copie du lien d’un commit depuis **Lien Forge** ou du lien d’une branche distante depuis les [menus du graphe](#menus-du-graphe).
- **Outils avancés.** Recherche dans le contenu des diffs (`git log -S` / `-G`), assistant `git bisect`, gestion **Git LFS** (`lfs pull`) et **Sous-modules** (`init` / `update`).
