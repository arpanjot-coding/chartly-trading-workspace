# Chartly : graphiques de trading, backtesting manuel et journal de trading

[English](../../README.md) · [Español](README.es.md) · **Français** · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [हिन्दी](README.hi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

Chartly est un espace de travail open source pour analyser les marchés, tester manuellement une stratégie sur des bougies historiques et revoir ses opérations dans un journal. Ouvrez [le site Chartly](https://chartly-site.vercel.app/) et choisissez **Open workspace** : l’édition navigateur ne nécessite ni installation ni inscription. Le site de présentation et le produit font partie du même projet.

Vos journaux, bougies importées, dispositions de graphiques et sessions simulées restent sur votre appareil, dans IndexedDB. Les moteurs Python existants pour les données et le paper trading s’exécutent dans le navigateur, avec Pyodide dans un Web Worker.

![Graphique Chartly avec chandeliers, EMA, RSI et exemple de point d’entrée](../../frontend/public/images/product/chartly-landing-chart.png)

## Fonctionnalités

- **Analyse technique :** changez d’instrument, d’unité de temps ou de source de données, combinez des indicateurs et enregistrez vos annotations et dispositions de graphiques.
- **Backtesting manuel et paper trading :** importez votre historique, avancez bougie par bougie et simulez des entrées et sorties avec un capital initial, un spread, un glissement et des frais configurables. Chaque session conserve son rapport.
- **Journal de trading :** saisissez vos opérations ou importez un CSV, joignez des captures et comparez les portefeuilles sélectionnés. Chaque compte dispose de son propre livre.
- **MetaTrader 5, avec le moteur local facultatif :** utilisez un terminal Windows ouvert et déjà connecté sur le même ordinateur que le connecteur. Le site public n’accède pas directement au terminal ; les données et ordres disponibles dépendent des autorisations du compte.
- **Automatisation et assistant IA, avec le moteur local facultatif :** configurez Flow et un fournisseur de modèles pour l’agent conversationnel. Leurs services et autorisations sont nécessaires ; ils ne s’exécutent pas directement dans l’édition navigateur hébergée.

Enregistrer des comptes destinataires ne démarre pas un copieur de trades. Chartly ne promet pas une copie universelle entre courtiers ni la prise en charge de tous les instruments.

## Données et confidentialité

L’édition navigateur conserve votre espace de travail sur votre appareil, sans compte Chartly. Un autre navigateur, profil ou domaine dispose d’un stockage distinct. Téléchargez une sauvegarde JSON dans **Storage & recovery** avant d’effacer les données du site ou de changer d’ordinateur.

Le premier calcul Python télécharge son environnement, et les données de marché publiques sont demandées au fournisseur choisi. Dans l’installation locale facultative, les intégrations avec un courtier ou un modèle d’IA transmettent les requêtes ou le contexte nécessaires au fournisseur. Le [guide d’installation](../../install/README.md) décrit ces services locaux et leurs prérequis.

## Démarrer

Ouvrez [Chartly](https://chartly-site.vercel.app/), entrez dans **Workspace**, importez vos bougies dans **Data Library** et vérifiez leur fuseau horaire et leur couverture. Créez un **Replay project**, choisissez l’historique sauvegardé et ouvrez son graphique pour préparer une session simulée. Pour MT5, Flow ou l’agent IA, consultez l’[installation locale facultative](../../install/README.md).

[Site web](https://chartly-site.vercel.app/) · [Guide utilisateur](../userguide/README.md) · [Indicateurs personnalisés](../custom-indicators.md) · [Contribuer](../../CONTRIBUTING.md)

La documentation technique de référence est en anglais. Distribution sous [AGPL-3.0](../../License.md) ; consultez les [mentions de provenance et de licence](../../NOTICE.md).
