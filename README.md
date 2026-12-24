# Vedr

[![Vérifications macOS](https://github.com/Shengael/vedr/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Shengael/vedr/actions/workflows/quality.yml)

Vedr est un client Git de bureau. Comparez deux commits, retrouvez celui qui a modifié une ligne, puis revenez à votre comparaison. Le Launchpad rassemble les demandes de fusion de vos dépôts GitHub et GitLab.

![Dans Vedr, le graphe du dépôt de démonstration transit-api relie les branches aux commits. L’inspecteur affiche les quatre fichiers du commit sélectionné.](docs/vedr.png)

## Installer Vedr

**Vedr est en phase de validation.** La première version publique sera proposée une fois la parité de Windows et Linux avec macOS validée. Pour essayer l’application aujourd’hui, [compilez Vedr Dev sur Mac](#lancer-vedr-depuis-les-sources) ou [préparez un installateur de test](docs/developpement.md#distribution-et-mises-à-jour). Vedr Dev utilise ses propres comptes et préférences. Ses mises à jour intégrées sont désactivées.

Si vous avez déjà compilé les paquets de test, vous les trouverez dans `dist/validation/`. Les versions officielles seront disponibles sur [GitHub Releases](https://github.com/Shengael/vedr/releases). Installez Git avant de lancer Vedr.

| Système | Fichier à choisir | Installation |
| --- | --- | --- |
| Mac Apple Silicon | `Vedr-darwin-aarch64.dmg` | Ouvrez le DMG, glissez l’application dans Applications et lancez-la depuis ce dossier. |
| Mac Intel | `Vedr-darwin-x86_64.dmg` | Suivez les mêmes étapes que sur Apple Silicon. |
| Windows x64 | `Vedr-windows-x86_64.exe` | Vérifiez que Git for Windows est dans le PATH, puis lancez l’installateur. |
| Linux x64 | `Vedr-linux-x86_64.AppImage` | Enregistrez le fichier dans un dossier accessible en écriture. Rendez-le exécutable avec `chmod +x Vedr-linux-x86_64.AppImage`, puis lancez `./Vedr-linux-x86_64.AppImage`. |

Sur Linux, prévoyez FUSE pour l’AppImage, curl pour les accès aux forges, gio pour la corbeille, xdg-utils pour les liens et un coffre compatible Secret Service pour les jetons.

### Choisir une version

Dans une installation officielle, ouvrez **Préférences → Mises à jour**. Choisissez **Stable** pour les versions stables ou **Nightly** pour essayer les nouveautés en cours de développement. Vous pouvez aussi revenir à une version précise. Vedr attend votre confirmation avant de remplacer l’application et de redémarrer.

[Consulter les notes, changer de canal ou revenir à une ancienne version](docs/guide.md#mettre-vedr-à-jour)

## Lancer Vedr depuis les sources

Sur macOS, installez les outils en ligne de commande de Xcode et Rust avec Cargo.

```sh
git clone https://github.com/Shengael/vedr.git
cd vedr
./scripts/build-macos.sh dev
open "dist/Vedr Dev.app"
```

Le script crée `dist/Vedr Dev.app` et vérifie sa signature locale. La dernière commande ouvre l’application.

Pour comparer deux commits, ouvrez un dépôt avec `⌘O`, cliquez sur le premier commit, puis faites `Maj + clic` sur le second.

## Documentation

- [Guide d’utilisation](docs/guide.md) · [Branches et tags](docs/guide.md#lire-les-branches-et-les-tags) · [Dates des commits](docs/guide.md#lire-les-dates) · [Menu des fichiers](docs/guide.md#menu-des-fichiers)
- [Développement et tests](docs/developpement.md) · [Plan de route](ROADMAP.md)
