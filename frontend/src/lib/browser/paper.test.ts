import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatasetVersion } from '@/api/dataLibrary'
import { dataLibrary } from '@/api/dataLibrary'
import { traderDb } from '@/lib/trader/db'
import { paperFixture } from '@/lib/trader/paper.fixture'
import { paperClient } from '@/lib/trader/paperClient'
import { browserPaperRequest } from './paper'
import { runBrowserPython } from './python'
import { mutateBrowserWorkspace, readBrowserWorkspace } from './workspace'

vi.mock('@/api/dataLibrary', () => ({ dataLibrary: { version: vi.fn(), bars: vi.fn() } }))
vi.mock('./runtime', () => ({
  isBrowserRuntime: () => true,
  browserPrincipalId: () => `principal_${'1'.repeat(32)}`,
}))
vi.mock('./python', () => ({ runBrowserPython: vi.fn() }))

const at = '2026-11-29T10:00:00.000Z'
const config = paperFixture().config
const version = {
  id: 'dataset_one',
  checksum: 'a'.repeat(64),
  rowCount: 3,
  metadata: { symbol: 'EXAMPLE', exchange: 'LOCAL', interval: '1m', currency: 'USD' },
} as DatasetVersion

async function initialize() {
  const state = await readBrowserWorkspace()
  await traderDb.practiceSessions.put({
    id: 1,
    portfolioId: state.tables.portfolios[0].id!,
    name: 'Paper account',
    mode: 'Replay',
    market: 'Stocks',
    symbol: 'EXAMPLE',
    timeframe: '1m',
    dataSource: 'Owned CSV',
    datasetVersionId: version.id,
    datasetChecksum: version.checksum,
    status: 'Draft',
    startingBalance: 10000,
    currency: 'USD',
    notes: '',
    createdAt: at,
    updatedAt: at,
  })
  return state.originId
}
function prepare(originId: string) {
  return {
    originId,
    runId: 1,
    expectedRevision: 0,
    requestId: 'prepare_request',
    action: 'prepare' as const,
    payload: config as unknown as Record<string, unknown>,
  }
}
function stubPython() {
  vi.mocked(runBrowserPython).mockImplementation(async (_module, action, args) => {
    if (action === 'prepare_record') {
      const run = args[0] as { id: number; portfolioId: number }
      return {
        runId: run.id,
        profileId: run.portfolioId,
        originId: args[5],
        revision: 1,
        status: 'ready',
        datasetVersionId: version.id,
        datasetChecksum: version.checksum,
        config: structuredClone(args[4]),
        manifest: { id: 'manifest_one', bookId: `paper:${run.id}`, ownerId: args[6] },
        window: { from: 1000, to: 1120, count: 3 },
        state: { cursor: -1, asOf: 1000, ledger: [] },
      }
    }
    if (action === 'project_trades') return structuredClone(args[1])
    if (action === 'public_session')
      return {
        ...structuredClone(args[0] as object),
        cursorIndex: -1,
        asOf: 1000,
        cash: '10000',
        equity: '10000',
        orders: [],
        positions: [],
        bookId: 'paper:1',
      }
    throw new Error(`Unexpected Python call ${action}`)
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  localStorage.clear()
  await traderDb.transaction('rw', traderDb.tables, async () => {
    for (const table of traderDb.tables) await table.clear()
  })
  vi.mocked(dataLibrary.version).mockResolvedValue(structuredClone(version))
  vi.mocked(dataLibrary.bars).mockResolvedValue({
    versionId: version.id,
    checksum: version.checksum,
    bars: [],
  })
  stubPython()
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Private paper data must stay in this browser')
    })
  )
})

