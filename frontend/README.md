# Chartly web interface

The React and TypeScript interface for Chartly's charts, trading journal, historical paper replay, connections, and workflows. The landing page and workspace share this frontend and the existing chart UI.

Open [Chartly](https://chartly-site.vercel.app/) and choose **Open workspace** to use the browser edition without installation or sign-up. Journals, imported candles, chart layouts, and paper runs are stored in IndexedDB on that device. The existing Python dataset and paper engines run through Pyodide in a Web Worker; private inputs are processed locally.

See the [project README](../README.md) for capabilities and the [documentation index](../docs/INDEX.md) for architecture and user guides.

## Develop the browser edition

Use a Node.js version satisfying `engines.node` in [package.json](package.json). From the repository root:

```sh
cd frontend
npm ci
VITE_CHARTLY_RUNTIME=browser npm run dev
```

In PowerShell, set the environment variable on a separate line:

```powershell
$env:VITE_CHARTLY_RUNTIME = 'browser'
npm run dev
```

Vite listens on port 5173. No Python server or cloud database is required for browser charts, local journals, imported history, and historical paper trading. The first Python calculation downloads the pinned Pyodide runtime and time-zone package; an internet connection is needed for that download and for public market-data requests.

## Build and check

```sh
npm run test:run
VITE_CHARTLY_RUNTIME=browser CHARTLY_PUBLIC_SITE_URL=https://chartly-site.vercel.app npm run build
```

`npm run build` checks TypeScript, builds the app into `dist`, and prerenders the landing page and public guides. `CHARTLY_PUBLIC_SITE_URL` supplies the HTTPS origin for canonical links and the sitemap. The runtime choice is a build-time setting; a failed server request never silently switches an installation's storage ownership.

Use `npm run preview` to inspect the browser build. Use `npm run lint` for source linting and `npm run e2e` for the configured Playwright suite. Browser tests require their test server and browser dependencies; see [CONTRIBUTING.md](../CONTRIBUTING.md).

Run the general unit suite with `VITE_CHARTLY_RUNTIME` unset; browser-specific tests choose their own runtime. In PowerShell, clear the earlier development setting with `Remove-Item Env:VITE_CHARTLY_RUNTIME -ErrorAction SilentlyContinue` before running the unit suite, then set it again for the browser build.

## Optional local engine

The same project also runs with its existing Flask backend. Leave `VITE_CHARTLY_RUNTIME` unset when building that edition, complete the [installation steps](../install/README.md), and start Flask from the repository root with `uv run --no-sync app.py`.

For frontend development against Flask, Vite forwards `/api`, `/auth`, `/socket.io`, and `/custom-indicators` to port 5000. Server-side Flow execution, the optional AI Agent, broker execution, and native MT5 access require the corresponding local services and permissions. Open the local installation to use these features; the public website does not directly access a desktop terminal. MT5 needs a running, signed-in terminal on the same Windows machine as its connector. Automatic trade copying is not implemented.

## Storage, privacy, and backup formats

Each browser profile and website origin has separate local storage. Clearing site data removes those records, and changing browser or device does not automatically transfer them. Use **Storage & recovery** to download and review backups.

- Full browser backups use JSON with format `chartly-browser-backup`, version 1. They contain the browser workspace and its retained module records.
- Full backups from the local Python installation use its existing ZIP/archive format. Full browser JSON backups and legacy full-installation ZIP backups are different formats and are not interchangeable.
- Dataset-version ZIP import/export uses the supported dataset archive format, independently of full-workspace backup format.

The browser edition blocks legacy private server API calls before network transport. Public price/history requests go to the provider you select. In the optional local edition, an enabled AI provider can receive prompts and tool context, and connected brokers receive relevant account or order requests. Never put credentials or private records into the public build.

## License

The frontend follows the repository's [AGPL-3.0 license](../License.md) and [source notices](../NOTICE.md). Dependency licenses remain applicable.
