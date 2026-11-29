/** Private browser history library. No CSV, candle or journal data leaves this device. */
import type {
  DatasetBar,
  DatasetCatalog,
  DatasetContext,
  DatasetMapping,
  DatasetPreview,
  DatasetVersion,
} from '@/api/dataLibrary'
import { traderDb } from '@/lib/trader/db'
import { runBrowserPython } from './python'
import { browserPrincipalId } from './runtime'

export interface BrowserDatasetBar extends DatasetBar {
  time: string
  openInterest: string | null
}
interface Analysis {
  bars: BrowserDatasetBar[]
  contentHash: string
  quality: Record<string, unknown>
  coverage: unknown
  counts: Record<string, number>
  canCommit: boolean
}
interface Preview extends Analysis {
  context: DatasetContext
  mapping: DatasetMapping
  sourceHash: string
  rows: Record<string, unknown>[]
  rowsTruncated?: boolean
}
interface ImportJob {
  id: string
  kind: 'history-import' | 'bundle-import'
  status: 'staged' | 'completed'
  createdAt: string
  expectedRevision: number
  context: DatasetContext
  mapping: DatasetMapping
  csvText: string
  preview: Preview
  baseVersionId?: string
  versionId?: string
  restoredVersionId?: string
  restoredDatasetId?: string
}
interface StoredVersion {
  version: DatasetVersion
  bars: BrowserDatasetBar[]
  mapping: DatasetMapping
  source: string
}
interface Library {
  revision: number
  versions: Record<string, StoredVersion>
  jobs: Record<string, ImportJob>
  receipts: Record<string, { input: string; result: unknown }>
}
class BrowserDatasetError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
const fail = (code: string, message: string, status = 400): never => {
  throw new BrowserDatasetError(code, message, status)
}
const recordKey = (principal = browserPrincipalId()) => `datasets:v1:${principal}`
function assertScope(principal: string) {
  if (browserPrincipalId() !== principal)
    fail('auth.changed', 'This browser workspace changed. Reopen Data Library.', 401)
}
const fresh = (): Library => ({ revision: 0, versions: {}, jobs: {}, receipts: {} })
async function read(principal = browserPrincipalId()): Promise<Library> {
  const result =
    ((await traderDb.browserRecords.get(recordKey(principal)))?.value as Library | undefined) ??
    fresh()
  assertScope(principal)
  return result
}
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
async function hash(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer)
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, '0')).join('')
}
const revision = (library: Library, expected: unknown) => {
  if (!Number.isSafeInteger(expected) || expected !== library.revision)
    fail(
      'dataset.revision_conflict',
      'History changed in another tab. Refresh and review your retained input.',
      409
    )
}
const catalog = (library: Library, offset = 0): DatasetCatalog => {
  const versions = Object.values(library.versions)
    .map((item) => item.version)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  return {
    principalId: browserPrincipalId(),
    revision: library.revision,
    versions: structuredClone(versions.slice(offset, offset + 100)),
    jobs: Object.values(library.jobs)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map(({ id, kind, status, createdAt, expectedRevision, context, versionId }) => ({
        id,
        kind,
        status,
        createdAt,
        expectedRevision,
        context,
        versionId,
      })),
    nextOffset: offset + 100 < versions.length ? offset + 100 : null,
    capabilities: {
      browserLocal: true,
      nativeBarsOnly: true,
      permanentPurge: false,
      providerDownloads: false,
      workspaceZipContainsCandles: false,
      downloads: {
        available: false,
        reason:
          'Import CSV history on this device. Account-bound provider downloads require your optional local connector.',
      },
    },
  }
}
function version(library: Library, id: string): StoredVersion {
  return Object.hasOwn(library.versions, id)
    ? library.versions[id]
    : fail('dataset.version_not_found', 'This saved history is unavailable on this browser.', 404)
}
function job(library: Library, id: string): ImportJob {
  return Object.hasOwn(library.jobs, id)
    ? library.jobs[id]
    : fail('dataset.record_not_found', 'This import review is unavailable on this browser.', 404)
}
const publicJob = (value: ImportJob): DatasetPreview =>
  structuredClone({ ...value, preview: { ...value.preview } })
