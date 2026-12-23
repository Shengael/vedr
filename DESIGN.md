---
name: Vedr
description: Client Git de bureau centré sur la lisibilité de l’historique.
colors:
  canvas: "#0D0F12"
  panel: "#14171D"
  hover: "#1D222B"
  selected: "#263445"
  divider: "#272D38"
  text-primary: "#F1F5F9"
  text-secondary: "#8B95A5"
  head-amber: "#F59E0B"
  link-teal: "#2DD4BF"
  diff-add: "#22C55E"
  diff-delete: "#EF4444"
  lane-cyan: "#38BDF8"
  lane-violet: "#A78BFA"
  lane-emerald: "#34D399"
  lane-coral: "#FB7185"
typography:
  interface:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  reference:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 550
    lineHeight: 1.5
  code:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "24px"
---

# Vedr

## Overview

Vedr est un poste de travail Git dense et sobre, sombre par défaut conçu en mode **Operate**. Le graphe de commits sert d’ancre visuelle permanente lorsqu’on bascule entre dépôts, branches, worktrees, MR/PR et diffs plein écran. L’identité de marque et les parcours illustrés figurent dans la [charte graphique](charte_graphique_vedr.md), et le périmètre produit dans [PRODUCT.md](PRODUCT.md).

L’application charge `prototype/app.html` dans WKWebView (Tauri 2) et partage ses tokens de base avec la démonstration statique `prototype/index.html`. Les valeurs du frontmatter proviennent des feuilles de style réelles sans bundler. [Structure de l’application](prototype/app.html) · [Styles partagés](prototype/vedr.css) · [Styles de l’application](prototype/app.css)

## Colors

Les valeurs de référence décrivent la palette Vedr en mode sombre. Les [palettes](prototype/themes.css) définissent les surfaces, textes, bordures renforcées (`--border-control`), actions primaires (`--primary-bg`, `--primary-border`, `--primary-text`) et couleurs sémantiques ; `applyTheme()` synchronise aussi `<meta name="color-scheme">` (`dark` / `light`). Les [primitives](prototype/design-system.css) définissent la typographie, les espacements, les rayons, les boutons, les champs (y compris `.pm-form` et Launchpad) et les dialogues. Les écrans consomment ces propriétés CSS. Le [registre](prototype/themes.mjs) associe chaque identifiant au libellé français du sélecteur et à sa vignette dans Préférences → Apparence UI. Ajouter une famille implique de couvrir ses deux modes, de vérifier le contraste et de mettre à jour les [tests](tests/themes.test.mjs).

Le thème ne change ni les dimensions du graphe ni les données de couleur fournies par les utilisateurs. Le terminal conserve sa surface sombre avec les couleurs ANSI. La démo autonome utilise Vedr par défaut.

Le fond froid *Obsidian Sky* (`#0D0F12`) et les surfaces *Basalt* (`#14171D`) séparent les panneaux par tonalité et bordures fines (`#272D38`). L’ambre *Falcon Amber* (`#F59E0B`) marque l’identité, `HEAD`, la coche de branche active, la pastille de notifications non lues et le badge d’environnement `DEV`. Le turquoise *Nordic Teal* (`#2DD4BF`) signale les états actifs (Solo, Épingle, filtres, groupes whitelistés, onglets de vue / navigation actifs et accent de worktree). Quatre couleurs dédiées aux voies du graphe (`#38BDF8`, `#A78BFA`, `#34D399`, `#FB7185`) et le gris bleuté (`#8B95A5`) clarifient la parenté.

Dans les diffs et la liste de fichiers, les teintes d’ajout (`#22C55E`) et de suppression (`#EF4444`) à 12 % d’opacité sont toujours doublées de repères non chromatiques : signes `+` / `−`, numéros de ligne, marqueurs de statut (`+`, `M`, `−`, `R`) et hachures diagonales d’alignement en mode Split.

## Typography

Inter porte les messages de commit, les libellés d’interface (`13 px`, graisse `400`, interligne `1.5`), l’arborescence des branches (`12 px`) et les badges de références (`11 px`, graisse `550`). JetBrains Mono porte les SHA, les chemins techniques et les diffs (`13 px`, interligne `24 px` en unifié et `22 px` en Split), avec des polices Nerd Font en fallback sur le terminal intégré (`.terminal-screen`) pour préserver les glyphes Powerline/Starship. Les SHA des bornes A/B et de l’historique désactivent les ligatures ; les compteurs et dates utilisent des chiffres tabulaires.

## Layout

