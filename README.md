<p align="center">
  <a href="https://chartly-site.vercel.app/">
    <img src="docs/assets/chartly-social-card.png" alt="Chartly trading workspace with a candlestick chart, EMA, RSI, and a labelled sample entry" width="100%">
  </a>
</p>

<h1 align="center">Chartly</h1>
<p align="center"><strong>Private, open-source charting, paper trading, and trade journaling.</strong></p>
<p align="center">
  English · <a href="docs/readme/README.es.md">Español</a> ·
  <a href="docs/readme/README.fr.md">Français</a> ·
  <a href="docs/readme/README.de.md">Deutsch</a> ·
  <a href="docs/readme/README.pt-BR.md">Português</a> ·
  <a href="docs/readme/README.hi.md">हिन्दी</a> ·
  <a href="docs/readme/README.zh-CN.md">简体中文</a> ·
  <a href="docs/readme/README.ja.md">日本語</a>
</p>
<p align="center">
  <a href="https://chartly-site.vercel.app/">Website</a> ·
  <a href="https://chartly-site.vercel.app/workspace">Open workspace</a> ·
  <a href="#run-the-local-engine">Local engine</a> ·
  <a href="#run-your-first-replay">Start a replay</a> ·
  <a href="docs/userguide/README.md">User guide</a>
</p>

Chartly is a private trading workspace for **technical analysis, manual strategy backtesting, paper trading, and trade review**. Open the website, chart public market data or your own saved candles, practise a setup one candle at a time, and review trades in their own journal book.

The web workspace opens without installation or sign-up. Its journals, imported history, replay accounts and chart layouts stay in the browser on your device. The existing Python validation and paper matching engines run locally in a browser worker; there is no shared hosted trading database.

The same repository also contains the optional local Python engine for desktop terminals and server-dependent tools. **MT5 connections, background Flow execution and the server-backed AI Agent require that engine; they do not work directly from an ordinary browser page.** Automatic trade copying is not implemented. [Runtime and feature boundaries](docs/design/browser-runtime.md)

## A look inside

<p align="center">
  <a href="frontend/public/images/product/chartly-landing-chart.png"><img src="frontend/public/images/product/chartly-landing-chart.png" width="31%" alt="Chartly candlestick chart with EMA, RSI, a price level, and a sample entry"></a>
  <a href="frontend/public/images/product/chartly-paper.png"><img src="frontend/public/images/product/chartly-paper.png" width="31%" alt="Paper trading order ticket, account balance, and candle replay in Chartly"></a>
  <a href="frontend/public/images/product/chartly-journal.png"><img src="frontend/public/images/product/chartly-journal.png" width="31%" alt="Chartly trading journal with account filters and sample performance metrics"></a>
</p>
<p align="center"><sub>Chartly screens populated with sample data. Select a screenshot to enlarge it.</sub></p>

[MetaTrader 5 chart and positions](frontend/public/images/product/chartly-mt5.png) · [Journal trade log](frontend/public/images/product/chartly-journal-trades.png) · [Trading profiles](frontend/public/images/product/chartly-workspace.png)

## What you can do

