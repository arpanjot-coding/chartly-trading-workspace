import { browserOrigin, emptyTraderTables, TRADER_TABLES } from '@/lib/trader/browserSnapshot'
import { traderDb } from '@/lib/trader/db'
import type { JournalBookSummary, WorkspaceState } from '@/lib/trader/localStorageClient'
import { LocalStorageError } from '@/lib/trader/localStorageClient'
import { browserPrincipalId } from './runtime'

type Projection<T> = { result: T; records?: Record<string, unknown> }
const META = 'browser:workspace'
interface Metadata {
  revision: number
  generation?: number
  nativeCatalogs: NonNullable<WorkspaceState['nativeCatalogs']>
  preferences: Record<string, string>
  attachments: NonNullable<WorkspaceState['attachments']>
}
const stores = () => [...TRADER_TABLES.map((name) => traderDb.table(name)), traderDb.browserRecords]
const error = (code: string, message: string, status = 409) =>
  new LocalStorageError(code, message, status)

function books(state: WorkspaceState) {
  const result: JournalBookSummary[] = state.tables.portfolios.map((profile) => ({
    id: `manual:${profile.id}`,
    name: `${profile.name} · Manual book`,
    kind: 'manual',
    profileId: profile.id,
  }))
  for (const run of state.tables.practiceSessions)
    result.push({
      id: `paper:${run.id}`,
      name: `${run.name} · Paper book`,
      kind: 'paper',
      profileId: run.portfolioId,
      sessionId: run.id,
    })
  state.books = result
  state.bookAssignments = Object.fromEntries(
    state.tables.journalTrades.map((trade) => [
      String(trade.id),
      trade.journalBookId ??
        (trade.sessionId ? `paper:${trade.sessionId}` : `manual:${trade.portfolioId}`),
    ])
  )
  return state
}

async function readInside(): Promise<WorkspaceState> {
  const tables = emptyTraderTables()
  for (const name of TRADER_TABLES) {
    // The fixed registry is the same registry used by browser snapshot export.
    Object.assign(tables, { [name]: await traderDb.table(name).toArray() })
  }
  const meta = (await traderDb.browserRecords.get(META))?.value as Metadata | undefined
  return books({
    originId: browserOrigin(),
    revision: meta?.revision ?? 0,
    generation: meta?.generation ?? 0,
    active: true,
    tables,
    nativeCatalogs: meta?.nativeCatalogs ?? {},
    preferences: meta?.preferences ?? {},
    attachments: meta?.attachments ?? {},
    datasetManifests: [],
  })
}

export async function readBrowserWorkspace(): Promise<WorkspaceState> {
  await traderDb.transaction('rw', traderDb.portfolios, async () => {
    if (await traderDb.portfolios.count()) return
    const at = new Date().toISOString()
    await traderDb.portfolios.add({
      name: 'Personal Portfolio',
      kind: 'live',
      currency: 'USD',
      startingBalance: 0,
      strategyTags: [],
      emotionTrackingEnabled: false,
      createdAt: at,
      updatedAt: at,
      defaultSymbol: 'BTC-USD',
      defaultTimeframe: '1m',
      chartSource: {
        kind: 'live-feed',
        providerId: 'coinbase',
        providerName: 'Coinbase',
        symbol: 'BTC-USD',
        exchange: 'COINBASE',
        interval: '1m',
      },
      liveSetup: {
        version: 1,
        account: { mode: 'journal-only' },
        chartData: {
          mode: 'live-feed',
          providerId: 'coinbase',
          providerName: 'Coinbase',
          symbol: 'BTC-USD',
          interval: '1m',
        },
      },
    })
  })
  return traderDb.transaction('r', stores(), readInside)
}

