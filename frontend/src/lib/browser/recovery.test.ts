import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { browserOrigin, ORIGIN_KEY, TRADER_TABLES } from '@/lib/trader/browserSnapshot'
import { traderDb } from '@/lib/trader/db'
import type { RestorePreview, RestoreReceipt } from '@/lib/trader/localStorageClient'
import { runBrowserPython } from './python'
import { browserRecoveryRequest, createBrowserBackup } from './recovery'
import { browserPrincipalId } from './runtime'

vi.mock('./python', () => ({ runBrowserPython: vi.fn() }))
const python = vi.mocked(runBrowserPython)
const META = 'browser:workspace'
const state = (revision = 4) => ({
  revision,
  generation: 2,
  preferences: { 'oa-agent-model': 'test-model' },
  nativeCatalogs: {},
  attachments: { screenshot: { mimeType: 'image/png', base64: 'aGVsbG8=' } },
})
async function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}
async function seed(name = 'Original journal', revision = 4) {
  const at = '2026-11-29T00:00:00.000Z'
  await traderDb.portfolios.put({
    id: 1,
    name,
    kind: 'live',
    currency: 'USD',
    startingBalance: 0,
    createdAt: at,
    updatedAt: at,
  })
  await traderDb.browserRecords.put({ key: META, value: state(revision) })
}
async function clearData() {
  await traderDb.transaction(
    'rw',
    [...TRADER_TABLES.map((name) => traderDb.table(name)), traderDb.browserRecords],
    async () => {
      for (const name of TRADER_TABLES) await traderDb.table(name).clear()
      await traderDb.browserRecords.clear()
    }
  )
}
async function preview(text: string, expectedRevision = 4): Promise<RestorePreview> {
  const form = new FormData()
  form.set('file', new File([text], 'chartly-browser-backup.json', { type: 'application/json' }))
  form.set('expectedRevision', String(expectedRevision))
  return browserRecoveryRequest('/restores/preview', { method: 'POST', body: form })
}
async function commit(review: RestorePreview, owner = true): Promise<RestoreReceipt> {
  return browserRecoveryRequest(`/restores/${review.jobId}/commit`, {
    method: 'POST',
    body: JSON.stringify({
      expectedRevision: review.expectedRevision,
      confirmationHash: review.confirmationHash,
      confirmOwner: owner,
    }),
  })
}
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Backup must not use a network')
    })
  )
  localStorage.clear()
  browserPrincipalId()
  browserOrigin()
  await traderDb.open()
  await clearData()
  await seed()
  python.mockReset()
  python.mockImplementation(async (_module, action, args) =>
    action === 'analyze_bars'
      ? { contentHash: 'a'.repeat(64), bars: [{}] }
      : action === 'refresh_record'
        ? { ...(args[0] as object), revision: args[1] }
        : {}
  )
})