- **Build a chart layout.** Switch symbols, timeframes, and data sources. Add indicators such as EMA and RSI, install custom studies, and annotate entries with drawings and price levels. [Chart indicators](https://chartly-site.vercel.app/guides/chart-indicators)
- **Backtest with candle replay.** Practise entries and exits using saved history. Set a starting balance and model spread, slippage, and fees. Finish the run to review simulated fills, open exposure, and P&L. [Manual backtesting guide](https://chartly-site.vercel.app/guides/backtesting-software)
- **Keep a trading journal.** Maintain an account-specific book or a standalone manual book, import trades by CSV, attach chart evidence, and compare selected portfolios in Combined Analysis. [Journal guide](docs/userguide/33-trading-journal/README.md)
- **Bring your market data.** Import and review candle CSVs in the Data Library. Open the saved dataset in a chart or use it to create a replay project. [Data Library guide](docs/userguide/34-data-library/README.md)
- **Connect MetaTrader 5 with the optional local engine.** View broker symbols, account balances, open positions, and working orders from a signed-in Windows terminal on the same machine. [MT5 chart guide](https://chartly-site.vercel.app/guides/mt5-charts)
- **Use local-engine workflows and AI.** The Python installation provides Flow alerts, schedules and webhooks. Its optional AI Agent needs a configured model provider and the tool permissions you grant. These server-dependent tools are separate from the no-install browser workspace. [Workflow guide](docs/userguide/21-flow-visual-builder/README.md)

### Your workspace, your data

The browser workspace requires no Chartly account. You control the device data and can export a full JSON backup from **Settings → Storage & recovery**. Browser profiles and website origins have separate storage. Export backups before clearing site data, changing browsers or moving computers. The optional Python installation stores its own databases and uses a separate full-workspace backup format.

Online features still make the requests you choose: a data provider receives market-data requests; a connected broker receives account and order requests; an enabled AI provider receives the prompts and tool results sent to it. Data subscriptions, broker permissions, and model-provider charges are separate from Chartly.

**Trade copying status:** account destinations, position-sizing preferences, and risk settings are present. Automatic trade copying between accounts is not implemented. Saving a destination does not start a copier or place orders.

## Quick start

1. Open [Chartly Workspace](https://chartly-site.vercel.app/workspace) in a current desktop browser.
2. Choose **Chart** for public market candles, or **Journal** to record your own trades.
3. For replay, import candle history in **Settings → Connections & Data → History & data**, then create a replay project and its paper account.

No installer or registration is required for these browser workflows. Python runtime assets download on first use of history validation or paper trading. Keep a local workspace backup; clearing site data can remove browser records.

### Run the local engine

Install Python 3.12 or later, [uv](https://docs.astral.sh/uv/getting-started/installation/), and a current [Node.js LTS release](https://nodejs.org/en/download) that satisfies the [frontend version requirements](frontend/package.json).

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

<details>
<summary>Windows PowerShell</summary>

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

</details>

Open [your workspace](http://127.0.0.1:5000/workspace) in the browser on the same computer. Personal mode does not require sign-up. Account-based or remotely hosted installations retain their sign-in requirements. Chartly generates per-install security keys on first run. A broker account is optional for journals and CSV-based replay. [Installation guide](install/README.md) · [Docker build guide](docs/docker/DOCKER_BUILD_GUIDE.md)

### Run your first replay

1. In **Data Library**, import a candle CSV and review its time zone, interval, and coverage.
2. In **Workspace → New profile**, choose **Replay project** and select the saved history.
3. Open the project’s **Chart**, select **Paper session**, and review the starting balance and fill assumptions.
4. Step through candles, place simulated orders, and finish the run. Open the saved report or the run’s journal to review your decisions.

See [historical paper sessions](docs/userguide/35-paper-sessions/README.md) for fill rules, checkpoint recovery, and reports.

## MetaTrader 5

1. On the Windows machine that runs Chartly, install the optional connector with `uv pip install -r requirements-mt5.txt`.
2. Open MetaTrader 5 and sign in. In Chartly, open **Settings → Connections & Data → Desktop platforms**, verify the terminal, and link the observed account to a live profile.
3. Open that profile’s chart. Search using the broker’s actual symbol, including any prefix or suffix.

To connect several MT5 accounts, use a separate signed-in terminal installation for each profile. Available data and order access depend on the provider and account permissions. [Multiple-terminal setup](docs/api/local-connectors.md#metatrader-5) · [Provider capabilities](services/market_providers.json)

## Documentation

- [User guide](docs/userguide/README.md) and [troubleshooting](docs/userguide/29-troubleshooting/README.md)
- [Custom indicators](docs/custom-indicators.md) and [chart study protocol](contracts/chart-study/v1/README.md)
- [Developer API](docs/api/README.md), [workflow webhooks](docs/prompt/flow-import-format.md), and [AI Agent permissions](docs/design/55-agent/README.md)
- [Storage, backups, and recovery](docs/plans/chartly-professional-platform/p02/RECOVERY_GUIDE.md)
- [Project architecture](ARCHITECTURE.md) and [documentation index](docs/INDEX.md)

For a public landing page build of this checkout, set `CHARTLY_PUBLIC_SITE_URL` to your public HTTPS origin before running `npm run build` in `frontend`. The build generates the landing page and guides as HTML alongside canonical links and a sitemap.

## Contributing

See the [contributing guide](CONTRIBUTING.md) for local verification and pull requests. Run `npm run test:run` and `npm run build` from `frontend`. Run the relevant backend tests with `uv run pytest` from the repository root. Follow the [security policy](SECURITY.md) for private vulnerability reports. [GitHub Actions](https://github.com/arpanjot-coding/chartly-trading-workspace/actions/workflows/ci.yml)

## License

Chartly is maintained in this repository and distributed under the [GNU Affero General Public License v3.0](License.md). See the [source and license notices](NOTICE.md) for details.