describe('private browser paper transport with real IndexedDB transactions', () => {
  it('opens an unprepared run without cloud calls or a Python download', async () => {
    const origin = await initialize()
    expect(await paperClient.session(origin, 1)).toEqual({ session: null })
    expect(runBrowserPython).not.toHaveBeenCalled()
    expect(dataLibrary.version).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('atomically prepares the owned account, and retries the exact receipt once', async () => {
    const origin = await initialize()
    const request = prepare(origin)
    const first = await paperClient.action(request)
    expect(first.workspace?.revision).toBe(1)
    expect(first.session).toMatchObject({
      runId: 1,
      revision: 1,
      status: 'ready',
      bookId: 'paper:1',
    })
    expect(await traderDb.practiceSessions.get(1)).toMatchObject({
      status: 'Ready',
      paper: { revision: 1, manifestId: 'manifest_one' },
    })
    expect(await traderDb.browserRecords.get(`paper:${origin}:run:1`)).toBeDefined()
    const calls = vi
      .mocked(runBrowserPython)
      .mock.calls.filter((call) => call[1] === 'prepare_record').length
    const retry = await paperClient.action(request)
    expect(retry.session?.runId).toBe(first.session?.runId)
    expect((await readBrowserWorkspace()).revision).toBe(1)
    expect(
      vi.mocked(runBrowserPython).mock.calls.filter((call) => call[1] === 'prepare_record').length
    ).toBe(calls)
    const receipt = (await traderDb.browserRecords.get('browser:receipt:prepare_request'))?.value
    expect(JSON.stringify(receipt).length).toBeLessThan(2500)
    expect(receipt).toMatchObject({ result: { receipt: { resultRunId: 1, revision: 1 } } })
    expect(receipt).not.toHaveProperty('result.workspace')
    expect(receipt).not.toHaveProperty('result.session')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects changed request payload and stale paper revision without changing saved data', async () => {
    const origin = await initialize()
    const request = prepare(origin)
    await paperClient.action(request)
    await expect(
      paperClient.action({ ...request, payload: { ...request.payload, startingCash: '20000' } })
    ).rejects.toMatchObject({ code: 'browser.request_conflict' })
    await expect(
      paperClient.action({ ...request, requestId: 'stale_request', action: 'start', payload: {} })
    ).rejects.toMatchObject({ code: 'paper.revision_conflict' })
    expect((await readBrowserWorkspace()).revision).toBe(1)
  })

  it('retains the Draft and commits nothing when the exact Python engine refuses preparation', async () => {
    const origin = await initialize()
    vi.mocked(runBrowserPython).mockRejectedValueOnce(
      Object.assign(new Error('Invalid quantity step'), { code: 'paper.invalid_config' })
    )
    await expect(paperClient.action(prepare(origin))).rejects.toMatchObject({
      code: 'paper.invalid_config',
    })
    expect((await readBrowserWorkspace()).revision).toBe(0)
    expect(await traderDb.practiceSessions.get(1)).toMatchObject({ status: 'Draft' })
    expect(await traderDb.browserRecords.get(`paper:${origin}:run:1`)).toBeUndefined()
    expect(await traderDb.browserRecords.get('browser:receipt:prepare_request')).toBeUndefined()
  })

  it('refuses mismatched history before computing or saving a paper account', async () => {
    const origin = await initialize()
    vi.mocked(dataLibrary.bars).mockResolvedValueOnce({
      versionId: version.id,
      checksum: 'b'.repeat(64),
      bars: [],
    })
    await expect(paperClient.action(prepare(origin))).rejects.toMatchObject({
      code: 'paper.source_mismatch',
    })
    expect(runBrowserPython).not.toHaveBeenCalled()
    expect((await readBrowserWorkspace()).revision).toBe(0)
  })

  it('allows another tab to save during Python computation and rejects the losing prepare atomically', async () => {
    const origin = await initialize()
    const standard = vi.mocked(runBrowserPython).getMockImplementation()!
    let release!: () => void
    let started!: () => void
    const computing = new Promise<void>((resolve) => {
      started = resolve
    })
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.mocked(runBrowserPython).mockImplementation(async (module, action, args) => {
      if (action === 'prepare_record') {
        started()
        await hold
      }
      return standard(module, action, args)
    })
    const losing = paperClient.action(prepare(origin))
    await computing
    const state = await readBrowserWorkspace()
    await mutateBrowserWorkspace(state.revision, 'winning_tab_request', {}, async (workspace) => {
      workspace.tables.practiceSessions[0].name = 'Saved in the other tab'
      return { result: null }
    })
    release()
    await expect(losing).rejects.toMatchObject({ code: 'storage.conflict' })
    expect(await traderDb.practiceSessions.get(1)).toMatchObject({
      status: 'Draft',
      name: 'Saved in the other tab',
    })
    expect(await traderDb.browserRecords.get(`paper:${origin}:run:1`)).toBeUndefined()
  })

  it('rejects another workspace and an aborted request before any private operation', async () => {
    const origin = await initialize()
    await expect(paperClient.session(`${origin}_other`, 1)).rejects.toMatchObject({
      code: 'paper.workspace_changed',
    })
    const controller = new AbortController()
    controller.abort()
    await expect(
      browserPaperRequest('/action', {
        method: 'POST',
        body: JSON.stringify(prepare(origin)),
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(runBrowserPython).not.toHaveBeenCalled()
  })
})