function stable(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
    .join(',')}}`
}

async function signature(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stable(value))
  if (bytes.byteLength > 64 * 1024 * 1024)
    throw error(
      'browser.request_too_large',
      'Export a backup and reduce this save to less than 64 MiB.',
      413
    )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Compute outside IDB; compare-and-commit all records plus receipt in one real transaction. */
export async function mutateBrowserWorkspace<T>(
  expectedRevision: number,
  requestId: string,
  requestBody: unknown,
  project: (workspace: WorkspaceState) => Promise<Projection<T>>
): Promise<T> {
  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    typeof requestId !== 'string' ||
    !/^[A-Za-z0-9_:-]{1,160}$/.test(requestId)
  )
    throw error('browser.invalid_request', 'This save has an invalid revision or request ID.', 400)
  const receiptKey = `browser:receipt:${requestId}`
  const fingerprint = await signature(requestBody)
  const retained = async () => {
    const saved = (await traderDb.browserRecords.get(receiptKey))?.value as
      | { fingerprint: string; result: T }
      | undefined
    if (saved && saved.fingerprint !== fingerprint)
      throw error(
        'browser.request_conflict',
        'This request ID belongs to another save. Reload and review.'
      )
    return saved
  }
  const previous = await retained()
  if (previous) return refreshReceipt(previous.result, await readBrowserWorkspace())
  const state = await readBrowserWorkspace()
  if (state.revision !== expectedRevision)
    throw error(
      'storage.conflict',
      'Another tab changed this workspace. Reload and review your retained draft.'
    )
  state.revision++
  const projection = await project(state)
  books(state)
  return traderDb.transaction('rw', stores(), async () => {
    const receipt = await retained()
    if (receipt) return refreshReceipt(receipt.result, await readInside())
    const meta = (await traderDb.browserRecords.get(META))?.value as Metadata | undefined
    if ((meta?.revision ?? 0) !== expectedRevision)
      throw error(
        'storage.conflict',
        'Another tab saved first. Reload and review your retained draft.'
      )
    state.nativeCatalogs = meta?.nativeCatalogs ?? state.nativeCatalogs
    state.preferences = meta?.preferences ?? state.preferences
    state.generation = (meta?.generation ?? 0) + 1
    for (const name of TRADER_TABLES) {
      const table = traderDb.table(name)
      await table.clear()
      await table.bulkPut(state.tables[name])
    }
    await traderDb.browserRecords.put({
      key: META,
      value: {
        revision: state.revision,
        generation: state.generation,
        nativeCatalogs: state.nativeCatalogs,
        preferences: state.preferences,
        attachments: state.attachments,
      },
    })
    for (const [key, value] of Object.entries(projection.records ?? {})) {
      if (key === META || key.startsWith('browser:receipt:'))
        throw new Error('Invalid record namespace')
      await traderDb.browserRecords.put({ key, value })
    }
    await traderDb.browserRecords.put({
      key: receiptKey,
      value: { fingerprint, result: compactReceipt(projection.result) },
    })
    const order = ((await traderDb.browserRecords.get('browser:receipt-order'))?.value ??
      []) as string[]
    order.push(receiptKey)
    if (order.length > 512)
      await traderDb.browserRecords.bulkDelete(order.splice(0, order.length - 512))
    await traderDb.browserRecords.put({ key: 'browser:receipt-order', value: order })
    return projection.result
  })
}

function refreshReceipt<T>(result: T, current: WorkspaceState): T {
  if (result && typeof result === 'object') {
    if ('browserWorkspaceReceipt' in result) return current as T
    if ('tables' in result && 'originId' in result) return current as T
    if ('workspace' in result) return { ...result, workspace: current }
  }
  return structuredClone(result)
}

function compactReceipt<T>(result: T): unknown {
  if (result && typeof result === 'object') {
    if ('tables' in result && 'originId' in result) return { browserWorkspaceReceipt: true }
    if ('workspace' in result) return { ...result, workspace: null }
  }
  return result
}

async function metadataMutation<T>(
  requestId: string,
  body: unknown,
  change: (
    meta: Metadata
  ) => Promise<{ result: T; records?: Record<string, unknown>; receiptRecord?: string }>
) {
  const key = `browser:meta-receipt:${requestId}`
  const fingerprint = await signature(body)
  return traderDb.transaction('rw', traderDb.browserRecords, async () => {
    const saved = (await traderDb.browserRecords.get(key))?.value as
      | { fingerprint: string; result: T; recordKey?: string }
      | undefined
    if (saved) {
      if (saved.fingerprint !== fingerprint)
        throw error('browser.request_conflict', 'This request belongs to another save.')
      return saved.recordKey
        ? ((await traderDb.browserRecords.get(saved.recordKey))!.value as T)
        : saved.result
    }
    const meta = ((await traderDb.browserRecords.get(META))?.value ?? {
      revision: 0,
      nativeCatalogs: {},
      preferences: {},
      attachments: {},
    }) as Metadata
    meta.generation = (meta.generation ?? 0) + 1
    const projection = await change(meta)
    await traderDb.browserRecords.put({ key: META, value: meta })
    for (const [recordKey, value] of Object.entries(projection.records ?? {}))
      await traderDb.browserRecords.put({ key: recordKey, value })
    await traderDb.browserRecords.put({
      key,
      value: {
        fingerprint,
        result: projection.receiptRecord ? null : projection.result,
        recordKey: projection.receiptRecord,
      },
    })
    const order = ((await traderDb.browserRecords.get('browser:meta-receipt-order'))?.value ??
      []) as string[]
    order.push(key)
    if (order.length > 128)
      await traderDb.browserRecords.bulkDelete(order.splice(0, order.length - 128))
    await traderDb.browserRecords.put({ key: 'browser:meta-receipt-order', value: order })
    return projection.result
  })
}

export async function browserWorkspaceRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = new URL(path || '/', 'https://workspace.invalid')
  if (url.pathname.startsWith('/restores') || url.pathname === '/recovery/status') {
    const { browserRecoveryRequest } = await import('./recovery')
    return browserRecoveryRequest<T>(path, init)
  }
  const method = (init.method ?? 'GET').toUpperCase()
  const payload = typeof init.body === 'string' ? JSON.parse(init.body) : {}
  const state = await readBrowserWorkspace()
  const context = () => ({
    authenticated: true,
    setupRequired: false,
    principalId: browserPrincipalId(),
    activeOriginId: state.originId,
    workspaces: [{ originId: state.originId, revision: state.revision, name: 'This device' }],
    revision: state.revision,
  })
  const requested = url.searchParams.get('originId') ?? payload.originId
  if (requested && requested !== state.originId)
    throw error(
      'workspace.not_found',
      'This workspace belongs to another browser. Import a backup to use it here.',
      404
    )
  if (
    url.pathname === '/context' ||
    url.pathname === '/setup' ||
    url.pathname === '/context/active'
  )
    return context() as T
  if (url.pathname === '/workspace' && method === 'GET') return state as T
  if (url.pathname === '/workspace' && method === 'PUT') {
    return mutateBrowserWorkspace(
      payload.expectedRevision,
      payload.requestId,
      payload,
      async (next) => {
        for (const name of TRADER_TABLES)
          if (!Array.isArray(payload.tables?.[name]))
            throw error('workspace.invalid_tables', 'The workspace save is incomplete.', 400)
        next.tables = payload.tables
        return { result: next as T }
      }
    )
  }
  if (url.pathname === '/preferences') {
    return metadataMutation(payload.requestId, payload, async (next) => {
      for (const [key, previous] of Object.entries(payload.expectedPreferences ?? {}))
        if (next.preferences?.[key] !== previous)
          throw error(
            'preferences.conflict',
            'Chart settings changed in another tab. Reload before saving.'
          )
      next.preferences = { ...next.preferences, ...payload.preferences }
      return { result: { generation: next.generation } as T }
    })
  }
  if (url.pathname.startsWith('/native/')) {
    const kind = url.pathname.slice('/native/'.length)
    const namespace = url.searchParams.get('namespace') ?? payload.namespace
    const key = `browser:native:${kind}:${namespace}`
    if (method === 'GET') {
      const record = (await traderDb.browserRecords.get(key))?.value as
        | { catalog: unknown; revision: number }
        | undefined
      return { catalog: record?.catalog ?? null, revision: record?.revision ?? 0 } as T
    }
    return metadataMutation(payload.requestId, payload, async (next) => {
      const record = (await traderDb.browserRecords.get(key))?.value as
        | { catalog: unknown; revision: number }
        | undefined
      if ((record?.revision ?? 0) !== payload.expectedCatalogRevision)
        throw error(
          'native.conflict',
          'This chart layout changed in another tab. Reload before saving.'
        )
      const value = {
        catalog: payload.catalog,
        revision: (record?.revision ?? 0) + 1,
        generation: next.generation,
      }
      next.nativeCatalogs = {
        ...next.nativeCatalogs,
        [kind]: {
          ...next.nativeCatalogs?.[kind],
          [namespace]: payload.catalog,
        },
      }
      return { result: value as T, records: { [key]: value }, receiptRecord: key }
    })
  }
  throw error(
    'browser.local_engine_required',
    'This operation needs the optional local engine. No data was uploaded or changed.',
    501
  )
}