function requestId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,159}$/.test(value))
    fail('dataset.invalid_request', 'Use a valid request identifier.')
  return value as string
}
async function mutate<T>(
  callback: (library: Library) => T,
  principal = browserPrincipalId()
): Promise<T> {
  assertScope(principal)
  return traderDb.transaction('rw', traderDb.browserRecords, async () => {
    const library = await read(principal)
    const result = callback(library)
    assertScope(principal)
    await traderDb.browserRecords.put({ key: recordKey(principal), value: library })
    assertScope(principal)
    return result
  })
}
function receipt(library: Library, id: string, input: string): unknown {
  const previous = Object.hasOwn(library.receipts, id) ? library.receipts[id] : undefined
  if (previous && previous.input !== input)
    fail(
      'request.idempotency_conflict',
      'This request identifier was already used for a different decision.',
      409
    )
  return previous?.result
}
function retain(library: Library, id: string, input: string, result: unknown) {
  if (Object.keys(library.receipts).length >= 10000)
    fail(
      'dataset.receipt_budget',
      'Export your history before starting a new browser workspace.',
      413
    )
  library.receipts[id] = { input, result: structuredClone(result) }
}
function keepJob(library: Library, value: ImportJob) {
  if (Object.keys(library.jobs).length >= 1000)
    fail(
      'dataset.import_budget',
      'This browser retains 1,000 import reviews. Export history before creating a new browser workspace.',
      413
    )
  library.jobs[value.id] = value
}
export async function readBrowserDatasetVersion(id: string): Promise<StoredVersion> {
  return structuredClone(version(await read(), id))
}
async function previewImport(body: Record<string, unknown>, signal?: AbortSignal) {
  const principal = browserPrincipalId(),
    before = await read(principal)
  revision(before, body.expectedRevision)
  if (typeof body.csvText !== 'string') fail('csv.invalid', 'Choose UTF-8 CSV history.')
  if (new TextEncoder().encode(body.csvText as string).byteLength > 8 * 1024 * 1024)
    fail('csv.byte_budget', 'CSV exceeds the 8 MiB limit.', 413)
  const baseId =
    typeof body.baseVersionId === 'string' && body.baseVersionId ? body.baseVersionId : undefined
  const base = baseId ? version(before, baseId) : undefined
  const preview = await runBrowserPython<Preview>('dataset_quality', 'normalize_history', [
    body.csvText,
    body.mapping,
    body.context,
    base?.bars ?? [],
  ])
  signal?.throwIfAborted()
  if (base && canonical(base.version.metadata) !== canonical(preview.context))
    fail(
      'dataset.context_mismatch',
      'Choose history with the same declared instrument, calendar and price basis as the base version.',
      409
    )
  const value: ImportJob = {
    id: `import_${crypto.randomUUID().replaceAll('-', '')}`,
    kind: 'history-import',
    status: 'staged',
    createdAt: new Date().toISOString(),
    expectedRevision: before.revision,
    context: preview.context,
    mapping: preview.mapping,
    csvText: body.csvText as string,
    preview,
    ...(baseId ? { baseVersionId: baseId } : {}),
  }
  return mutate((library) => {
    revision(library, before.revision)
    keepJob(library, value)
    return publicJob(value)
  }, principal)
}
async function commitImport(id: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const principal = browserPrincipalId()
  const identifier = requestId(body.requestId)
  const input = await hash(canonical({ operation: 'commit', id, body }))
  const before = await read(principal)
  const previous = receipt(before, identifier, input)
  if (previous) return previous
  revision(before, body.expectedRevision)
  const staged = job(before, id)
  if (staged.status === 'completed')
    return { version: version(before, staged.versionId!).version, catalog: catalog(before) }
  if (staged.expectedRevision !== before.revision)
    fail(
      'dataset.revision_conflict',
      'This review is stale. Re-review it against the current history.',
      409
    )
  if (!staged.preview.canCommit)
    fail('dataset.import_has_errors', 'Resolve the reported history errors before saving.', 409)
  if (staged.preview.counts.rejected && body.allowRejectedRows !== true)
    fail(
      'dataset.rejected_rows_require_confirmation',
      'Confirm that rejected rows are excluded before saving.',
      409
    )
  const policy = body.policy ?? 'new-version'
  if (!['keep', 'replace', 'new-version'].includes(String(policy)))
    fail('dataset.invalid_confirmation', 'Choose a supported overlap policy.')
  const base =
    staged.baseVersionId && policy !== 'new-version'
      ? version(before, staged.baseVersionId)
      : undefined
  const merged = new Map((base?.bars ?? []).map((bar) => [bar.time, bar]))
  for (const bar of staged.preview.bars)
    if (policy !== 'keep' || !merged.has(bar.time)) merged.set(bar.time, bar)
  const analysis = await runBrowserPython<Analysis>('dataset_quality', 'analyze_bars', [
    [...merged.values()],
    staged.context,
  ])
  if (!analysis.canCommit || !analysis.bars.length)
    fail('dataset.import_has_errors', 'The reviewed history cannot form a valid version.', 409)
  const datasetId =
    staged.restoredDatasetId ?? `dataset_${(await hash(canonical(staged.context))).slice(0, 40)}`
  const versionId =
    staged.restoredVersionId ??
    `version_${(await hash(`${datasetId}|${analysis.contentHash}`)).slice(0, 40)}`
  const saved: StoredVersion = {
    version: {
      id: versionId,
      datasetId,
      name: staged.context.name || staged.context.symbol,
      metadata: staged.context,
      checksum: analysis.contentHash,
      sourceHash: staged.preview.sourceHash,
      rowCount: analysis.bars.length,
      start: analysis.bars[0].timestamp,
      end: analysis.bars[analysis.bars.length - 1].timestamp,
      sizeBytes: new TextEncoder().encode(JSON.stringify(analysis.bars)).byteLength,
      quality: analysis.quality,
      coverage: analysis.coverage,
      createdAt: new Date().toISOString(),
      dependencies: [],
      importReport: {
        counts: staged.preview.counts,
        quality: analysis.quality,
        sourceHash: staged.preview.sourceHash,
        policy: String(policy),
        baseVersionId: staged.baseVersionId,
      },
    },
    bars: analysis.bars,
    mapping: staged.mapping,
    source: staged.csvText,
  }
  signal?.throwIfAborted()
  return mutate((library) => {
    const replay = receipt(library, identifier, input)
    if (replay) return replay
    revision(library, before.revision)
    const current = job(library, id)
    if (
      library.versions[versionId] &&
      library.versions[versionId].version.checksum !== saved.version.checksum
    )
      fail(
        'dataset.version_conflict',
        'This backup identifier already belongs to different history. No existing candles were changed.',
        409
      )
    if (!library.versions[versionId] && Object.keys(library.versions).length >= 1000)
      fail(
        'dataset.version_limit',
        'This browser library supports 1,000 retained history versions.',
        413
      )
    library.versions[versionId] ??= saved
    current.status = 'completed'
    current.versionId = versionId
    library.revision++
    const result = { version: library.versions[versionId].version, catalog: catalog(library) }
    retain(library, identifier, input, result)
    return structuredClone(result)
  }, principal)
}

