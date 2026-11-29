# Use Chartly in your browser or run the local engine

For charts, journaling, imported history, and historical paper trading, open [Chartly](https://chartly-site.vercel.app/) and choose **Open workspace**. The browser edition needs no installation or sign-up. It keeps your data in IndexedDB on your device, and runs the existing Python dataset and paper engines in a Web Worker through Pyodide.

The landing page and workspace are the same project. Keep browser JSON backups before clearing site data or moving to another browser. The first Python calculation downloads its runtime; public market-data requests need internet access.

The optional local installation below adds the existing server-side integrations, including native MT5, Flow execution, and the configured AI Agent. These features do not execute directly in the hosted browser edition. Automatic trade copying is not implemented. A broker account is optional for manual journals and CSV-based replay in either edition.

For screenshots and capabilities, see the [project README](../README.md). For a local server deployment, also read the [Docker documentation](../docs/docker/README.md) and [security policy](../SECURITY.md).

## Requirements for the optional local engine

- Python 3.12 or later and [uv](https://docs.astral.sh/uv/getting-started/installation/).
- Git and a Node.js release satisfying `engines.node` in [frontend/package.json](../frontend/package.json).
- Disk space for dependencies and your saved datasets, journals, and backups.

A domain, Cloudflare account, and broker API subscription are not required to run the app locally. Supported feeds and trading accounts have their own permissions, availability, and possible charges.

## Local engine on macOS or Linux

```sh
git clone https://github.com/arpanjot-coding/chartly-trading-workspace.git
cd chartly-trading-workspace
test -f .env || cp .sample.env .env
uv sync --locked
cd frontend
npm ci
npm run build
cd ..
uv run --no-sync app.py
```

## Local engine in Windows PowerShell

```powershell
git clone https://github.com/arpanjot-coding/chartly-trading-workspace.git
Set-Location chartly-trading-workspace
if (!(Test-Path .env)) { Copy-Item .sample.env .env }
uv sync --locked
Push-Location frontend
npm ci
npm run build
Pop-Location
uv run --no-sync app.py
```

Leave `VITE_CHARTLY_RUNTIME` unset when building this local-server edition. Open [your local Workspace](http://127.0.0.1:5000/workspace) on the same computer. Access depends on its configured personal or account mode; local setup and sign-in screens are separate from the account-free browser edition. Keep local personal mode bound to loopback and preserve its existing access checks.

Copying `.sample.env` is a first-install step. Keep an existing `.env` when updating: its generated security keys protect saved credentials. Do not publish the file or replace it with another installation's configuration.

## Docker

Use Docker with Compose from the repository root:

```sh
git clone https://github.com/arpanjot-coding/chartly-trading-workspace.git
cd chartly-trading-workspace
test -f .env || cp .sample.env .env
docker compose up --build -d
docker compose logs --tail=100 chartly
```

On Windows, use the PowerShell configuration-copy command above instead of the `test` and `cp` line. The existing [compose file](../docker-compose.yaml) mounts persistent volumes for databases, strategies, keys, logs, and temporary application files. Preserve those volumes and `.env` when updating. `docker compose stop` stops the service without removing its data.

Docker's Linux container does not expose a Windows MT5 terminal to the app. Use the supported local Windows connector arrangement for that integration.

## Connect data or start a replay

1. Open **Data Library** and import a candle CSV. Review its time zone, interval, symbol, and coverage.
2. In **Workspace → New profile**, choose **Replay project** and select the saved history.
3. Open its chart, review the paper session's starting balance and cost assumptions, then step through candles and place simulated orders.
4. Review the run report and journal. Keep a backup before moving or upgrading an installation.

For MT5, install the optional dependencies with `uv pip install -r requirements-mt5.txt`, open a signed-in terminal on the same Windows PC, then verify it under **Settings → Connections & Data**. Link each terminal account to its intended live profile. See [local connectors](../docs/api/local-connectors.md) for exact requirements.

## Privacy and operation

You control the machine and storage used by your installation. Browser-edition IndexedDB records, local-engine databases, and local dataset files are separate storage locations. Full browser backups are JSON and differ from full local-engine ZIP backups; dataset-version ZIP archives use the supported dataset format. See the [frontend storage notes](../frontend/README.md#storage-privacy-and-backup-formats) and [local-engine recovery guide](../docs/plans/chartly-professional-platform/p02/RECOVERY_GUIDE.md).

Public market-data requests go to the provider you select. In the local-engine edition, connecting a broker or enabling an AI provider sends relevant requests or context to that provider. The hosted website does not obtain access to your native MT5 terminal merely because the terminal is running.

Exposing a local-engine installation publicly requires HTTPS, authenticated access, durable storage, and the documented deployment configuration. That backend is designed for one owner per installation. The browser edition instead keeps each visitor's workspace on their own device.

## Further documentation

- [Charting terminal](../docs/userguide/32-charting-terminal/README.md)
- [Trading journal](../docs/userguide/33-trading-journal/README.md)
- [Historical paper sessions](../docs/userguide/35-paper-sessions/README.md)
- [Connections and data](../docs/userguide/36-connections-data/README.md)
- [Contributing and verification](../CONTRIBUTING.md)
- [License](../License.md) and [source notices](../NOTICE.md)