La fenêtre macOS démarre centrée à `1280 × 820` (minimum `740 × 530`, redimensionnable et maximisable) avec une barre de titre macOS intégrée (`titleBarStyle: "Overlay"`, `hiddenTitle: true`). [Configuration fenêtre](src-tauri/tauri.conf.json) · [Permissions fenêtre](src-tauri/capabilities/default.json)

L’enveloppe verticale utilise quatre bandes en vue dépôt (`38 px` sur macOS natif avec réserve de `78 px` à gauche pour les boutons feu tricolore, `auto` avec `min-height: 52 px` pour `.app-bar`, `minmax(0, 1fr)`, `31 px`) et bascule automatiquement sur trois bandes (`38 px`, `minmax(0, 1fr)`, `31 px`) sur les vues sans `.app-bar` (`hub`, `launchpad`, `settings`) avec `overflow: hidden` sur `.workspace`, afin que `.status-bar` reste fixe au bas de la fenêtre sans jamais chevaucher une liste défilante :

1. **Barre d’onglets intégrée (`#tab-bar`, `data-tauri-drag-region="deep"`).** Onglet épinglé *Launchpad* (avec compteur *Prêtes à merger*), onglets de dépôts et worktrees réordonnables (`role="tab"`, flèches `←`/`→`, pastille WIP), bouton `+` vers *Repository Management*, zone de glissement / double-clic zoom natif, badge `DEV` (hors prod), cloche de notifications MR/PR, bouton Préférences (`⌘,`), aide Raccourcis clavier (`⌘/`) et sélecteur de profil (`Affluences` / `Shengael`).
2. **Barre d’actions du dépôt (`.app-bar`).** Affichée uniquement lorsque `body[data-active-view="repo"]` est actif (masquée sur Hub, Launchpad et Préférences pour éviter toute fuite de contexte) : logotype `vedr`, sélecteur rapide de dépôt filtrable, indicateur de branche/worktree, recherche (`⌘F`) et actions rapides (`Undo`, `Redo`, `Branch`, `Fetch`, `Pull`, `Push`, `Terminal`, `Journal`, icône Cloner, `Actualiser`). Sous `1340 px`, les espacements des boutons se resserrent ; sous `1200 px`, `#repository-actions` passe sur une seconde ligne pleine largeur en `flex-wrap: wrap` afin que toutes les actions restent accessibles jusqu’à la largeur minimale (`740 px`).
3. **Espace de travail 3 colonnes (`.repository-view`).**
   - **Panneau gauche (`#branch-panel`).** Sections comptées avec *Locales* et *Distantes* en tête (filtrables par nom), puis *Stashs*, *Worktrees* (2 lignes + icônes SVG verrou), *Merge / Pull Requests*, *Issues*, *Sous-modules*, *Git LFS*. Escamotable manuellement et replié automatiquement en **rail d’icônes de 40 px (`#branch-rail`, boutons labellisés `aria-label`)** dès que le diff plein centre s’ouvre.
   - **Zone centrale (`.history-workspace`).** Affiche le graphe de commits (avec bandeaux de conflit / bisect et éditeur de réécriture/squash en tête, et **dock terminal PTY redimensionnable** escamotable en bas) OU la **vue Diff centrale plein écran (`#central-diff-view`)** au clic sur un fichier.
   - **Inspecteur droit (`#inspector.inspector-right`).** Largeur redimensionnable par poignée verticale (`--inspector-width`, 260 px à 68 vw). Son en-tête (`.inspector-head`) s’organise sur deux niveaux : `.inspector-head-top` (titre, compteur de fichiers et bouton fermer toujours visible à droite) puis `.inspector-actions` en `flex-wrap: wrap` pour éviter toute troncature même à `260 px`. En dessous s’affichent les métadonnées (corps, auteur, date, liens parents) et la **liste de fichiers pleine hauteur** (bascule *Path* / *Tree* / *Tous*, statuts colorés cohérents dans les deux modes) sans zone de code étriquée.
4. **Barre de statut (`.status-bar`).** Adaptée à la vue active (`repo` : compteur de commits `#commit-count`, branche épinglée `#pinned` et indice `#run-hint` ; `hub` : nombre de dépôts et workspaces ; `launchpad` et `settings` : contexte et raccourcis).

La grille aligne Branches / Tags, Graphe, Commit, Auteur, Date et SHA, dans cet ordre. Chaque ligne de commit mesure [28 px](prototype/git-graph.mjs). La [feuille de style du graphe](prototype/app.css) réserve 10 px de marge et 8 px entre les colonnes. La largeur de Branches / Tags varie de 132 à 164 px, ou de 105 à 132 px quand le panneau d’historique mesure au plus 710 px.

