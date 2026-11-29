# Chartly: Trading-Charts, manuelles Backtesting und Trading-Tagebuch

[English](../../README.md) · [Español](README.es.md) · [Français](README.fr.md) · **Deutsch** · [Português](README.pt-BR.md) · [हिन्दी](README.hi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

Chartly ist ein Open-Source-Arbeitsbereich für Marktanalyse, manuelle Strategietests mit historischen Kerzen und die Auswertung eigener Trades. Öffne die [Chartly-Website](https://chartly-site.vercel.app/) und wähle **Open workspace**: Die Browser-Ausgabe braucht weder Installation noch Registrierung. Produktseite und Anwendung gehören zum selben Projekt.

Journale, importierte Kerzen, Chartlayouts und simulierte Handelsläufe bleiben lokal in IndexedDB auf deinem Gerät. Die bestehenden Python-Engines für Datenverarbeitung und Paper Trading laufen mit Pyodide in einem Web Worker im Browser.

![Chartly-Kerzenchart mit EMA, RSI und beispielhaftem Einstieg](../../frontend/public/images/product/chartly-landing-chart.png)

## Funktionen

- **Technische Analyse:** Instrument, Zeitrahmen und Datenquelle wechseln, Indikatoren kombinieren und Zeichnungen sowie Chartlayouts speichern.
- **Manuelles Backtesting und Paper Trading:** Eigene Kursdaten importieren und Kerze für Kerze handeln, ohne zukünftige Kerzen zu sehen. Startkapital, Spread, Slippage und Gebühren lassen sich festlegen; jeder Durchlauf erhält einen eigenen Bericht.
- **Trading-Tagebuch:** Trades manuell erfassen oder als CSV importieren, Screenshots anhängen und ausgewählte Portfolios vergleichen. Jedes Konto hat ein eigenes Journalbuch.
- **MetaTrader 5 mit der optionalen lokalen Engine:** Einen geöffneten, angemeldeten Windows-Terminal auf demselben Rechner wie den Connector verbinden. Die öffentliche Website greift nicht direkt darauf zu; verfügbare Daten und Orders hängen von den Kontoberechtigungen ab.
- **Automatisierung und KI-Assistent mit der optionalen lokalen Engine:** Flow und einen Modellanbieter für den Chat-Assistenten konfigurieren. Die jeweiligen Dienste und Berechtigungen sind erforderlich; diese Funktionen laufen nicht direkt in der gehosteten Browser-Ausgabe.

Gespeicherte Zielkontoeinstellungen starten noch keinen Trade-Copier. Eine universelle Kopierfunktion zwischen allen Brokern oder Unterstützung für jedes Instrument wird nicht zugesichert.

## Daten und Betrieb

Die Browser-Ausgabe speichert deinen Arbeitsbereich auf deinem eigenen Gerät, ohne Chartly-Konto. Ein anderer Browser, ein anderes Profil oder eine andere Website-Origin hat einen eigenen Speicher. Lade unter **Storage & recovery** eine JSON-Sicherung herunter, bevor du Websitedaten löschst oder den Rechner wechselst.

Die erste Python-Berechnung lädt ihre Laufzeitumgebung herunter; öffentliche Marktdaten werden beim gewählten Anbieter angefragt. Bei der optionalen lokalen Installation erhalten verbundene Broker und KI-Anbieter die für ihre Funktionen nötigen Anfragen oder Inhalte. Die [Installationsanleitung](../../install/README.md) erklärt diese lokalen Dienste und ihre Voraussetzungen.

## Einstieg

Öffne [Chartly](https://chartly-site.vercel.app/), gehe zu **Workspace** und importiere historische Kerzen in **Data Library**. Prüfe Zeitzone und Datenabdeckung, erstelle ein **Replay project**, wähle den gespeicherten Verlauf und öffne den Chart für einen simulierten Durchlauf. Für MT5, Flow und den KI-Assistenten gibt es die [optionale lokale Installation](../../install/README.md).

[Website](https://chartly-site.vercel.app/) · [Benutzerhandbuch](../userguide/README.md) · [Eigene Indikatoren](../custom-indicators.md) · [Mitwirken](../../CONTRIBUTING.md)

Die maßgebliche technische Dokumentation ist auf Englisch. Veröffentlicht unter [AGPL-3.0](../../License.md); siehe [Herkunfts- und Lizenzhinweise](../../NOTICE.md).
