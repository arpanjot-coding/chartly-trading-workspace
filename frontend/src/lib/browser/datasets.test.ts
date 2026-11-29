import 'fake-indexeddb/auto'
import { createHash, webcrypto } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatasetContext, DatasetMapping } from '@/api/dataLibrary'
import { traderDb } from '@/lib/trader/db'
import { browserDatasetResponse, readBrowserDatasetVersion } from './datasets'
import { runBrowserPython } from './python'
import { browserPrincipalId } from './runtime'

vi.mock('./python', () => ({ runBrowserPython: vi.fn() }))
const python = vi.mocked(runBrowserPython)
const context: DatasetContext = {
  provider: 'csv-import',
  symbol: 'EURUSD',
  exchange: 'LOCAL',
  interval: '1m',
  currency: 'USD',
  priceBasis: 'raw',
  adjustment: 'none',
  volumeMeaning: 'unknown',
  allowNegativePrices: false,
  calendar: { id: 'unknown', timezone: 'UTC', sessions: [], exceptions: {} },
}
const mapping: DatasetMapping = {
  version: 1,
  columns: { timestamp: 'time', open: 'open', high: 'high', low: 'low', close: 'close' },
  timestampFormat: 'iso',
  timezone: 'UTC',
  delimiter: ',',
  decimalSeparator: '.',
  timestampMeaning: 'open',
}
const bars = [0, 1, 2].map((index) => ({
  time: `2024-01-01T00:0${index}:00.000000Z`,
  timestamp: 1704067200 + index * 60,
  open: '1.1',
  high: '1.2',
  low: '1',
  close: '1.15',
  volume: null,
  openInterest: null,
}))
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const analysis = (values = bars) => ({
  bars: values,
  contentHash: sha(
    JSON.stringify(
      values.map((bar) => [
        bar.time,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        bar.openInterest,
      ])
    )
  ),
  quality: { status: 'partial', scope: 'structural_checks_only' },
  coverage: { totalRows: values.length },
  counts: { accepted: values.length, rejected: 0, conflicts: 0 },
  canCommit: true,
})
const preview = (source: string) => ({
  ...analysis(),
  sourceHash: sha(source),
  context,
  mapping,
  rows: [],
  rowsTruncated: false,
})
const source = 'time,open,high,low,close\n2024-01-01T00:00:00Z,1.1,1.2,1,1.15'
async function get(path = '') {
  return (await browserDatasetResponse(path)).json()
}
async function post(path: string, body: unknown) {
  return browserDatasetResponse(path, { method: 'POST', body: JSON.stringify(body) })
}
async function stage() {
  return (
    await post('/imports/preview', { expectedRevision: 0, csvText: source, mapping, context })
  ).json()
}
async function commit(id: string, requestId = 'import-request') {
  return post(`/imports/${id}/commit`, {
    expectedRevision: 0,
    requestId,
    policy: 'new-version',
    allowRejectedRows: false,
  })
}

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  await traderDb.open()
  await traderDb.browserRecords.clear()
  python.mockReset()
  python.mockImplementation(async (_module, action, args) => {
    if (action === 'normalize_history') return preview(String(args[0]))
    if (action === 'validate_context' || action === 'validate_mapping') return args[0]
    return analysis(args[0] as typeof bars)
  })
})

