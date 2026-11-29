# Chartly with Docker

For the account-free browser edition, open [Chartly](https://chartly-site.vercel.app/) and choose **Open workspace**. Its charts, journal, imported history, and historical paper trading run on your device without installing Docker.

Docker runs the optional local-engine edition of the same project. Use it when you need the existing Python server services, persistent server-side databases, and compatible integrations. See the [installation guide](install/README.md) for source installation and the distinction between editions.

## Build and start

Install Docker with Compose, then run:

```sh
git clone https://github.com/arpanjot-coding/chartly-trading-workspace.git
cd chartly-trading-workspace
test -f .env || cp .sample.env .env
docker compose up --build -d
docker compose logs --tail=100 chartly
```

In PowerShell, replace the configuration-copy line with:

```powershell
if (!(Test-Path .env)) { Copy-Item .sample.env .env }
```

Open [the local workspace](http://127.0.0.1:5000/workspace). Keep an existing `.env` when upgrading; it contains per-install security settings. The local engine's configured access checks remain in effect.

## Storage and updates

The [compose file](docker-compose.yaml) defines named volumes for databases, logs, strategies, keys, and temporary application files. Its `.env` mount is separate from those volumes. Preserve the volumes, configuration, and generated keys, and export a backup before upgrading.

```sh
docker compose logs --tail=100 chartly
docker compose stop
docker compose up --build -d
```

Full browser JSON backups and full local-engine ZIP backups are different formats. Use the backup and restore flow for the edition that created the archive; see [storage notes](frontend/README.md#storage-privacy-and-backup-formats).

## Integration requirements

Server-side Flow and the optional AI Agent need the corresponding configuration and permissions. API availability and trading access depend on each provider. Automatic trade copying is not implemented.

The Linux Docker image does not provide access to a Windows MetaTrader 5 terminal. For native MT5, use the local Windows installation on the same computer as the running, signed-in terminal and its connector. See [local connectors](docs/api/local-connectors.md).

For public server hosting, use HTTPS, authenticated access, and persistent storage. The optional Python backend is designed for one owner per installation. Do not expose a development server or assume browser personal mode grants remote access.

[Docker build details](docs/docker/DOCKER_BUILD_GUIDE.md) · [User guide](docs/userguide/README.md) · [Security policy](SECURITY.md) · [License](License.md) · [Source notices](NOTICE.md)