En **Disposition automatique**, la date se replie à `950 px` et l’auteur à `710 px` de largeur du panneau d’historique (et la feuille commune masque le texte d’auteur à `760 px` de fenêtre). Le SHA reste visible en automatique.

## Elevation & Depth

La hiérarchie repose sur des surfaces planes et contrastées (`#0D0F12` → `#14171D` → `#1D222B`) délimitées par des séparateurs de `1 px` (`#272D38`). La ligne sélectionnée ajoute une barre intérieure gauche de `3 px`. Les popovers flottants (sélecteur de dépôt, notifications, combobox whitelist) utilisent une ombre portée profonde (`0 14px 36px` / `32px rgba(0, 0, 0, 0.55)`), les menus déroulants (profils, filtres) s’appuient sur une bordure contrastée (`#495464`), et les dialogues modaux (`<dialog>`) reposent sur un fond assombri (`::backdrop` à 65 % de `--canvas`).

## Shapes

Les boutons standards et champs utilisent un rayon de `5 px`, les badges du graphe `4 px`, les popovers et dialogues `7–8 px`, les pilules de whitelist et badges de notification `999 px`. Les nœuds du graphe sont circulaires (plein pour un commit, creux pour un merge, pointillés pour WIP relié à `HEAD`).

## Components

- **Mouvement et attente.** Le tracé du V accompagne la restauration des onglets sans durée minimale. *Repository Management* affiche un loader avec spinner et lignes squelettes avant le premier chargement progressif. Les transitions des commandes, menus et vues durent de 110 à 170 ms. Le graphe conserve ses lignes fixes au défilement. Les indicateurs suivent les opérations en cours et restent statiques quand macOS réduit les animations.

Pour une action avec libellé, utiliser `.button`. Ajouter `.button-primary` pour l’action principale ou `.danger` pour une action destructive. Un bouton réduit à une icône utilise `.icon-button` avec un nom accessible. Les champs et dialogues s’appuient sur `.ui-field` et `.vedr-dialog`.

Le [sélecteur](prototype/settings.mjs) distingue le mode d’affichage de la palette. Les miniatures du graphe et les deux échantillons de chaque carte utilisent les mêmes variables CSS que l’application. En mode Système, la préférence reste enregistrée et `data-theme` suit la variante claire ou sombre de macOS. Une valeur inconnue revient à Vedr sombre. Vérifier la conservation du focus clavier, la sélection (`aria-pressed`) et les signes d’ajout et de suppression dans chaque mode.

- **Messages temporaires.** Dans le dépôt, `#notice` s’efface après 4,5 s ou 10 s avec **Afficher ce commit**. Le survol et le focus suspendent le délai. Dans **Apparence UI**, la confirmation d’enregistrement flotte en bas à droite pour garder les vignettes en place. Les erreurs des préférences restent visibles jusqu’au prochain message ou changement de section.

