# 04 — Open Chartly or install the optional local engine

## Start in the browser

Open [Chartly](https://chartly-site.vercel.app/) and choose **Open workspace**. There is no installation or sign-up for the browser edition. The landing page and working application belong to the same project.

You can use charts and indicators, keep a manual trading journal, import your own candle history, and run historical paper trading. Journals, imported history, layouts, and paper runs are kept in IndexedDB in your browser. The existing Python dataset and paper engines execute locally in a Web Worker through Pyodide.

The first Python calculation downloads its runtime, and public market-data requests need internet access. Data in another browser profile or on another website origin is a different workspace. Download a browser JSON backup before clearing site data or moving computers.

To start a replay:

1. Import your candle CSV in **Data Library** and review its source, time zone, interval, and coverage.
2. Choose **Workspace → New profile → Replay project**, select the saved history, and open the chart.
3. Review the paper session's initial balance and cost assumptions, then place simulated orders while advancing through candles.
4. Review the report and journal, and export a backup of work you want to keep.

See the [journal guide](../33-trading-journal/README.md), [Data Library guide](../34-data-library/README.md), and [paper-session guide](../35-paper-sessions/README.md).

## Optional local-engine installation

Native MT5 access, server-side Flow execution, the configured AI Agent, and broker execution need the existing local engine and their corresponding services and permissions. These features do not execute directly in the public browser edition. Automatic trade copying is not implemented.

Use the [authoritative installation guide](../../../install/README.md) for current macOS, Linux, Windows PowerShell, and Docker commands. It covers Python and Node.js requirements, preserving configuration, building the same frontend, and opening your local workspace.

For MetaTrader 5, run the local Windows installation on the same computer as its running, signed-in terminal. The public website cannot directly access that terminal. [Local connector requirements](../../api/local-connectors.md)

## Backups and access

Full browser backups use the browser edition's JSON format. Full local-engine backups use its existing ZIP/archive format; those full-workspace formats are not interchangeable. Dataset-version ZIP import/export is separate. [Backup format details](../../../frontend/README.md#storage-privacy-and-backup-formats)

The optional local engine retains its configured personal or account access checks. Publicly hosting that engine requires HTTPS, authentication, and persistent storage. It is designed for one owner per installation; the browser edition instead keeps each visitor's records on their own device.

When you choose a market-data provider, that provider receives the relevant public requests. In a configured local installation, broker and AI integrations also send the requests or context needed for their features. Keep credentials and private backups out of GitHub.