describe('full private browser backup and reviewed recovery', () => {
  it('exports full local records with SHA-256 while excluding duplicate request caches', async () => {
    const principal = browserPrincipalId(),
      origin = browserOrigin()
    await traderDb.browserRecords.bulkPut([
      { key: 'browser:journal:ledger', value: { history: [{ id: 'history-1' }] } },
      {
        key: 'browser:journal:attachment:asset-1',
        value: { id: 'asset-1', base64: 'aGVsbG8=', mimeType: 'image/png' },
      },
      {
        key: `browser:native:openalgo-chart-workspaces:oa-trading:${principal}`,
        value: { revision: 1, catalog: { workspaces: [] } },
      },
      {
        key: 'browser:receipt:old-request',
        value: { fingerprint: 'duplicate', result: { huge: 'cache' } },
      },
      {
        key: `datasets:v1:${principal}`,
        value: { revision: 0, versions: {}, jobs: {}, receipts: { duplicate: 'cache' } },
      },
      { key: 'foreign-record', value: { doNotExport: true } },
    ])
    const archive = JSON.parse(await blobText(await createBrowserBackup()))
    expect(archive).toMatchObject({
      format: 'chartly-browser-backup',
      version: 1,
      payload: { principalId: principal, originId: origin },
    })
    expect(archive.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(archive.payload.tables.portfolios[0].name).toBe('Original journal')
    expect(archive.payload.records.map((record: { key: string }) => record.key)).toContain(
      'browser:journal:attachment:asset-1'
    )
    expect(
      archive.payload.records.some((record: { key: string }) =>
        /receipt|foreign-record/.test(record.key)
      )
    ).toBe(false)
    expect(
      archive.payload.records.find((record: { key: string }) => record.key.startsWith('datasets:'))
        .value.receipts
    ).toEqual({})
    expect(fetch).not.toHaveBeenCalled()
  })

  it('requires reviewed ownership, commits atomically, resumes the receipt and supports reviewed undo', async () => {
    const backup = await blobText(await createBrowserBackup())
    await traderDb.portfolios.update(1, { name: 'Current journal' })
    const review = await preview(backup)
    expect((await traderDb.portfolios.get(1))?.name).toBe('Current journal')
    expect(review).toMatchObject({
      expectedRevision: 4,
      originCount: 1,
      tableCounts: { portfolios: 1 },
      requiresOwnershipConfirmation: true,
    })
    await expect(commit(review, false)).rejects.toMatchObject({
      code: 'recovery.confirmation_required',
    })
    const receipt = await commit(review)
    expect(receipt).toMatchObject({ status: 'completed', revision: 5, activated: true })
    expect((await traderDb.portfolios.get(1))?.name).toBe('Original journal')
    expect(await commit(review)).toEqual(receipt)
    const status = await browserRecoveryRequest<{
      restores: { status: string; receipt?: RestoreReceipt }[]
    }>('/recovery/status')
    expect(status.restores[0]).toMatchObject({ status: 'completed', receipt })
    const undo = await browserRecoveryRequest<RestorePreview>(
      `/restores/copies/${receipt.recoveryCopyId}/preview`,
      {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: 5 }),
      }
    )
    expect((await traderDb.portfolios.get(1))?.name).toBe('Original journal')
    await commit(undo)
    expect((await traderDb.portfolios.get(1))?.name).toBe('Current journal')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('detects modified backups and broken references before staging or replacing any record', async () => {
    const archive = JSON.parse(await blobText(await createBrowserBackup()))
    archive.payload.tables.portfolios[0].name = 'Modified source'
    await expect(preview(JSON.stringify(archive))).rejects.toMatchObject({
      code: 'recovery.checksum_mismatch',
    })
    archive.payload.tables.practiceSessions.push({ id: 1, portfolioId: 999, name: 'Broken' })
    await expect(preview(JSON.stringify(archive))).rejects.toMatchObject({
      code: 'recovery.invalid_archive',
    })
    expect((await traderDb.portfolios.get(1))?.name).toBe('Original journal')
    expect(
      await traderDb.browserRecords.where('key').startsWith('browser:recovery:job:').count()
    ).toBe(0)
  })

  it('rejects a stale review after chart preferences change without a workspace revision change', async () => {
    const backup = await blobText(await createBrowserBackup()),
      review = await preview(backup)
    await traderDb.browserRecords.put({
      key: META,
      value: { ...state(), generation: 3, preferences: { 'oa-agent-model': 'newer-settings' } },
    })
    await expect(commit(review)).rejects.toMatchObject({ code: 'recovery.revision_conflict' })
    expect((await traderDb.browserRecords.get(META))?.value).toMatchObject({
      preferences: { 'oa-agent-model': 'newer-settings' },
    })
    expect(
      await traderDb.browserRecords.where('key').startsWith('browser:recovery:copy:').count()
    ).toBe(0)
  })

  it('retains this device identity and remaps imported dataset/native/paper scopes after explicit ownership', async () => {
    const sourcePrincipal = browserPrincipalId(),
      sourceOrigin = browserOrigin()
    await traderDb.practiceSessions.put({
      id: 2,
      portfolioId: 1,
      name: 'Saved paper',
      mode: 'Replay',
      market: 'Forex',
      symbol: 'EURUSD',
      timeframe: '1m',
      status: 'In progress',
      datasetVersionId: 'version_test',
      datasetChecksum: 'a'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    await traderDb.browserRecords.bulkPut([
      {
        key: `datasets:v1:${sourcePrincipal}`,
        value: {
          revision: 1,
          jobs: {},
          receipts: {},
          versions: {
            version_test: {
              version: { id: 'version_test', checksum: 'a'.repeat(64), rowCount: 1, metadata: {} },
              bars: [{}],
            },
          },
        },
      },
      {
        key: `paper:${sourceOrigin}:run:2`,
        value: {
          originId: sourceOrigin,
          runId: 2,
          profileId: 1,
          revision: 3,
          config: {},
          state: {},
          manifest: { id: 'manifest_test', bookId: 'paper:2', ownerId: sourcePrincipal },
          datasetVersionId: 'version_test',
          datasetChecksum: 'a'.repeat(64),
        },
      },
      {
        key: `browser:native:workspaces:oa-trading:${sourcePrincipal}:profile-1`,
        value: { revision: 1, catalog: { workspaces: [] } },
      },
    ])
    const backup = await blobText(await createBrowserBackup())
    localStorage.setItem('chartly.browser.principal.v1', `principal_${'b'.repeat(32)}`)
    localStorage.setItem(ORIGIN_KEY, 'browser_second_device')
    await clearData()
    await seed('Target journal', 7)
    const review = await preview(backup, 7)
    await commit(review)
    expect(browserPrincipalId()).toBe(`principal_${'b'.repeat(32)}`)
    expect(browserOrigin()).toBe('browser_second_device')
    expect(await traderDb.browserRecords.get(`datasets:v1:${sourcePrincipal}`)).toBeUndefined()
    expect(await traderDb.browserRecords.get(`datasets:v1:${browserPrincipalId()}`)).toBeTruthy()
    expect(
      (await traderDb.browserRecords.get('paper:browser_second_device:run:2'))?.value
    ).toMatchObject({
      originId: 'browser_second_device',
      manifest: { ownerId: browserPrincipalId() },
    })
    expect(
      await traderDb.browserRecords.get(
        `browser:native:workspaces:oa-trading:${browserPrincipalId()}:profile-1`
      )
    ).toBeTruthy()
    expect(python).toHaveBeenCalledWith('paper_engine', 'validate_state', [{}, {}])
    expect((await traderDb.portfolios.get(1))?.name).toBe('Original journal')
  })

  it('advances module revisions and rejects pre-restore dataset, native and paper writes', async () => {
    const principal = browserPrincipalId(),
      origin = browserOrigin()
    await traderDb.practiceSessions.put({
      id: 2,
      portfolioId: 1,
      name: 'Saved paper',
      mode: 'Replay',
      market: 'Forex',
      symbol: 'EURUSD',
      timeframe: '1m',
      status: 'In progress',
      datasetVersionId: 'version_test',
      datasetChecksum: 'a'.repeat(64),
      paper: { version: 1, revision: 3, status: 'paused', manifestId: 'manifest_test' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const nativeKey = `browser:native:openalgo-chart-workspaces:oa-trading:${principal}`
    await traderDb.browserRecords.bulkPut([
      {
        key: `datasets:v1:${principal}`,
        value: { revision: 4, versions: {}, jobs: {}, receipts: {} },
      },
      {
        key: nativeKey,
        value: { revision: 4, catalog: { version: 1, revision: 10, workspaces: [] } },
      },
      {
        key: `paper:${origin}:run:2`,
        value: {
          originId: origin,
          runId: 2,
          profileId: 1,
          revision: 3,
          config: {},
          state: {},
          manifest: { id: 'manifest_test', bookId: 'paper:2', ownerId: principal },
          datasetVersionId: 'version_test',
          datasetChecksum: 'a'.repeat(64),
        },
      },
      { key: 'browser:meta-receipt:cached', value: { fingerprint: 'old' } },
      { key: 'browser:meta-receipt-order', value: ['cached'] },
    ])
    const review = await preview(await blobText(await createBrowserBackup()))
    await commit(review)
    expect((await traderDb.browserRecords.get(`datasets:v1:${principal}`))?.value).toMatchObject({
      revision: 5,
    })
    expect((await traderDb.browserRecords.get(nativeKey))?.value).toMatchObject({
      revision: 5,
      catalog: { revision: 11 },
    })
    expect((await traderDb.browserRecords.get(`paper:${origin}:run:2`))?.value).toMatchObject({
      revision: 4,
    })
    expect((await traderDb.practiceSessions.get(2))?.paper?.revision).toBe(4)
    expect(await traderDb.browserRecords.get('browser:meta-receipt:cached')).toBeUndefined()
    expect(await traderDb.browserRecords.get('browser:meta-receipt-order')).toBeUndefined()
    const { browserDatasetResponse } = await import('./datasets')
    expect(
      (
        await browserDatasetResponse('/imports/preview', {
          method: 'POST',
          body: JSON.stringify({ expectedRevision: 4 }),
        })
      ).status
    ).toBe(409)
    const { browserWorkspaceRequest } = await import('./workspace')
    await expect(
      browserWorkspaceRequest('/native/openalgo-chart-workspaces', {
        method: 'PUT',
        body: JSON.stringify({
          requestId: 'stale-native-after-restore',
          namespace: `oa-trading:${principal}`,
          expectedCatalogRevision: 4,
          catalog: { version: 1, revision: 11, workspaces: [] },
        }),
      })
    ).rejects.toMatchObject({ code: 'native.conflict' })
    const { browserPaperRequest } = await import('./paper')
    await expect(
      browserPaperRequest('/action', {
        method: 'POST',
        body: JSON.stringify({
          originId: origin,
          runId: 2,
          requestId: 'stale-paper-after-restore',
          expectedRevision: 3,
          action: 'pause',
          payload: {},
        }),
      })
    ).rejects.toMatchObject({ code: 'paper.revision_conflict' })
  })

  it('rolls every table and recovery copy back if browser storage fails during the atomic replacement', async () => {
    const backup = await blobText(await createBrowserBackup())
    await traderDb.portfolios.update(1, { name: 'Must survive a failed restore' })
    const review = await preview(backup)
    const write = vi
      .spyOn(traderDb.browserRecords, 'bulkPut')
      .mockRejectedValueOnce(new DOMException('Storage quota exceeded', 'QuotaExceededError'))
    await expect(commit(review)).rejects.toMatchObject({ name: 'QuotaExceededError' })
    write.mockRestore()
    expect((await traderDb.portfolios.get(1))?.name).toBe('Must survive a failed restore')
    expect((await traderDb.browserRecords.get(META))?.value).toMatchObject({ revision: 4 })
    expect(
      await traderDb.browserRecords.where('key').startsWith('browser:recovery:copy:').count()
    ).toBe(0)
    expect(
      (await browserRecoveryRequest<{ status: string }>(`/restores/${review.jobId}`)).status
    ).toBe('preview')
    await commit(review)
    expect((await traderDb.portfolios.get(1))?.name).toBe('Original journal')
  })
})
