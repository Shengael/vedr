# Vedr

[![Vérifications macOS](https://github.com/Shengael/vedr/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Shengael/vedr/actions/workflows/quality.yml)

Vedr est un client Git pour macOS. Comparez deux commits, retrouvez celui qui a modifié une ligne, puis revenez à votre comparaison. Le Launchpad rassemble les demandes de fusion de vos dépôts GitHub et GitLab.

![Dans Vedr, le graphe du dépôt de démonstration transit-api relie les branches aux commits. L’inspecteur affiche les quatre fichiers du commit sélectionné.](docs/vedr.png)

## Lancer Vedr depuis les sources

Sur un Mac Apple Silicon, installez les outils en ligne de commande de Xcode et Rust avec Cargo.

```sh
git clone https://github.com/Shengael/vedr.git
cd vedr
./scripts/build-macos.sh dev
open "dist/Vedr Dev.app"
```

Cette commande lance **Vedr Dev**, avec des préférences et des comptes distincts de la [version de production](docs/developpement.md#version-de-production).

Pour comparer deux commits, ouvrez un dépôt avec `⌘O`, cliquez sur le premier commit, puis faites `Maj + clic` sur le second.

## Documentation

- [Guide d’utilisation](docs/guide.md) · [Branches et tags](docs/guide.md#lire-les-branches-et-les-tags) · [Menu des fichiers](docs/guide.md#menu-des-fichiers)
- [Développement et tests](docs/developpement.md) · [Plan de route](ROADMAP.md)