function csv(bars: BrowserDatasetBar[]): string {
  const fields = ['time', 'open', 'high', 'low', 'close', 'volume', 'openInterest'] as const
  return `${fields.join(',')}\r\n${bars
    .map((bar) =>
      fields
        .map((field) => {
          const value = String(bar[field] ?? '')
          return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
        })
        .join(',')
    )
    .join('\r\n')}\r\n`
}

// A standard ZIP with stored members; readable by Python zipfile and desktop tools.
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function zip(members: Record<string, string>): Uint8Array {
  const chunks: Uint8Array[] = [],
    directory: Uint8Array[] = []
  let offset = 0
  for (const [name, content] of Object.entries(members)) {
    const filename = new TextEncoder().encode(name),
      data = new TextEncoder().encode(content)
    const header = new Uint8Array(30 + filename.length),
      view = new DataView(header.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint32(14, crc32(data), true)
    view.setUint32(18, data.length, true)
    view.setUint32(22, data.length, true)
    view.setUint16(26, filename.length, true)
    header.set(filename, 30)
    const entry = new Uint8Array(46 + filename.length),
      central = new DataView(entry.buffer)
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    central.setUint16(6, 20, true)
    central.setUint32(16, crc32(data), true)
    central.setUint32(20, data.length, true)
    central.setUint32(24, data.length, true)
    central.setUint16(28, filename.length, true)
    central.setUint32(42, offset, true)
    entry.set(filename, 46)
    chunks.push(header, data)
    directory.push(entry)
    offset += header.length + data.length
  }
  const size = directory.reduce((sum, item) => sum + item.length, 0)
  const end = new Uint8Array(22),
    final = new DataView(end.buffer)
  final.setUint32(0, 0x06054b50, true)
  final.setUint16(8, directory.length, true)
  final.setUint16(10, directory.length, true)
  final.setUint32(12, size, true)
  final.setUint32(16, offset, true)
  const result = new Uint8Array(offset + size + end.length)
  let cursor = 0
  for (const chunk of [...chunks, ...directory, end]) {
    result.set(chunk, cursor)
    cursor += chunk.length
  }
  return result
}

/** Read bounded, ordinary ZIP members without executing or uploading archive content. */
async function unzip(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  if (bytes.length < 22 || bytes.length > 64 * 1024 * 1024)
    fail('dataset.invalid_bundle', 'Choose a dataset ZIP of at most 64 MiB.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= Math.max(0, bytes.length - 65557) && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < Math.max(0, bytes.length - 65557))
    fail('dataset.invalid_bundle', 'This dataset ZIP has no valid directory.')
  const count = view.getUint16(end + 10, true)
  let offset = view.getUint32(end + 16, true),
    expanded = 0
  if (count < 2 || count > 3 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true))
    fail('dataset.invalid_bundle', 'Use a single-volume Chartly dataset backup.')
  const result: Record<string, Uint8Array> = {}
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50)
      fail('dataset.invalid_bundle', 'This dataset ZIP directory is invalid.')
    const flags = view.getUint16(offset + 8, true),
      method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true),
      size = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true),
      extra = view.getUint16(offset + 30, true),
      comment = view.getUint16(offset + 32, true)
    const local = view.getUint32(offset + 42, true)
    if (
      offset + 46 + nameLength + extra + comment > end ||
      local + 30 > bytes.length ||
      view.getUint32(local, true) !== 0x04034b50
    )
      fail('dataset.invalid_bundle', 'This dataset ZIP member is invalid.')
    const name = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength)
    )
    expanded += size
    if (
      !['manifest.json', 'bars.json', 'source.csv'].includes(name) ||
      Object.hasOwn(result, name) ||
      flags & 1 ||
      ![0, 8].includes(method) ||
      expanded > 64 * 1024 * 1024 ||
      (name === 'manifest.json' && size > 262144) ||
      (name === 'source.csv' && size > 8 * 1024 * 1024)
    )
      fail(
        'dataset.invalid_bundle',
        'This dataset ZIP contains unsupported, duplicate or oversized members.'
      )
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    if (start + compressedSize > offset)
      fail('dataset.invalid_bundle', 'This dataset ZIP member exceeds its declared bounds.')
    let value = bytes.slice(start, start + compressedSize)
    if (method === 8) {
      // Enforce the expanded budget while streaming, before allocating the final member.
      const stream = new Blob([value.buffer])
        .stream()
        .pipeThrough(new DecompressionStream('deflate-raw'))
      const reader = stream.getReader(),
        chunks: Uint8Array[] = []
      let length = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          length += chunk.value.length
          if (length > size || length > 64 * 1024 * 1024)
            fail('dataset.invalid_bundle', 'This dataset ZIP expands beyond its declared size.')
          chunks.push(chunk.value)
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      value = new Uint8Array(length)
      let cursor = 0
      for (const chunk of chunks) {
        value.set(chunk, cursor)
        cursor += chunk.length
      }
    }
    if (value.length !== size || crc32(value) !== view.getUint32(offset + 16, true))
      fail('dataset.invalid_bundle', 'This dataset ZIP member failed its integrity check.')
    result[name] = value
    offset += 46 + nameLength + extra + comment
  }
  if (!result['manifest.json'] || !result['bars.json'])
    fail('dataset.invalid_bundle', 'A dataset ZIP needs its manifest and candle data.')
  return result
}