describe('private browser history with actual IndexedDB transactions', () => {
  it('reviews with the existing Python normalizer and persists immutable bars across reloads', async () => {
    expect(await get()).toMatchObject({
      principalId: browserPrincipalId(),
      revision: 0,
      versions: [],
    })
    const staged = await stage()
    expect(python).toHaveBeenCalledWith('dataset_quality', 'normalize_history', [
      source,
      mapping,
      context,
      [],
    ])
    expect((await get()).jobs).toHaveLength(1)
    const response = await commit(staged.id)
    expect(response.ok).toBe(true)
    const saved = await response.json()
    expect(saved.catalog).toMatchObject({ revision: 1, principalId: browserPrincipalId() })
    expect(saved.version).toMatchObject({
      rowCount: 3,
      checksum: analysis().contentHash,
      metadata: context,
    })
    expect((await readBrowserDatasetVersion(saved.version.id)).bars).toEqual(bars)
    traderDb.close()
    await traderDb.open()
    expect(await get(`/versions/${saved.version.id}`)).toMatchObject(saved.version)
    const selected = await get(
      `/versions/${saved.version.id}/bars?from=1704067260&to=1704067320&limit=1`
    )
    expect(selected.bars).toEqual([bars[1]])
    expect((await commit(staged.id)).status).toBe(200)
    expect((await get()).revision).toBe(1)
  })

  it('keeps rejected-row approval, stale-review and idempotency decisions explicit', async () => {
    python.mockResolvedValueOnce({
      ...preview(source),
      counts: { accepted: 3, rejected: 1, conflicts: 0 },
    })
    const staged = await stage()
    const refused = await commit(staged.id)
    expect(refused.status).toBe(409)
    expect((await refused.json()).error.code).toBe('dataset.rejected_rows_require_confirmation')
    const approved = await post(`/imports/${staged.id}/commit`, {
      expectedRevision: 0,
      requestId: 'approved',
      policy: 'new-version',
      allowRejectedRows: true,
    })
    expect(approved.status).toBe(200)
    const changed = await post(`/imports/${staged.id}/commit`, {
      expectedRevision: 0,
      requestId: 'approved',
      policy: 'keep',
      allowRejectedRows: true,
    })
    expect(changed.status).toBe(409)
    expect((await changed.json()).error.code).toBe('request.idempotency_conflict')
    expect(
      (await post('/imports/preview', { expectedRevision: 0, csvText: source, mapping, context }))
        .status
    ).toBe(409)
  })

  it('lets exactly one concurrent stale-revision commit win and retains the losing review', async () => {
    const first = await stage(),
      second = await stage()
    let computations = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    python.mockImplementation(async (_module, _action, args) => {
      computations++
      if (computations === 2) release()
      await gate
      return analysis(args[0] as typeof bars)
    })
    const responses = await Promise.all([
      commit(first.id, 'race-first'),
      commit(second.id, 'race-second'),
    ])
    expect(responses.map((item) => item.status).sort()).toEqual([200, 409])
    const state = await get()
    expect(state.revision).toBe(1)
    expect(state.jobs.filter((item: { status: string }) => item.status === 'staged')).toHaveLength(
      1
    )
    expect(state.versions).toHaveLength(1)
  })

  it('archives without deleting candles, restores, and exports a standard dataset ZIP and CSV', async () => {
    const staged = await stage(),
      saved = await (await commit(staged.id)).json()
    const archived = await post(`/versions/${saved.version.id}/archive`, {
      expectedRevision: 1,
      requestId: 'archive',
    })
    expect((await archived.json()).version.archivedAt).toBeTruthy()
    expect((await readBrowserDatasetVersion(saved.version.id)).bars).toEqual(bars)
    const restored = await post(`/versions/${saved.version.id}/restore`, {
      expectedRevision: 2,
      requestId: 'restore',
    })
    expect((await restored.json()).version.archivedAt).toBeUndefined()
    const csv = await browserDatasetResponse(`/versions/${saved.version.id}/export?format=csv`)
    expect(await csv.text()).toContain('time,open,high,low,close,volume,openInterest\r\n')
    const backup = await browserDatasetResponse(
      `/versions/${saved.version.id}/export?format=bundle`
    )
    expect(backup.headers.get('Content-Type')).toBe('application/zip')
    const bytes = new Uint8Array(await backup.arrayBuffer())
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04])
    expect(new TextDecoder().decode(bytes)).toContain('chartly-dataset-bundle')
  })

  it('does not persist a cancelled calculation, leak another device scope, or contact a remote feed', async () => {
    const controller = new AbortController()
    python.mockImplementationOnce(async () => {
      controller.abort()
      return preview(source)
    })
    await expect(
      browserDatasetResponse('/imports/preview', {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: 0, csvText: source, mapping, context }),
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect((await get()).jobs).toHaveLength(0)
    const mismatch = await browserDatasetResponse('', {
      headers: { 'X-Chartly-Principal': 'another-device' },
    })
    expect(mismatch.status).toBe(401)
    const remote = await browserDatasetResponse('/sources/kraken/instruments?q=BTC')
    expect(remote.status).toBe(409)
    expect((await remote.json()).error.code).toBe('dataset.local_connector_required')
    expect((await browserDatasetResponse('/versions/__proto__')).status).toBe(404)
  })

  it('restores verified dataset ZIPs locally and refuses a corrupted member without publishing it', async () => {
    const staged = await stage(),
      saved = await (await commit(staged.id)).json()
    const exported = await browserDatasetResponse(
      `/versions/${saved.version.id}/export?format=bundle`
    )
    const backup = new Uint8Array(await exported.arrayBuffer())
    const encoded = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
    await traderDb.browserRecords.clear()
    const review = await post('/bundles/preview', { expectedRevision: 0, base64: encoded(backup) })
    expect(review.status, JSON.stringify(await review.clone().json())).toBe(200)
    const restored = await post(`/bundles/${(await review.json()).id}/commit`, {
      expectedRevision: 0,
      requestId: 'restore-backup',
    })
    expect(restored.status).toBe(200)
    expect((await restored.json()).version).toMatchObject({
      id: saved.version.id,
      checksum: saved.version.checksum,
      rowCount: 3,
    })
    expect((await readBrowserDatasetVersion(saved.version.id)).bars).toEqual(bars)
    const corrupted = backup.slice()
    corrupted[50] ^= 1
    const invalid = await post('/bundles/preview', {
      expectedRevision: 1,
      base64: encoded(corrupted),
    })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error.code).toBe('dataset.invalid_bundle')
    expect((await get()).versions).toHaveLength(1)
  })

  it('refuses publication when the device workspace changes during Python computation', async () => {
    python.mockImplementationOnce(async () => {
      localStorage.setItem('chartly.browser.principal.v1', `principal_${'a'.repeat(32)}`)
      return preview(source)
    })
    const response = await post('/imports/preview', {
      expectedRevision: 0,
      csvText: source,
      mapping,
      context,
    })
    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe('auth.changed')
    expect((await get()).jobs).toHaveLength(0)
  })
})
