import { dataLibrary } from '@/api/dataLibrary'
import type { PracticeSession } from '@/lib/trader/db'
import { traderDb } from '@/lib/trader/db'
import { LocalStorageError, type WorkspaceState } from '@/lib/trader/localStorageClient'
import type { PaperRequest, PaperResponse, PaperSession } from '@/lib/trader/paperClient'
import { runBrowserPython } from './python'
import { browserPrincipalId } from './runtime'
import { mutateBrowserWorkspace, readBrowserWorkspace } from './workspace'

interface PaperRecord {
  runId: number
  profileId: number
  originId: string
  revision: number
  status: string
  datasetVersionId: string
  datasetChecksum: string
  config: Record<string, unknown>
  manifest: { id: string; bookId: string; ownerId: string }
  window: { from: number; to: number; count: number }
  state: { cursor: number; asOf: number; ledger: Record<string, unknown>[] }
  [key: string]: unknown
}

function fail(code: string, message: string, status = 409): never {
  throw new LocalStorageError(code, message, status)
}
function positiveId(value: unknown): number {
  const number = typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : value
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1)
    fail('paper.invalid_run', 'Open a valid saved paper run.', 400)
  return number
}
function target(workspace: WorkspaceState, runId: number, archived = false) {
  const run = workspace.tables.practiceSessions.find((row) => row.id === runId)
  const profile = workspace.tables.portfolios.find((row) => row.id === run?.portfolioId)
  if (!run || !profile) fail('paper.run_not_found', 'This paper run is unavailable.', 404)
  if (!archived && (run.archivedAt || profile.archivedAt))
    fail('paper.archived_run', 'Restore this project before changing its paper run.')
  return { run, profile }
}
const recordKey = (originId: string, runId: number) => `paper:${originId}:run:${runId}`
async function record(originId: string, runId: number): Promise<PaperRecord | null> {
  const result = await traderDb.browserRecords.get(recordKey(originId, runId))
  const saved = result?.value as PaperRecord | undefined
  if (saved && (saved.originId !== originId || saved.runId !== runId))
    fail('paper.record_scope_mismatch', 'The saved paper account does not match this run.')
  return saved ?? null
}
function requiredRecord(saved: PaperRecord | null): PaperRecord {
  if (!saved) fail('paper.not_prepared', 'Review the starting balance and prepare this paper run.')
  return saved
}
async function source(run: PracticeSession) {
  if (!run.datasetVersionId || !run.datasetChecksum)
    fail(
      'paper.saved_history_required',
      'Choose saved candle history before preparing a paper run.'
    )
  const version = await dataLibrary.version(run.datasetVersionId)
  if (version.checksum !== run.datasetChecksum || version.quarantine)
    fail(
      'paper.source_mismatch',
      'The saved history no longer matches this run. Choose verified history again.'
    )
  if (version.rowCount > 50000)
    fail('paper.history_budget', 'Choose a dataset of at most 50,000 candles.', 413)
  const response = await dataLibrary.bars(version.id, { limit: 50000 })
  if (response.versionId !== version.id || response.checksum !== version.checksum)
    fail('paper.source_mismatch', 'The returned candles do not match the selected saved history.')
  return { version, bars: response.bars }
}
function updateRun(run: PracticeSession, saved: PaperRecord, at: string) {
  run.paper = {
    version: 1,
    revision: saved.revision,
    status: saved.status,
    manifestId: saved.manifest.id,
    startingCash: String(saved.config.startingCash),
    window: { from: saved.window.from, to: saved.window.to },
  }
  run.status =
    saved.status === 'ready' ? 'Ready' : saved.status === 'finished' ? 'Completed' : 'In progress'
  run.updatedAt = at
}
async function publicSession(saved: PaperRecord, run: PracticeSession, workspace: WorkspaceState) {
  if (saved.profileId !== run.portfolioId || saved.manifest.bookId !== `paper:${run.id}`)
    fail(
      'paper.record_scope_mismatch',
      'The saved paper account belongs to another project or journal book.'
    )
  const session = await runBrowserPython<PaperSession>('browser_paper', 'public_session', [
    saved,
    run,
  ])
  session.journalTradeIds = workspace.tables.journalTrades
    .filter((row) => row.sessionId === run.id && row.origin === 'simulator')
    .map((row) => row.id!)
  return session
}
function checkOrigin(workspace: WorkspaceState, originId: unknown) {
  if (typeof originId !== 'string' || originId !== workspace.originId)
    fail('paper.workspace_changed', 'Reopen the paper run from this workspace.')
}