- **Barre d’onglets & sélecteur rapide de dépôt.** Onglets dépôts/worktrees avec fermeture individuelle et raccourcis `⌘1`–`⌘9`, `⌘T`, `⌘W` ; clic sur le nom du dépôt dans la barre ouvre un popover de recherche instantanée listant uniquement les **dépôts principaux** (ouverts, récents, favoris, workspaces), sans worktrees liés ni chemins supprimés (le sélecteur Finder reste sur `⌘O`).
- **Graphe et références.** L’arborescence des branches s’indente par profondeur (`--depth`) afin de distinguer clairement dossiers et branches locales. Clic sur une branche inspecte son commit ; double-clic ou `⌘Entrée` fait le checkout ; glisser-déposer d’une branche sur une autre ouvre le menu Merge / Rebase / Fast-forward. Solo, Épingle et suppression (corbeille sur chaque branche locale non active) se révèlent au survol/focus et restent visibles actifs.
- **Colonne Branches / Tags.** Un trait relie le groupe d’étiquettes à son nœud. Quand les branches locale et distante ont le même nom et pointent sur le même commit, les icônes écran et nuage peuvent partager une étiquette. Une seule étiquette reste visible, avec priorité à la branche active puis à la branche épinglée. Le survol du nom ou de `+N`, ou `⌥↓` au clavier, déplie les références sans déplacer les lignes du graphe. La liste s’ouvre vers le haut si l’espace manque en dessous et qu’il y a plus de place au-dessus. Les noms longs reviennent à la ligne. Le numéro de MR ou PR se place à côté du message de commit. Le nom atténué au survol ou au focus clavier suit les premiers parents. Un clic droit sur un nom ouvre le [menu macOS de cette référence](docs/guide.md#menus-du-graphe). Un commit sans branche conserve ses propres actions, même quand une suggestion est visible. Avatars d’auteurs et *Smart Branch Visibility* sont activables dans le menu Colonnes.
- **Inspecteur droit & Diff central plein écran.** Clic sur un commit affiche ses métadonnées et sa liste de fichiers à droite en gardant le graphe visible. Un clic droit ouvre le [menu du fichier visé](docs/guide.md#menu-des-fichiers). Un simple clic sur un fichier ouvre `#central-diff-view` au centre (Split par défaut, bascule Inline / Hunk / File View, onglets Diff / History / Blame, navigation par hunk `⌥↑`/`⌥↓`, recherche intra-diff `⌘F`, *Sans espaces*, expansion de contexte, *Word wrap*, diff d’images, Éditer, Restaurer, Indexer/Désindexer par fichier/bloc/ligne). Cliquer `×` ou appuyer sur `Échap` revient au graphe à la même position de défilement.
- **Comparaison A/B et retour.** Bornes A/B visibles dans l’en-tête avec **Inverser A/B** et **Squash…**. Suivre un commit depuis *History* ou *Blame* referme le diff central pour révéler le commit dans le graphe et expose **Retour à la comparaison**, qui restaure la vue, le fichier, la sélection et le défilement.
- **Éditeur de réécriture & Squash direct.** Panneau intégré au-dessus du graphe pour Cherry-pick, Rebase interactif (`pick`/`reword`/`squash`/`fixup`/`drop`) et **Squash de commits** (pré-remplissage `reword` + `fixup`, bouton **Tout squash en 1 commit**), suivi d’une confirmation explicite.
- **Launchpad & Notifications in-app.** Tableau de triage cross-dépôts en français (*Prêtes à merger* avec confirmation en 2 clics avant Merge, *CI en échec*, *À relire*, *Sans relecteur*, *En attente de revue*, *Brouillons*), en-tête à 2 lignes (`32 px` uniforme sur onglets sans wrap et filtres), état de chargement centré + cartes skeleton, section **Projets suivis (Whitelist)** avec combobox dynamique filtrant groupes (`GROUPE`) et projets (`PROJET`), bouton **Ouvrir** dans le navigateur sur chaque MR/Issue/Logs CI, et popover de notifications horodaté via la cloche.
- **Préférences (`⌘,`).** Vue dédiée à navigation latérale groupée et filtrable (indicateur actif arrondi `::before`, catégories globales + paramètres du dépôt ouvert), onglets horizontaux dans *Intégrations* (GitLab OAuth PKCE, GitHub Device Flow, PAT/Trousseau), trois aperçus du graphe (Système, Clair, Sombre) et sept palettes à double aperçu dans *Apparence UI*, et réglages éditeur/diff/terminal/densité/auto-fetch actifs en direct.
- **Conflits, Terminal & Journal d’activité.** Bandeau d’état conflictuel au-dessus du graphe ouvrant le dialogue modal du résolveur bloc par bloc au clavier (`1`/`2`/`3`/`4`, `Entrée`) avec aperçu du bloc résolu, dock terminal PTY multi-onglets redimensionnable ancré sous le graphe, modale *Journal d’activité* (chevrons dépliables + horodatage) et modale dédiée en cas d’échec de hook de commit.
- **Clavier, cibles & statuts.** Navigation complète au clavier (`↑`/`↓`/`Début`/`Fin`, `←`/`→` sur les onglets, `Entrée`/`Maj+Entrée`, `Échap`, `⌘F`, `⌘,`, `⌘/`, `⌥↑`/`⌥↓`), cibles interactives `>= 24 × 24 px`, plancher typographique `11 px`, régions ARIA `status`/`alert` et `:focus-within` visible sur les champs composites, focus initial sur **Annuler** pour les confirmations destructives.

## Do's and Don'ts

- **Do** vérifier les états du graphe et des diffs au clavier et en niveaux de gris : préserver les signes `+`/`−`, formes de nœuds et libellés qui portent le sens au-delà de la couleur.
- **Do** conserver la liste des fichiers pleine hauteur dans l’inspecteur droit et ouvrir systématiquement le code dans le diff central plein écran (jamais dans un panneau étriqué).
- **Do** préserver `data-tauri-drag-region="false"` sur tout popover ou contrôle flottant inclus dans `#tab-bar` afin de ne pas déclencher le glissement fenêtre par erreur.
- **Don't** ajouter de bundler frontend ni de script inline qui casserait la CSP stricte de `src-tauri/tauri.conf.json`.
- **Don't** modifier `.impeccable/` manuellement en dehors du workflow `impeccable`.
