/** Reviewed, atomic device backups. A restore never uploads records or deletes a database. */
import {
  browserOrigin,
  emptyTraderTables,
  TRADER_TABLES,
  type TraderTables,
} from '@/lib/trader/browserSnapshot'
import { traderDb } from '@/lib/trader/db'
import {
  LocalStorageError,
  type RestorePreview,
  type RestoreReceipt,
} from '@/lib/trader/localStorageClient'
import { runBrowserPython } from './python'
import { browserPrincipalId } from './runtime'

const MAX_BYTES = 64 * 1024 * 1024
const META = 'browser:workspace'
const JOB = 'browser:recovery:job:'
const COPY = 'browser:recovery:copy:'
interface BrowserRecord {
  key: string
  value: unknown
}
interface Payload {
  principalId: string
  originId: string
  tables: TraderTables
  records: BrowserRecord[]
}
interface Archive {
  format: 'chartly-browser-backup'
  version: 1
  createdAt: string
  sha256: string
  payload: Payload
}
interface RestoreJob {
  preview: RestorePreview
  status: 'preview' | 'completed'
  payload: Payload
  targetHash: string
  receipt?: RestoreReceipt
}
type JsonObject = Record<string, unknown>
const object = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value)
function fail(code: string, message: string, status = 400): never {
  throw new LocalStorageError(`recovery.${code}`, message, status)
}
function assertScope(principal: string, origin: string) {
  if (browserPrincipalId() !== principal || browserOrigin() !== origin)
    fail('workspace_changed', 'This device workspace changed. Reopen the recovery review.', 409)
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
    .join(',')}}`
}
async function hash(value: unknown): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)))
  return [...new Uint8Array(result)].map((part) => part.toString(16).padStart(2, '0')).join('')
}
const stores = () => [...TRADER_TABLES.map((name) => traderDb.table(name)), traderDb.browserRecords]
function include(key: string, principal: string, origin: string): boolean {
  return (
    key === META ||
    key === `datasets:v1:${principal}` ||
    key.startsWith('browser:native:') ||
    key.startsWith('browser:journal:') ||
    key.startsWith(`paper:${origin}:run:`)
  )
}
function strip(record: BrowserRecord): BrowserRecord {
  const value = structuredClone(record.value)
  if (record.key.startsWith('datasets:v1:') && object(value)) value.receipts = {}
  return { key: record.key, value }
}
async function captureInside(principal: string, origin: string): Promise<Payload> {
  const tables = emptyTraderTables()
  for (const name of TRADER_TABLES)
    Object.assign(tables, { [name]: await traderDb.table(name).toArray() })
  const records = (await traderDb.browserRecords.toArray())
    .filter((row) => include(row.key, principal, origin))
    .map(strip)
  assertScope(principal, origin)
  return {
    principalId: principal,
    originId: origin,
    tables,
    records: records.sort((a, b) => a.key.localeCompare(b.key)),
  }
}
async function capture(
  principal = browserPrincipalId(),
  origin = browserOrigin()
): Promise<Payload> {
  return traderDb.transaction('r', stores(), () => captureInside(principal, origin))
}
function metadata(payload: Payload): JsonObject {
  const value = payload.records.find((row) => row.key === META)?.value
  return object(value)
    ? value
    : { revision: 0, generation: 0, nativeCatalogs: {}, preferences: {}, attachments: {} }
}
function expected(payload: Payload, revision: unknown) {
  if (!Number.isSafeInteger(revision) || revision !== (metadata(payload).revision ?? 0))
    fail(
      'revision_conflict',
      'This workspace changed. Create a fresh restore review before replacing any records.',
      409
    )
}
function inspectJson(value: unknown, depth = 0, budget = { count: 0 }) {
  if (++budget.count > 2_000_000 || depth > 60)
    fail('invalid_archive', 'This backup exceeds the supported structural limits.', 413)
  if (typeof value === 'number' && !Number.isFinite(value))
    fail('invalid_archive', 'This backup contains invalid numeric values.')
  if (value === null || typeof value !== 'object') return
  for (const [key, entry] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      fail('invalid_archive', 'This backup contains a reserved record key.')
    inspectJson(entry, depth + 1, budget)
  }
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function validatePayload(value: unknown): asserts value is Payload {
  inspectJson(value)
  if (
    !object(value) ||
    Object.keys(value).sort().join(',') !== 'originId,principalId,records,tables' ||
    typeof value.principalId !== 'string' ||
    !/^principal_[a-f0-9]{32}$/.test(value.principalId) ||
    typeof value.originId !== 'string' ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(value.originId) ||
    !object(value.tables) ||
    Object.keys(value.tables).sort().join(',') !== [...TRADER_TABLES].sort().join(',') ||
    !Array.isArray(value.records) ||
    value.records.length > 10000
  )
    fail('invalid_archive', 'This backup is missing its device identity, tables or module records.')
  const tables = value.tables as unknown as TraderTables
  const ids = new Map<string, Set<number>>()
  for (const name of TRADER_TABLES) {
    const rows = tables[name]
    if (!Array.isArray(rows) || rows.length > 100000)
      fail('invalid_archive', 'A backup table exceeds its supported size.', 413)
    const identifiers = new Set<number>()
    for (const row of rows) {
      if (!object(row) || !positive(row.id) || identifiers.has(row.id))
        fail('invalid_archive', 'Backup rows need distinct positive IDs.')
      identifiers.add(row.id)
    }
    ids.set(name, identifiers)
  }
  const link = (
    name: keyof TraderTables,
    field: string,
    target: keyof TraderTables,
    required = false
  ) => {
    for (const row of tables[name]) {
      const id = (row as unknown as JsonObject)[field]
      if (id === undefined || id === null) {
        if (!required) continue
      }
      if (!positive(id) || !ids.get(target)?.has(id))
        fail('invalid_archive', 'This backup contains a broken portfolio or journal link.')
    }
  }
  link('practiceSessions', 'portfolioId', 'portfolios', true)
  link('journalTrades', 'portfolioId', 'portfolios', true)
  link('journalTrades', 'sessionId', 'practiceSessions')
  link('journalTrades', 'accountId', 'brokerAccounts')
  link('dailyMoods', 'portfolioId', 'portfolios', true)
  link('terminals', 'assignedAccountId', 'brokerAccounts')
  link('profileDestinations', 'portfolioId', 'portfolios', true)
  link('profileDestinations', 'accountId', 'brokerAccounts', true)
  link('profileDestinations', 'terminalId', 'terminals')
  for (const trade of tables.journalTrades) {
    const run = trade.sessionId
      ? tables.practiceSessions.find((row) => row.id === trade.sessionId)
      : undefined
    if (run && run.portfolioId !== trade.portfolioId)
      fail('invalid_archive', 'A journal entry links to a run from another portfolio.')
  }
  for (const run of tables.practiceSessions)
    if (typeof run.name !== 'string' || run.name.length > 160)
      fail('invalid_archive', 'A saved run has an invalid name.')
  for (const profile of tables.portfolios)
    if (
      typeof profile.name !== 'string' ||
      profile.name.length > 160 ||
      !['live', 'replay'].includes(profile.kind)
    )
      fail('invalid_archive', 'A saved portfolio has an invalid name or environment.')
  const keys = new Set<string>()
  for (const record of value.records) {
    if (
      !object(record) ||
      Object.keys(record).sort().join(',') !== 'key,value' ||
      typeof record.key !== 'string' ||
      record.key.length > 2000 ||
      keys.has(record.key) ||
      !include(record.key, value.principalId, value.originId) ||
      !object(record.value)
    )
      fail('invalid_archive', 'This backup contains an unsupported or duplicate module record.')
    keys.add(record.key)
    if (record.key === META) {
      if (
        !Number.isSafeInteger(record.value.revision) ||
        Number(record.value.revision) < 0 ||
        !object(record.value.preferences) ||
        !object(record.value.nativeCatalogs) ||
        !object(record.value.attachments)
      )
        fail('invalid_archive', 'This backup has invalid workspace metadata.')
    }
    if (record.key.startsWith(`paper:${value.originId}:run:`)) {
      const paper = record.value
      if (
        !positive(paper.runId) ||
        !ids.get('practiceSessions')?.has(paper.runId) ||
        paper.originId !== value.originId ||
        record.key !== `paper:${value.originId}:run:${paper.runId}` ||
        !object(paper.config) ||
        !object(paper.state)
      )
        fail('invalid_archive', 'This backup has a mismatched paper account.')
    }
  }
}
async function validateModules(payload: Payload) {
  for (const record of payload.records) {
    const value = record.value as JsonObject
    if (record.key.startsWith('datasets:v1:')) {
      if (
        !object(value.versions) ||
        !object(value.jobs) ||
        !Number.isSafeInteger(value.revision) ||
        Number(value.revision) < 0
      )
        fail('invalid_archive', 'This backup has an invalid dataset library.')
      for (const [id, saved] of Object.entries(value.versions)) {
        if (
          !object(saved) ||
          !object(saved.version) ||
          saved.version.id !== id ||
          !Array.isArray(saved.bars)
        )
          fail('invalid_archive', 'This backup has an invalid immutable dataset version.')
        const checked = await runBrowserPython<{ contentHash: string; bars: unknown[] }>(
          'dataset_quality',
          'analyze_bars',
          [saved.bars, saved.version.metadata]
        )
        if (
          checked.contentHash !== saved.version.checksum ||
          checked.bars.length !== saved.version.rowCount
        )
          fail('invalid_archive', 'A dataset in this backup failed its candle checksum validation.')
      }
    }
    if (record.key.startsWith('paper:')) {
      await runBrowserPython('paper_engine', 'validate_state', [value.config, value.state])
      const run = payload.tables.practiceSessions.find((row) => row.id === value.runId)
      if (
        run?.datasetChecksum !== value.datasetChecksum ||
        run?.datasetVersionId !== value.datasetVersionId ||
        value.profileId !== run?.portfolioId ||
        !object(value.manifest) ||
        value.manifest.bookId !== `paper:${run?.id}`
      )
        fail('invalid_archive', 'A saved paper account does not match its run history.')
    }
  }
}
function nextRevision(...values: unknown[]): number {
  if (
    values.some(
      (value) => value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 0)
    )
  )
    fail('invalid_archive', 'A module revision in this backup is invalid.')
  const next = Math.max(0, ...values.map((value) => Number(value ?? 0))) + 1
  if (!Number.isSafeInteger(next))
    fail(
      'revision_limit',
      'This module reached its revision limit. Export your records before a fresh workspace.',
      413
    )
  return next
}
async function advanceModuleRevisions(target: Payload, before: Payload, at: string) {
  const current = new Map(before.records.map((row) => [row.key, row.value]))
  const meta = metadata(target)
  for (const row of target.records) {
    if (!object(row.value)) continue
    const value = row.value,
      previous = current.get(row.key)
    const old = object(previous) ? previous : {}
    if (row.key.startsWith('datasets:v1:')) {
      value.revision = nextRevision(value.revision, old.revision)
      value.receipts = {}
    } else if (row.key.startsWith('browser:native:')) {
      value.revision = nextRevision(value.revision, old.revision)
      value.generation = meta.generation
      if (object(value.catalog)) {
        value.catalog.revision = nextRevision(
          value.catalog.revision,
          object(old.catalog) ? old.catalog.revision : undefined
        )
        const parts = row.key.slice('browser:native:'.length),
          split = parts.indexOf(':')
        if (split > 0 && object(meta.nativeCatalogs)) {
          const kind = parts.slice(0, split),
            namespace = parts.slice(split + 1)
          const catalogs = object(meta.nativeCatalogs[kind])
            ? (meta.nativeCatalogs[kind] as JsonObject)
            : {}
          meta.nativeCatalogs[kind] = { ...catalogs, [namespace]: structuredClone(value.catalog) }
        }
      }
    } else if (row.key.startsWith('paper:')) {
      const revision = nextRevision(value.revision, old.revision)
      row.value = await runBrowserPython<JsonObject>('browser_paper', 'refresh_record', [
        value,
        revision,
        at,
      ])
      const run = target.tables.practiceSessions.find((run) => run.id === value.runId)
      if (run?.paper) run.paper.revision = revision
    }
  }
}
function remap(payload: Payload, principal: string, origin: string): Payload {
  const key = (name: string) =>
    name.replaceAll(payload.principalId, principal).replaceAll(payload.originId, origin)
  const semantic = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(semantic)
    if (!object(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        ['principalId', 'ownerId'].includes(name) && entry === payload.principalId
          ? principal
          : name === 'originId' && entry === payload.originId
            ? origin
            : semantic(entry),
      ])
    )
  }
  const records = payload.records.map((row) => {
    const mapped = { key: key(row.key), value: semantic(row.value) }
    if (row.key === META && object(mapped.value)) {
      mapped.value.preferences = Object.fromEntries(
        Object.entries(mapped.value.preferences as JsonObject).map(([name, entry]) => [
          key(name),
          entry,
        ])
      )
      mapped.value.nativeCatalogs = Object.fromEntries(
        Object.entries(mapped.value.nativeCatalogs as JsonObject).map(([kind, values]) => [
          kind,
          object(values)
            ? Object.fromEntries(Object.entries(values).map(([name, entry]) => [key(name), entry]))
            : values,
        ])
      )
    }
    return mapped
  })
  return {
    principalId: principal,
    originId: origin,
    tables: structuredClone(payload.tables),
    records,
  }
}
export async function createBrowserBackup(): Promise<Blob> {
  const payload = await capture()
  validatePayload(payload)
  const archive: Archive = {
    format: 'chartly-browser-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    sha256: await hash(payload),
    payload,
  }
  assertScope(payload.principalId, payload.originId)
  const encoded = JSON.stringify(archive)
  if (new TextEncoder().encode(encoded).byteLength > MAX_BYTES)
    fail(
      'backup_too_large',
      'This backup exceeds 64 MiB. Export dataset versions separately first.',
      413
    )
  return new Blob([encoded], { type: 'application/json' })
}
async function readFile(file: Blob): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(file, 'UTF-8')
  })
}
async function stage(
  payload: Payload,
  expectedRevision: unknown,
  principal: string,
  origin: string
): Promise<RestorePreview> {
  validatePayload(payload)
  const current = await capture(principal, origin)
  expected(current, expectedRevision)
  await validateModules(payload)
  const targetHash = await hash(current)
  const confirmationHash = await hash({ payload, expectedRevision, targetHash, principal, origin })
  const preview: RestorePreview = {
    jobId: `restore_${crypto.randomUUID().replaceAll('-', '')}`,
    confirmationHash,
    expectedRevision: expectedRevision as number,
    originCount: 1,
    tableCounts: Object.fromEntries(
      TRADER_TABLES.map((name) => [name, payload.tables[name].length])
    ),
    moduleCounts: {
      records: payload.records.length,
      datasets: payload.records
        .filter((row) => row.key.startsWith('datasets:'))
        .reduce(
          (total, row) =>
            total + Object.keys((row.value as { versions: JsonObject }).versions).length,
          0
        ),
      paperAccounts: payload.records.filter((row) => row.key.startsWith('paper:')).length,
    },
    unavailableAttachments: [],
    unverifiedDependencies: [],
    requiresOwnershipConfirmation: true,
  }
  const record: RestoreJob = { preview, status: 'preview', payload, targetHash }
  assertScope(principal, origin)
  await traderDb.transaction('rw', traderDb.browserRecords, async () => {
    if ((await traderDb.browserRecords.where('key').startsWith(JOB).count()) >= 100)
      fail(
        'review_limit',
        'This device retains 100 restore reviews. Export your records before creating a fresh workspace.',
        413
      )
    await traderDb.browserRecords.put({ key: JOB + preview.jobId, value: record })
    assertScope(principal, origin)
  })
  return preview
}
async function commit(
  id: string,
  body: JsonObject,
  principal: string,
  origin: string
): Promise<RestoreReceipt> {
  const saved = (await traderDb.browserRecords.get(JOB + id))?.value as RestoreJob | undefined
  if (!saved)
    fail('review_missing', 'This restore review is unavailable. Choose your backup again.', 404)
  if (
    body.confirmOwner !== true ||
    body.confirmationHash !== saved.preview.confirmationHash ||
    body.expectedRevision !== saved.preview.expectedRevision
  )
    fail(
      'confirmation_required',
      'Confirm ownership and the exact reviewed backup before restoring.',
      409
    )
  validatePayload(saved.payload)
  const confirmation = await hash({
    payload: saved.payload,
    expectedRevision: saved.preview.expectedRevision,
    targetHash: saved.targetHash,
    principal,
    origin,
  })
  if (confirmation !== saved.preview.confirmationHash)
    fail('review_changed', 'The staged backup changed. Create a fresh restore review.', 409)
  if (saved.status === 'completed' && saved.receipt) return structuredClone(saved.receipt)
  const before = await capture(principal, origin)
  expected(before, body.expectedRevision)
  if ((await hash(before)) !== saved.targetHash)
    fail(
      'revision_conflict',
      'Workspace, chart settings or saved history changed after this review. Create a fresh restore preview.',
      409
    )
  const fingerprint = canonical(before),
    target = remap(saved.payload, principal, origin)
  const targetMeta = metadata(target)
  targetMeta.revision = Number(metadata(before).revision ?? 0) + 1
  targetMeta.generation = Number(metadata(before).generation ?? 0) + 1
  const existingMeta = target.records.find((row) => row.key === META)
  if (existingMeta) existingMeta.value = targetMeta
  else target.records.push({ key: META, value: targetMeta })
  await advanceModuleRevisions(target, before, new Date().toISOString())
  const copyId = `copy_${crypto.randomUUID().replaceAll('-', '')}`
  const result: RestoreReceipt = {
    status: 'completed',
    originId: origin,
    revision: Number(targetMeta.revision),
    recoveryCopyId: copyId,
    activated: true,
  }
  assertScope(principal, origin)
  return traderDb.transaction('rw', stores(), async () => {
    const latest = (await traderDb.browserRecords.get(JOB + id))?.value as RestoreJob | undefined
    if (!latest || latest.preview.confirmationHash !== saved.preview.confirmationHash)
      fail('review_changed', 'This restore review changed. Reopen it before confirming.', 409)
    if (latest.status === 'completed' && latest.receipt) return latest.receipt
    if (canonical(await captureInside(principal, origin)) !== fingerprint)
      fail('revision_conflict', 'Another tab saved first. Create a fresh restore preview.', 409)
    if ((await traderDb.browserRecords.where('key').startsWith(COPY).count()) >= 25)
      fail(
        'copy_limit',
        'This device retains 25 recovery copies. Export records before a fresh workspace; no copy was removed.',
        413
      )
    // All writes below commit together. An interrupted or failed transaction preserves the old state.
    await traderDb.browserRecords.put({ key: COPY + copyId, value: before })
    for (const name of TRADER_TABLES) {
      await traderDb.table(name).clear()
      await traderDb.table(name).bulkPut(target.tables[name])
    }
    const replaced = (await traderDb.browserRecords.toArray()).filter(
      (row) =>
        include(row.key, principal, origin) ||
        row.key.startsWith('browser:receipt:') ||
        row.key.startsWith('browser:meta-receipt:') ||
        row.key === 'browser:receipt-order' ||
        row.key === 'browser:meta-receipt-order'
    )
    await traderDb.browserRecords.bulkDelete(replaced.map((row) => row.key))
    await traderDb.browserRecords.bulkPut(target.records)
    await traderDb.browserRecords.put({
      key: JOB + id,
      value: { ...latest, status: 'completed', receipt: result },
    })
    assertScope(principal, origin)
    return result
  })
}
export async function browserRecoveryRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const principal = browserPrincipalId(),
    origin = browserOrigin()
  init.signal?.throwIfAborted()
  const route = new URL(path, 'https://recovery.invalid').pathname
  const method = (init.method ?? 'GET').toUpperCase()
  if (route === '/recovery/status' && method === 'GET') {
    const jobs = (await traderDb.browserRecords.where('key').startsWith(JOB).toArray()).map(
      (row) => row.value as RestoreJob
    )
    assertScope(principal, origin)
    return {
      restores: jobs
        .slice(-20)
        .reverse()
        .map((row) => ({
          ...row.preview,
          status: row.status,
          ...(row.receipt ? { receipt: row.receipt } : {}),
        })),
      migrations: [],
    } as T
  }
  if (route === '/restores/preview' && method === 'POST') {
    if (!(init.body instanceof FormData))
      fail('invalid_upload', 'Choose a Chartly browser backup file.')
    const form = init.body as FormData,
      file = form.get('file')
    if (!(file instanceof Blob) || !file.size || file.size > MAX_BYTES)
      fail('invalid_upload', 'Choose a nonempty Chartly browser backup of at most 64 MiB.', 413)
    let archive: Archive
    try {
      archive = JSON.parse(await readFile(file))
    } catch {
      return fail('invalid_archive', 'This file is not a readable Chartly browser JSON backup.')
    }
    if (
      !object(archive) ||
      archive.format !== 'chartly-browser-backup' ||
      archive.version !== 1 ||
      typeof archive.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(archive.sha256)
    )
      fail(
        'invalid_archive',
        'Choose the full browser backup exported by Chartly. Dataset ZIPs are restored in Data Library.'
      )
    validatePayload(archive.payload)
    if ((await hash(archive.payload)) !== archive.sha256)
      fail(
        'checksum_mismatch',
        'This backup failed its SHA-256 integrity check. No records were changed.'
      )
    init.signal?.throwIfAborted()
    return (await stage(
      archive.payload,
      Number(form.get('expectedRevision')),
      principal,
      origin
    )) as T
  }
  const match = /^\/restores\/(?:copies\/([^/]+)\/preview|([^/]+)(?:\/(commit))?)$/.exec(route)
  if (match) {
    const body = init.body ? (JSON.parse(String(init.body)) as JsonObject) : {}
    if (match[1] && method === 'POST') {
      const copy = (await traderDb.browserRecords.get(COPY + decodeURIComponent(match[1])))
        ?.value as Payload | undefined
      if (!copy) fail('copy_missing', 'This recovery copy is unavailable.', 404)
      return (await stage(copy!, body.expectedRevision, principal, origin)) as T
    }
    const id = decodeURIComponent(match[2] ?? '')
    if (method === 'POST' && match[3] === 'commit')
      return (await commit(id, body, principal, origin)) as T
    if (method === 'GET' && !match[3]) {
      const saved = (await traderDb.browserRecords.get(JOB + id))?.value as RestoreJob | undefined
      if (!saved) fail('review_missing', 'This restore review is unavailable.', 404)
      assertScope(principal, origin)
      return {
        ...saved!.preview,
        status: saved!.status,
        ...(saved!.receipt ? { receipt: saved!.receipt } : {}),
      } as T
    }
  }
  return fail('not_found', 'This recovery operation is unavailable.', 404)
}