async function action(body: PaperRequest, signal?: AbortSignal): Promise<PaperResponse> {
  const runId = positiveId(body.runId)
  if (
    typeof body.requestId !== 'string' ||
    !/^[A-Za-z0-9_:-]{8,160}$/.test(body.requestId) ||
    !Number.isSafeInteger(body.expectedRevision) ||
    body.expectedRevision < 0 ||
    !body.payload ||
    typeof body.payload !== 'object' ||
    Array.isArray(body.payload)
  )
    fail('paper.invalid_command', 'This paper request is malformed.', 400)
  const current = await readBrowserWorkspace()
  checkOrigin(current, body.originId)
  signal?.throwIfAborted()
  const committed = await mutateBrowserWorkspace(
    current.revision,
    body.requestId,
    body,
    async (workspace) => {
      checkOrigin(workspace, body.originId)
      const targetAccount = target(workspace, runId)
      let run = targetAccount.run
      const profile = targetAccount.profile
      const previous = await record(workspace.originId, runId)
      if (
        previous &&
        (previous.profileId !== run.portfolioId || previous.manifest.bookId !== `paper:${runId}`)
      )
        fail(
          'paper.record_scope_mismatch',
          'This paper account does not belong to the selected project.'
        )
      if (body.expectedRevision !== (previous?.revision ?? 0))
        fail(
          'paper.revision_conflict',
          'This paper account changed in another tab. Reload before retrying.'
        )
      if (previous && body.action === 'prepare')
        fail('paper.already_prepared', 'This paper account is already prepared.')
      if (!previous && body.action !== 'prepare')
        fail('paper.not_prepared', 'Prepare this paper account first.')
      const { version, bars } = await source(run)
      const at = new Date().toISOString()
      let saved: PaperRecord
      const records: Record<string, unknown> = {}
      if (body.action === 'prepare') {
        if (workspace.tables.journalTrades.some((row) => row.sessionId === runId))
          fail('paper.new_draft_required', 'Prepare a new empty Draft for this paper account.')
        const ownerId = browserPrincipalId()
        saved = await runBrowserPython<PaperRecord>('browser_paper', 'prepare_record', [
          run,
          profile,
          version,
          bars,
          body.payload,
          workspace.originId,
          ownerId,
          at,
        ])
      } else if (body.action === 'branch') {
        const parent = requiredRecord(previous)
        const index = body.payload.atIndex
        const name = body.payload.name
        if (
          typeof index !== 'number' ||
          !Number.isInteger(index) ||
          index < 0 ||
          index > parent.state.cursor ||
          typeof name !== 'string' ||
          !name.trim() ||
          name.length > 160 ||
          Object.keys(body.payload).some((key) => !['atIndex', 'name'].includes(key))
        )
          fail(
            'paper.invalid_branch',
            'Choose an already observed candle and a name for the branch.',
            400
          )
        const window = await runBrowserPython<
          [Array<{ time: number; availableAt: number }>, unknown]
        >('browser_paper', 'verify_record', [parent, run, version, bars])
        const branchBar = window[0][index]
        if (!branchBar || index >= window[0].length - 1)
          fail(
            'paper.branch_next_event_required',
            'A branch needs at least one later confirmed candle.'
          )
        const child = structuredClone(run)
        delete child.paper
        delete child.chartView
        delete child.chartEvidence
        child.id = Math.max(0, ...workspace.tables.practiceSessions.map((row) => row.id ?? 0)) + 1
        child.name = name.trim()
        child.status = 'Draft'
        child.createdAt = at
        child.updatedAt = at
        workspace.tables.practiceSessions.push(child)
        saved = await runBrowserPython<PaperRecord>('browser_paper', 'prepare_record', [
          child,
          profile,
          version,
          bars,
          parent.config,
          workspace.originId,
          parent.manifest.ownerId,
          at,
          { runId, cursorIndex: index, asOf: branchBar.availableAt },
          branchBar.time,
        ])
        run = child
      } else {
        saved = await runBrowserPython<PaperRecord>('browser_paper', 'transition', [
          requiredRecord(previous),
          run,
          version,
          bars,
          body.action,
          body.payload,
          body.requestId,
          at,
        ])
      }
      signal?.throwIfAborted()
      updateRun(run, saved, at)
      workspace.tables.journalTrades = await runBrowserPython('browser_paper', 'project_trades', [
        saved,
        workspace.tables.journalTrades,
        at,
      ])
      records[recordKey(workspace.originId, saved.runId)] = saved
      // Retain only the acknowledgement. Repeated advances must not duplicate the
      // entire journal/account in every receipt and exhaust the browser's quota.
      const result = {
        receipt: { requestId: body.requestId, revision: saved.revision, resultRunId: saved.runId },
      }
      return { records, result }
    }
  )
  signal?.throwIfAborted()
  const latest = await consistentAccount(committed.receipt.resultRunId, body.originId)
  return {
    session: await publicSession(requiredRecord(latest.saved), latest.run, latest.workspace),
    workspace: latest.workspace,
    receipt: committed.receipt,
  }
}

