# Charte Graphique & Identité Visuelle — Vedr

> Client Git de bureau pour retrouver l’origine d’un changement. L’identité s’inspire de *Vedrfolnir*, le faucon perché au sommet d’Yggdrasil.

---

## 1. Direction Artistique & Positionnement

Vedr adopte une interface dense et sobre, sombre par défaut, conçue en mode **Operate**. Le graphe occupe le centre de l’écran, encadré par le panneau des références à gauche et l’inspecteur de commit / fichiers à droite. Un clic sur un fichier ouvre le diff en grand format au centre tout en repliant la barre gauche en rail d’icônes. La barre supérieure d’onglets s’intègre à la barre de titre macOS (`Overlay`) et donne accès au Launchpad, au sélecteur de profil, aux notifications et aux Préférences.

Le périmètre produit figure dans [PRODUCT.md](PRODUCT.md), le suivi d’architecture dans [ROADMAP.md](ROADMAP.md) et les spécifications techniques de composants dans [DESIGN.md](DESIGN.md). Les déclinaisons de marque ci-dessous définissent l’identité visuelle et les schémas illustrent les trois états clés du parcours d’enquête.

---

## 2. Concept de Logo & Icône d'application

### Le symbole (Monogramme hybride)
Le logo associe trois éléments dans une forme géométrique.
1. **La lettre « V »** (initiale de *Vedr*).
2. **Un faucon en piqué ou de profil** (ailes déployées formant les deux branches du V).
3. **Un embranchement Git** (un nœud central d'où partent deux branches divergentes).

### Écran de démarrage

Sur le fond de la fenêtre, le double tracé du V reprend la couleur d’accent du thème. Le symbole de 76 px surmonte le nom **Vedr** et une ligne de statut. Les chiffres du compteur ont une largeur fixe pour stabiliser la lecture pendant la restauration des onglets.

Le V se dessine en 480 ms et le nœud à sa base pulse pendant l’attente. Dès que la session est prête, un fondu de 170 ms révèle l’interface, même si le tracé est encore en cours. Avec le mouvement réduit, le logo apparaît complet et le changement de vue est immédiat. Les [règles de mouvement](DESIGN.md#components) s’appliquent aussi aux menus et aux dialogues.

### Déclinaisons techniques

Le bundle macOS utilise l’[icône ICNS du projet](src-tauri/icons/icon.icns). Les variantes de petite taille et les valeurs de construction ci-dessous servent de référence visuelle.

* **Direction de marque pour l’icône d’application**
  * Un carré aux coins arrondis (*squircle*) avec un fond dégradé très subtil d'ardoise profonde (`#111318` vers `#1B202B`) et une fine bordure interne lumineuse (`1 px` à `10 %` d'opacité).
  * Au centre, le **V-Faucon** tracé en traits nets (épaisseur constante, bouts légèrement arrondis) dans un dégradé **Ambre solaire (`#F59E0B`) → Or pâle (`#FBBF24`)**, évoquant l'œil perçant du faucon.
  * À la base du « V », un petit point circulaire plein représentant le *commit* racine.
* **Logotype.** Le symbole accompagné du mot **vedr** en minuscules ou **Vedr** avec capitale, en graisse *650* et crénage (*tracking*) resserré (`-0.035em`). En mode `dev`/`debug`, un badge ambre `DEV` reste affiché dans la barre d’onglets sur toutes les vues.
* **Variante favicon ou barre de menu.** Version monochrome pure (blanc `#F8FAFC` sur fond sombre, ou noir `#0F172A` sur fond clair) réduite à 3 segments géométriques pour rester lisible en `16×16 px`.

---

## 3. Palette de Couleurs

Les couleurs ci-dessous décrivent la palette Vedr en mode sombre. Pour les variantes claires et sombres, se référer aux [palettes CSS](prototype/themes.css). Les boutons, champs et dialogues suivent les [conventions des composants](DESIGN.md#components). Les couleurs ANSI du terminal restent indépendantes du thème.

Dans [Apparence UI](docs/guide.md#choisir-un-thème), les miniatures reprennent la disposition du graphe. Le mode **Système** juxtapose les variantes claire et sombre. La coche identifie la palette choisie indépendamment des couleurs.

### Surfaces & Interface (Neutres froids)

| Rôle | Nom | Code Hex | Usage |
| :--- | :--- | :--- | :--- |
| **Fond principal** | *Obsidian Sky* | `#0D0F12` | Arrière-plan du graphe de commits et de l'éditeur de diff |
| **Panneaux latéraux** | *Basalt* | `#14171D` | Barre des références, inspecteur droit, barre d'outils |
| **Survol / Surface surélevée** | *Slate Mist* | `#1D222B` | Survol de ligne, menus contextuels, popovers |
| **Sélection** | | `#263445` | Fond de ligne associé à un repère latéral |
| **Bordures subtiles** | *Iron Line* | `#272D38` | Séparateurs de panneaux (`1 px`) |
| **Texte principal** | *Cloud White* | `#F1F5F9` | Titres, noms de fichiers, messages de commit |
| **Texte secondaire** | *Muted Ash* | `#8B95A5` | Hashes de commits, dates, chemins relatifs |

### Couleurs de Marque & Accents

| Rôle | Nom | Code Hex | Usage |
| :--- | :--- | :--- | :--- |
| **Ambre de marque** | *Falcon Amber* | `#F59E0B` | Logo, `HEAD`, coche de branche active, badge `DEV` et notifications non lues |
| **Liens & actifs** | *Nordic Teal* | `#2DD4BF` | Liens, Solo/Épingle actifs, groupes whitelistés, onglets de vue / navigation actifs |
| **Focus clavier** | | `#F1F5F9` | Contour visible, y compris sur une ligne déjà sélectionnée |

### Couleurs Sémantiques Git (Graphe & Diffs)

* **Ligne ajoutée (`+`).** `#22C55E` *(fond de ligne `#22C55E` à `12 %` d'opacité)*
* **Ligne retirée (`−`).** `#EF4444` *(fond de ligne `#EF4444` à `12 %` d'opacité)*
* **Palette des voies du graphe** (les couleurs peuvent se répéter lorsque des voies éloignées les partagent).
  * Cyan `#38BDF8`
  * Violet `#A78BFA`
  * Émeraude `#34D399`
  * Corail `#FB7185`
  * Gris bleuté `#8B95A5`

Le fond de diff reste légèrement teinté. Les signes `+` et `−`, les numéros de ligne, les hachures d’alignement en mode Split et les statuts de fichiers (`+`, `M`, `−`, `R`) portent le sens même en niveaux de gris.

---

## 4. Typographie (100 % Open Source)

L’interface utilise Inter et le code utilise une police à chasse fixe, JetBrains Mono.

### Inter pour l’interface et les titres
* **Licence.** SIL Open Font License (OFL). [Licence Inter](prototype/fonts/Inter-OFL.txt)
* **Usage.** Chiffres tabulaires pour les dates et les compteurs.
* **Repères de taille.**
  * **Corps d’interface et messages de commit.** `13 px` — *Regular (400)* — `line-height: 1.5`
  * **Badges du graphe** en `11 px`, graisse 550. Les branches du panneau latéral utilisent `12 px`.

### JetBrains Mono pour les diffs et les SHA
* **Licence.** SIL Open Font License (OFL). [Licence JetBrains Mono](prototype/fonts/JetBrainsMono-OFL.txt)
* **Usage.** La chasse fixe aligne les lignes de code. Les SHA de l’historique de fichier et des bornes A/B désactivent les ligatures.
* **Diff.** `13 px` avec un interligne de `24 px` en vue unifiée et `22 px` en Split. Garder le SHA et le chemin complet accessibles lorsqu’une vue les abrège.

---

## 5. Règles de lisibilité du graphe

- **Repères stables.** L’épingle choisit la voie de premier parent placée à gauche du graphe lorsqu’elle est visible. La colonne **Branches / Tags** précède les voies. Un trait relie chaque groupe d’étiquettes à son nœud. L’écran et le nuage distinguent les branches locales et distantes, y compris lorsqu’elles partagent un nom et un commit. Le numéro de MR/PR (`!N` ou `#N`) précède le message de commit.
- **Plusieurs références sur un commit.** Une seule étiquette reste visible, en priorité celle de la branche active. Le compteur `+N` reste lisible même si le nom est tronqué. La liste se déplie au-dessus ou au-dessous de la ligne sans décaler les nœuds.
- **Suggestion au survol et au clavier.** Un nom atténué indique une branche possible sur une ligne sans étiquette. Un commit peut appartenir à plusieurs branches. La suggestion reste distincte des références réelles et conserve le menu du commit.
- **Formes qui indiquent la topologie.** Le commit ordinaire utilise un nœud plein et le merge un nœud creux. Les connexions principales font 2 px et les connexions secondaires de merge 1,65 px. Les libellés distinguent `HEAD`, la référence épinglée et `WIP`.
- **États cumulables.** Le survol nuance le fond. La sélection ajoute un fond distinct et une barre latérale persistante. Le focus clavier ajoute un contour indépendant. Un résultat de recherche souligne le texte correspondant. Les repères `A/B` identifient les bornes sur les lignes affichées.
- **Hiérarchie adaptative.** Les seuils responsive de masquage automatique des colonnes (Auteur, Date) et le passage en retour à la ligne de la barre d’actions supérieure (sans masquage des contrôles) sont détaillés dans [DESIGN.md](DESIGN.md#layout). Le SHA reste toujours visible en automatique.
- **Navigation continue.** Après avoir suivi un commit depuis *History* ou *Blame*, **Retour à la comparaison** restaure la vue, le fichier, la sélection, l’ancre clavier et le défilement du graphe.

---

## 6. Trois états annotés de l’écran

Les trois schémas ci-dessous illustrent le parcours de référence dans la disposition 3 colonnes livrée (barre d’onglets intégrée + panneau gauche + zone centrale Graphe/Diff + inspecteur droit).

### État 1 — Repérer le changement et parcourir les fichiers

```text
● ● ●  [🚀 Launchpad 1]  [📁 api ×]  [+]                 [🔔] [⚙] [● Affluences ▾]
vedr   📁 api ▾  ⎇ correctif   Rechercher « session » [1]   Fetch  Pull  Push  Term
───────────────┬─────────────────────────────────────────┬─────────────────────────
LOCALES        │ Branches / Tags   Graphe  Commit        │ a73fc04 · Ajuste... [3]
 ✓ correctif   │ main [2] ──────────●      Publie...     │ Shengaël · Parent b107d
   main        │                    ◎─╮    Fusionne...   │ ───────────────────────
DISTANTES      │ ✓ correctif +2 ────│─●    !561 Ajuste   │ Fichiers (2) Path|Tree
WORKTREES      │                    │ ●    Ajoute...     │  📄 src/session.ts    M
PR / MR (!561) │ v1.8 ──────────────●─╯    Version 1.8   │  📄 test/session.ts   +
```

1. La barre supérieure d’onglets (intégrée aux feux tricolores macOS) combine Launchpad, onglets multi-dépôts, notifications, Préférences et profil actif.
2. Le graphe reste pleinement visible au centre (voie épinglée à gauche, nœud creux de fusion, `HEAD` en ambre).
   Sur la ligne `correctif`, `+2` signale deux autres noms. Le survol du nom ou du compteur révèle les trois références. `!561` identifie la merge request.
3. L’inspecteur droit affiche les métadonnées et la liste des fichiers. Un clic sur un fichier ouvre le diff et un clic droit ouvre son [menu](docs/guide.md#menu-des-fichiers).

### État 2 — Lire le diff en grand format (simple clic sur un fichier)

```text
● ● ●  [🚀 Launchpad 1]  [📁 api ×]  [+]             [🔔] [⚙] [⌨] [● Affluences ▾]
────┬────────────────────────────────────────────────────┬─────────────────────────
 ☰  │ [×] src/session.ts · a73fc04  [Diff|Fichier][Split]│ A ec94192 → B a73fc04
[1] │ [Changements|Historique|Blame] [↑][↓] [🔍] [Espaces]│ Inverser A/B | Squash…
    │ 12 │ − const ttl = 300;   │ 12 │ + const ttl = 30; │ ───────────────────────
    │ 13 │ − retry = false;     │ 13 │ + retry = true;   │ Fichiers (2) Path|Tree
    │    │ ////// (hachuré) /// │ 14 │ + logTimeout();   │ ▶📄 src/session.ts   M
    │                           [2]                      │  📄 test/session.ts   +
```

1. Un simple clic sur un fichier replie automatiquement le panneau gauche en rail d’icônes (`40 px`) pour maximiser la largeur du code.
2. Par défaut, le diff central plein écran s’affiche en **Split** (avec coloration syntaxique, diff intra-ligne et zones hachurées) tout en gardant la liste des fichiers à droite pour passer d’un fichier à l’autre en un clic. `×` ou `Échap` ramène au graphe.

### État 3 — Remonter d’un fichier au commit puis revenir à A/B

```text
───────────────┬─────────────────────────────────────────┬─────────────────────────
LOCAL          │ Historique               Comparer A/B   │ A ec94192 → B a73fc04
 ✓ correctif   │ │   ● [B] a73fc04 Ajuste la durée       │ [← Retour à la comp.] [1]
   main        │ │ ▌ ●     b107d35 Ajoute un test  ← [2] │ ───────────────────────
               │ ●     [A] ec94192 Publie v1.8           │ Fichiers (2) Path|Tree
               │                                         │  📄 src/session.ts    M
```

1. Activer une ligne de **History** ou **Blame** dans le diff central referme temporairement le diff pour révéler le commit source dans le graphe (point 2) et fait apparaître **Retour à la comparaison** dans l’inspecteur droit.
2. **Retour à la comparaison** rétablit la comparaison A/B, rouvre le diff sur le fichier précédent et restaure la position de défilement du graphe.

### WIP, stashs et écritures dans la même fenêtre

- Le **WIP** précède `HEAD` en pointillés et regroupe **Indexés**, **Non indexés** et **Non suivis** à droite ; un clic sur un fichier ouvre le diff plein centre avec restauration confirmée. Dans les diffs texte compatibles, les commandes d’indexation par bloc et par ligne restent disponibles en Split. Les zones hachurées ne portent aucune commande.
- Les **réécritures** (Cherry-pick, Rebase interactif, **Squash de commits** direct) et le **bandeau d’état conflictuel** s’affichent dans la zone centrale au-dessus du graphe (le **résolveur de conflits** s’ouvre dans un dialogue modal dédié), tandis que le **terminal PTY** s’ancre en bas de cette zone.

---

## 7. Validation

- **Scénario de référence.** Partir d’un tag sain, le comparer à un commit en régression, ouvrir un fichier en diff Split plein écran, remonter par *History* ou *Blame* vers le commit coupable, puis revenir à la comparaison initiale.
- **Couverture automatisée.** Les [tests des thèmes](tests/themes.test.mjs) vérifient la correspondance entre le registre et les palettes. Les [tests des préférences](tests/preferences.test.mjs) couvrent les changements rapides et les erreurs de sauvegarde. Voir les [suites de validation](docs/developpement.md#suites-de-tests).
- **Contrôles visuels et d’accessibilité.** Vérifier la fenêtre au minimum (`740 × 530`), les contrastes des surfaces rendues (y compris en niveaux de gris), la navigation clavier et la restitution VoiceOver dans WKWebView.

---

## 8. Signature éditoriale

**Vedr — Retrouvez ce qui a changé, commit par commit.**
