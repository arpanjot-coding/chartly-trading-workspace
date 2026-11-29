# Browser web runtime

The public web build and the self-hosted Python installation are targets of the same Chartly repository. Both retain the existing React workspace, chart and journal screens.

`VITE_CHARTLY_RUNTIME=browser` selects the web runtime explicitly. An unavailable server never silently changes the storage owner or activates another runtime. `vercel.json` builds the full frontend, serves the existing landing page and guides, and sends workspace routes to `app.html`. The old `/demo` URL redirects to `/workspace`.

## Device data boundary

The web runtime needs no registration. A random device namespace is retained in IndexedDB and mirrored in localStorage. Clearing only localStorage recovers the namespace from IndexedDB. It is a storage namespace, never proof of authentication to the Python server.

The existing `ChartlyTraderDB` is upgraded without deleting its original tables. The additional `browserRecords` store contains history versions, paper account records, journal metadata, native chart catalogs, restore reviews and recovery copies. Trader tables and related records share actual IndexedDB transactions. There is no shared hosted journal database.

Workspace mutations compute outside the database transaction, then compare the captured revision and atomically commit the records and acknowledgement. Request fingerprints use SHA-256. A bounded receipt window prevents repeated operations without retaining complete workspace snapshots on every candle. Independent chart/preferences revisions avoid interfering with journal saves.

## Existing engines, local execution

`frontend/src/lib/browser/python.worker.ts` runs the existing `services/dataset_quality.py` and `services/paper_engine.py` in a single queued Python WebAssembly worker. The pure `services/browser_paper.py` coordinates paper lifecycle and journal projection around the original matching rules. It does not duplicate the matching algorithm or send broker orders.

The pinned Pyodide runtime and timezone data download as code assets on demand. Candle data, journal entries and paper decisions pass through worker messages inside the browser. They are not uploaded to the runtime CDN. Runtime loading requires connectivity on first use.

Public market charts request public data directly from supported providers. Provider availability and regional restrictions remain visible errors. A failed request never substitutes synthetic candles or silently switches venues. No market-data subscription is included.

## Privacy and feature boundaries

The browser build blocks legacy server API requests and network writes before transport. Client error reporting is disabled in this target, including error-boundary reporting. Screenshots resolve from IndexedDB as local image data. The original Python server authentication, terminal access guards and broker execution permissions remain unchanged.

Native MT5 access, account-bound broker execution, persistent background workflows, server-side Python scripts and AI tools requiring the local server are not made browser-compatible by deployment. They require a separate local connector. A native desktop terminal cannot be accessed by an ordinary web page. Saved copy destinations do not constitute an implemented trade copier.

Browser CSV journal imports support reviewed whole-trade and cashflow rows. Entry/exit execution-row reconciliation is explicitly unsupported in this target until its server semantics are ported and tested. Unsupported operations fail without uploading data or reporting success.

## Backup and recovery

Full web-workspace backups use the self-identifying `chartly-browser-backup` version 1 JSON format, with SHA-256 verification and a 64 MiB bound. This is distinct from full Python-engine workspace ZIP backups. Dataset ZIP backups retain the existing compatible dataset format.

Restore previews retain the input without changing live data. Confirmed replacement is atomic and preserves a recovery copy. Native chart, history catalog and paper account revisions advance past both current and imported values so another tab cannot overwrite restored state with an old command. Quota failures roll back replacement; the review remains available for retry.

Browser storage belongs to the browser profile and website origin. Clearing site data can delete it; backups are required before changing computers, browser profiles or deployment domains. Storage is not an encrypted vault against other software or browser extensions on the same PC.

## Verification

- Frontend browser adapter tests exercise real IndexedDB transactions, concurrency, retry receipts and rollback.
- `test/test_browser_paper.py` compares browser orchestration with the original matching engine, including exact decimal costs and causal fills.
- `frontend/e2e/browser-runtime.spec.ts` opens the real workspace without authentication, imports CSV through the real Python worker, prepares a paper account, trades the next observed candles, reloads, opens the owning journal and downloads a backup. It also asserts that no private network writes occur.
- The `browser-runtime` CI job builds this target and runs the full browser journey. Existing local-server tests continue against the default target.

Local web verification: build with `VITE_CHARTLY_RUNTIME=browser`, then run `npx playwright test --config playwright.browser.config.ts` from `frontend`. The test configuration starts the static verification server; it does not start Flask or access installed trading data.