async function consistentAccount(runId: number, originId: string) {
  // These are detached reads. Verify the run marker against the account record
  // before publishing; another tab may have advanced between the two reads.
  for (let attempt = 0; attempt < 3; attempt++) {
    const workspace = await readBrowserWorkspace()
    checkOrigin(workspace, originId)
    const { run } = target(workspace, runId, true)
    const saved = await record(originId, runId)
    if (
      saved &&
      (saved.profileId !== run.portfolioId || saved.manifest.bookId !== `paper:${run.id}`)
    )
      fail(
        'paper.record_scope_mismatch',
        'This saved account does not belong to the selected project or journal.'
      )
    if ((run.paper?.revision ?? 0) === (saved?.revision ?? 0)) return { workspace, run, saved }
  }
  fail(
    'paper.revision_conflict',
    'Another tab is changing this account. Reload the paper run; your decision is saved.'
  )
}

/** Browser-local transport; no session, history, journal or credential leaves this device. */
export async function browserPaperRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  init.signal?.throwIfAborted()
  const url = new URL(path || '/', 'https://chartly.invalid')
  if (url.pathname === '/action' && init.method === 'POST') {
    if (typeof init.body !== 'string' || init.body.length > 65536)
      fail('paper.invalid_command', 'This paper request is malformed.', 400)
    return (await action(JSON.parse(init.body), init.signal ?? undefined)) as T
  }
  if ((init.method ?? 'GET') !== 'GET')
    fail('paper.invalid_action', 'This paper operation is unavailable.', 400)
  const workspace = await readBrowserWorkspace()
  checkOrigin(workspace, url.searchParams.get('originId'))
  if (url.pathname === '/compare') {
    const profileId = positiveId(url.searchParams.get('profileId'))
    const ids = (url.searchParams.get('runIds') ?? '').split(',').map(positiveId)
    if (ids.length > 20 || new Set(ids).size !== ids.length)
      fail('paper.invalid_comparison', 'Choose up to 20 different paper accounts.', 400)
    const reports = []
    for (const runId of ids) {
      const { run } = target(workspace, runId, true)
      if (run.portfolioId !== profileId)
        fail('paper.comparison_scope', 'Compare paper accounts from the same project.', 403)
      reports.push(
        await runBrowserPython('browser_paper', 'report', [
          requiredRecord(await record(workspace.originId, runId)),
          run,
        ])
      )
    }
    return { comparison: await runBrowserPython('browser_paper', 'compare', [reports]) } as T
  }
  const runId = positiveId(url.searchParams.get('runId'))
  const snapshot = await consistentAccount(runId, workspace.originId)
  const { run, saved } = snapshot
  if (url.pathname === '/session')
    return { session: saved ? await publicSession(saved, run, snapshot.workspace) : null } as T
  const prepared = requiredRecord(saved)
  if (url.pathname === '/report')
    return {
      report: await runBrowserPython('browser_paper', 'report', [prepared, run]),
      sessionRecord: prepared,
    } as T
  if (url.pathname === '/ledger') {
    const offset = Number(url.searchParams.get('offset') ?? 0)
    const limit = Number(url.searchParams.get('limit') ?? 100)
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 500
    )
      fail('paper.invalid_page', 'Choose a valid ledger page.', 400)
    return {
      entries: prepared.state.ledger.slice(offset, offset + limit),
      total: prepared.state.ledger.length,
      offset,
      revision: prepared.revision,
    } as T
  }
  fail('paper.invalid_action', 'This paper operation is unavailable.', 404)
}