async function previewBundle(body: Record<string, unknown>, signal?: AbortSignal) {
  const principal = browserPrincipalId(),
    before = await read(principal)
  revision(before, body.expectedRevision)
  if (typeof body.base64 !== 'string' || body.base64.length > 90 * 1024 * 1024)
    fail('dataset.bundle_too_large', 'Choose a dataset ZIP of at most 64 MiB.', 413)
  const bytes = Uint8Array.from(atob(body.base64 as string), (character) => character.charCodeAt(0))
  const members = await unzip(bytes)
  const decode = (name: string) => new TextDecoder('utf-8', { fatal: true }).decode(members[name])
  const manifest = JSON.parse(decode('manifest.json'))
  if (
    manifest.format !== 'chartly-dataset-bundle' ||
    manifest.version !== 1 ||
    !manifest.members ||
    Object.keys(manifest.members).sort().join(',') !==
      Object.keys(members)
        .filter((name) => name !== 'manifest.json')
        .sort()
        .join(',')
  )
    fail('dataset.invalid_bundle', 'This backup is not a supported Chartly dataset.')
  for (const [name, value] of Object.entries(members)) {
    if (name === 'manifest.json') continue
    if (
      manifest.members[name]?.size !== value.length ||
      manifest.members[name]?.sha256 !== (await hash(value))
    )
      fail('dataset.invalid_bundle', 'The dataset backup content failed its checksum check.')
  }
  const original = manifest.datasetVersion
  if (
    !original ||
    typeof original.id !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_:-]{0,159}$/.test(original.id) ||
    typeof original.datasetId !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_:-]{0,159}$/.test(original.datasetId) ||
    !/^[a-f0-9]{64}$/.test(original.checksum) ||
    !/^[a-f0-9]{64}$/.test(original.sourceHash) ||
    original.quarantine ||
    original.metadata?.provider === 'mt5-terminal'
  )
    fail(
      'dataset.invalid_bundle',
      'This backup needs source-time review in the local connector before browser use.'
    )
  const context = await runBrowserPython<DatasetContext>('dataset_quality', 'validate_context', [
    original.metadata,
  ])
  const analysis = await runBrowserPython<Analysis>('dataset_quality', 'analyze_bars', [
    JSON.parse(decode('bars.json')),
    context,
  ])
  if (analysis.contentHash !== original.checksum || analysis.bars.length !== original.rowCount)
    fail('dataset.invalid_bundle', 'This backup candle content does not match its saved checksum.')
  const source = members['source.csv'] ? decode('source.csv') : ''
  if (source && (await hash(source)) !== original.sourceHash)
    fail('dataset.invalid_bundle', 'This backup source CSV does not match its saved checksum.')
  const mapping = await runBrowserPython<DatasetMapping>('dataset_quality', 'validate_mapping', [
    manifest.sourceMapping,
  ])
  const staged: ImportJob = {
    id: `bundle_import_${crypto.randomUUID().replaceAll('-', '')}`,
    kind: 'bundle-import',
    status: 'staged',
    createdAt: new Date().toISOString(),
    expectedRevision: before.revision,
    context,
    mapping,
    csvText: source,
    restoredVersionId: original.id,
    restoredDatasetId: original.datasetId,
    preview: { ...analysis, context, mapping, sourceHash: original.sourceHash, rows: [] },
  }
  signal?.throwIfAborted()
  return mutate((library) => {
    revision(library, before.revision)
    keepJob(library, staged)
    return publicJob(staged)
  }, principal)
}
async function exportVersion(id: string, format: string | null): Promise<Response> {
  const saved = await readBrowserDatasetVersion(id)
  if (format === 'csv')
    return new Response(csv(saved.bars), { headers: { 'Content-Type': 'text/csv;charset=utf-8' } })
  if (format !== 'bundle') fail('dataset.invalid_export_format', 'Choose CSV or dataset backup.')
  const bars = canonical(saved.bars)
  const members: Record<string, { sha256: string; size: number }> = {
    'bars.json': { sha256: await hash(bars), size: new TextEncoder().encode(bars).byteLength },
  }
  const files: Record<string, string> = { 'bars.json': bars }
  if (saved.source) {
    files['source.csv'] = saved.source
    members['source.csv'] = {
      sha256: await hash(saved.source),
      size: new TextEncoder().encode(saved.source).byteLength,
    }
  }
  files['manifest.json'] = canonical({
    format: 'chartly-dataset-bundle',
    version: 1,
    datasetVersion: saved.version,
    sourceMapping: saved.mapping,
    members,
    versionAliases: [],
  })
  return new Response(zip(files).buffer as ArrayBuffer, {
    headers: { 'Content-Type': 'application/zip' },
  })
}

async function dispatch(path: string, init: RequestInit): Promise<unknown | Response> {
  init.signal?.throwIfAborted()
  const owner = browserPrincipalId()
  const principal = new Headers(init.headers).get('X-Chartly-Principal')
  if (principal && principal !== browserPrincipalId())
    fail('auth.changed', 'This browser workspace changed. Reopen Data Library.', 401)
  const url = new URL(path || '/', 'https://browser.invalid')
  const route = url.pathname.replace(/^\/api\/local\/v1\/datasets/, '').replace(/\/$/, '')
  const method = init.method ?? 'GET'
  const body: Record<string, unknown> = init.body ? JSON.parse(String(init.body)) : {}
  if (!body || typeof body !== 'object' || Array.isArray(body))
    fail('dataset.invalid_command', 'Use a valid history request.')
  if (method === 'GET' && !route) {
    const offset = Number(url.searchParams.get('offset') ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000)
      fail('dataset.invalid_query', 'Use a valid catalog offset.')
    return catalog(await read(), offset)
  }
  if (method === 'POST' && route === '/imports/preview')
    return previewImport(body, init.signal ?? undefined)
  const imported = /^\/imports\/([^/]+)(?:\/(commit|repreview))?$/.exec(route)
  if (imported) {
    const id = decodeURIComponent(imported[1])
    if (method === 'GET' && !imported[2]) return publicJob(job(await read(), id))
    if (method === 'POST' && imported[2] === 'commit')
      return commitImport(id, body, init.signal ?? undefined)
    if (method === 'POST' && imported[2] === 'repreview') {
      const original = job(await read(), id)
      return previewImport(
        { ...original, expectedRevision: body.expectedRevision },
        init.signal ?? undefined
      )
    }
  }
  const match = /^\/versions\/([^/]+)(?:\/(bars|archive|restore|export))?$/.exec(route)
  if (match) {
    const id = decodeURIComponent(match[1]),
      action = match[2]
    if (method === 'GET') {
      const saved = await readBrowserDatasetVersion(id)
      if (!action) return saved.version
      if (action === 'export') return exportVersion(id, url.searchParams.get('format'))
      if (action === 'bars') {
        const from = url.searchParams.has('from') ? Number(url.searchParams.get('from')) : -Infinity
        const to = url.searchParams.has('to') ? Number(url.searchParams.get('to')) : Infinity
        const limit = Number(url.searchParams.get('limit') ?? 50000)
        if (
          Number.isNaN(from) ||
          Number.isNaN(to) ||
          from > to ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 50000
        )
          fail(
            'dataset.invalid_query',
            'Use valid UTC history bounds and a limit of 1–50,000 candles.'
          )
        return {
          versionId: id,
          checksum: saved.version.checksum,
          bars: saved.bars
            .filter((bar) => bar.timestamp >= from && bar.timestamp <= to)
            .slice(0, limit),
        }
      }
    }
    if (method === 'POST' && (action === 'archive' || action === 'restore')) {
      const identifier = requestId(body.requestId),
        input = await hash(canonical({ id, action, body }))
      return mutate((library) => {
        const replay = receipt(library, identifier, input)
        if (replay) return replay
        revision(library, body.expectedRevision)
        const saved = version(library, id)
        if (action === 'archive') saved.version.archivedAt ??= new Date().toISOString()
        else delete saved.version.archivedAt
        library.revision++
        const result = { version: saved.version, catalog: catalog(library) }
        retain(library, identifier, input, result)
        return structuredClone(result)
      }, owner)
    }
  }
  if (route.startsWith('/sources/') || route.startsWith('/downloads'))
    fail(
      'dataset.local_connector_required',
      'Import CSV history directly in this browser. Provider downloads and account feeds need your optional local connector; no credentials were sent.',
      409
    )
  if (route === '/bundles/preview' && method === 'POST')
    return previewBundle(body, init.signal ?? undefined)
  const bundled = /^\/bundles\/([^/]+)(?:\/(commit|repreview))?$/.exec(route)
  if (bundled) {
    const id = decodeURIComponent(bundled[1])
    if (method === 'GET' && !bundled[2]) return publicJob(job(await read(), id))
    if (method === 'POST' && bundled[2] === 'commit')
      return commitImport(
        id,
        { ...body, policy: 'new-version', allowRejectedRows: false },
        init.signal ?? undefined
      )
    if (method === 'POST' && bundled[2] === 'repreview') {
      const before = await read(),
        original = job(before, id)
      revision(before, body.expectedRevision)
      const next = {
        ...original,
        id: `bundle_import_${crypto.randomUUID().replaceAll('-', '')}`,
        expectedRevision: before.revision,
        status: 'staged' as const,
        createdAt: new Date().toISOString(),
      }
      return mutate((library) => {
        revision(library, before.revision)
        keepJob(library, next)
        return publicJob(next)
      }, owner)
    }
  }
  fail('dataset.not_found', 'This history action is unavailable.', 404)
}

export async function browserDatasetResponse(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const principal = browserPrincipalId()
  try {
    const result = await dispatch(path, init)
    assertScope(principal)
    return result instanceof Response ? result : Response.json(result)
  } catch (error) {
    if (init.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError'))
      throw error
    const value = error as { code?: unknown; message?: unknown; status?: unknown; name?: unknown }
    const code =
      typeof value.code === 'string'
        ? value.code
        : value.name === 'QuotaExceededError'
          ? 'dataset.storage_full'
          : 'dataset.request_failed'
    const message =
      value.name === 'QuotaExceededError'
        ? 'This browser is out of storage. Export your saved history before freeing space; this import was not committed.'
        : typeof value.message === 'string'
          ? value.message
          : 'History could not be saved. Your reviewed input is retained.'
    return Response.json(
      { error: { code, message, issues: [] } },
      {
        status:
          typeof value.status === 'number' && value.status >= 400 && value.status <= 599
            ? value.status
            : 400,
      }
    )
  }
}
