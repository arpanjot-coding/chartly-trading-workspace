import {
  type ChartEvidenceCapture,
  type ChartEvidenceRecord,
  MAX_CHART_IMAGE_BYTES,
  validateChartCapture,
} from '@/lib/trader/chartEvidence'
import type { JournalAmounts, JournalRealization, JournalTrade } from '@/lib/trader/db'
import { traderDb } from '@/lib/trader/db'
import {
  compareJournalTimestamps,
  journalTimestamp,
  negateExactDecimal,
  normalizeExactDecimal,
  sumExactDecimals,
  tradeMoney,
  validateJournalTimezone,
} from '@/lib/trader/journalAnalytics'
import type {
  JournalActionResponse,
  JournalDetail,
  JournalLedger,
  StatementPreview,
} from '@/lib/trader/journalClient'
import { validateManualJournalAmounts } from '@/lib/trader/journalValidation'
import { LocalStorageError, type WorkspaceState } from '@/lib/trader/localStorageClient'
import { calculateRMultiple } from '@/lib/trader/metrics'
import { filteredJournalCsv } from '@/pages/workspace/journalCsv'
import { journalTimestamp as wallTimestamp } from '@/pages/workspace/journalForm'
import { mutateBrowserWorkspace, readBrowserWorkspace } from './workspace'

const LEDGER = 'browser:journal:ledger'
const IMPORT = 'browser:journal:import:'
const REVIEW = new Set([
  'strategy',
  'setup',
  'tags',
  'rating',
  'chartUrl',
  'preTradeState',
  'conviction',
  'planConfirmed',
  'riskDefined',
  'emotion',
  'emotionalNotes',
  'technicalNotes',
  'otherNotes',
  'reviewStatus',
  'decisionId',
  'copyGroupId',
])
const IMMUTABLE = new Set([
  'id',
  'portfolioId',
  'journalBookId',
  'origin',
  'accountId',
  'sessionId',
  'positionKey',
  'sourceEventKeys',
  'realizations',
  'remainingQuantity',
  'factRevision',
  'reviewRevision',
  'history',
  'chartEvidence',
  'archivedAt',
])
const AMOUNTS: (keyof JournalAmounts)[] = [
  'netPnl',
  'grossPnl',
  'commission',
  'swap',
  'fees',
  'riskAmount',
  'quantity',
  'entryPrice',
  'exitPrice',
]
function fail(code: string, message: string, status = 400): never {
  throw new LocalStorageError(`journal.${code}`, message, status)
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail('invalid_record', 'The journal record is incomplete.')
const text = (value: unknown, max = 20000) => {
  if (value === undefined || value === null) return ''
  if (
    typeof value !== 'string' ||
    value.length > max ||
    [...value].some((character) => {
      const code = character.charCodeAt(0)
      return code < 32 && ![9, 10, 13].includes(code)
    })
  )
    return fail('invalid_text', 'A journal field is too long or contains invalid text.')
  return value
}
const now = () => new Date().toISOString()
const identifier = (): string => crypto.randomUUID()
const bookOf = (trade: JournalTrade) =>
  trade.journalBookId ??
  (trade.sessionId ? `paper:${trade.sessionId}` : `manual:${trade.portfolioId}`)
const nextId = (rows: { id?: number }[]) => {
  if (rows.length >= 100000)
    fail('entry_limit', 'Export a backup before adding more than 100,000 journal entries.', 413)
  const id = rows.reduce((highest, row) => Math.max(highest, row.id ?? 0), 0) + 1
  if (!Number.isSafeInteger(id))
    fail('identity_exhausted', 'The journal identity limit was reached.')
  return id
}
function profile(state: WorkspaceState, id: unknown) {
  const row = state.tables.portfolios.find((item) => item.id === id && !item.archivedAt)
  if (!row) return fail('profile_missing', 'Choose an available portfolio for this journal.', 404)
  return row
}
function boundBook(state: WorkspaceState, profileId: unknown, bookId: unknown) {
  const owner = profile(state, profileId)
  const book = state.books?.find(
    (row) =>
      row.id === bookId && (row.profileId === owner.id || row.profileIds?.includes(owner.id!))
  )
  if (!book) return fail('book_mismatch', 'This journal book belongs to another profile.', 409)
  return book
}
async function ledger(): Promise<JournalLedger> {
  const saved = (await traderDb.browserRecords.get(LEDGER))?.value as JournalLedger | undefined
  return structuredClone(
    saved ?? {
      version: 1,
      events: [],
      observations: [],
      reviews: [],
      history: [],
      periodReviews: [],
      mappings: [],
      batches: [],
      bookLinks: [],
    }
  )
}
function snapshot(trade: JournalTrade): Record<string, unknown> {
  const { history: _history, ...facts } = trade
  return structuredClone(facts)
}
function history(
  trade: JournalTrade,
  before: Record<string, unknown>,
  action: string,
  reason?: unknown
) {
  if ((trade.history?.length ?? 0) >= 1000)
    fail(
      'history_limit',
      'Export a backup before continuing; this entry has 1,000 recorded changes.',
      413
    )
  trade.history = [
    ...(trade.history ?? []),
    {
      id: identifier(),
      at: now(),
      action,
      ...(reason ? { reason: text(reason, 2000) } : {}),
      before,
      after: snapshot(trade),
    },
  ]
}
function detail(trade: JournalTrade, entries: JournalLedger): JournalDetail {
  return {
    trade: structuredClone(trade),
    history: structuredClone(trade.history ?? []) as unknown as Record<string, unknown>[],
    executions: entries.events.filter(
      (row) =>
        row.tradeId === trade.id ||
        (Array.isArray(trade.sourceEventKeys) && trade.sourceEventKeys.includes(String(row.id)))
    ),
    observations: entries.observations.filter((row) => row.tradeId === trade.id),
    review: entries.reviews.find((row) => row.tradeId === trade.id),
  }
}
function validateReview(value: Record<string, unknown>) {
  for (const [key, item] of Object.entries(value)) {
    if (!REVIEW.has(key))
      fail('invalid_review', 'Execution facts cannot be changed through a review.')
    if (item === null || item === undefined) continue
    if (typeof item === 'string') text(item)
    if (key === 'reviewStatus' && !['unreviewed', 'reviewed'].includes(String(item)))
      fail('invalid_review', 'Choose a valid review status.')
    if (
      key === 'tags' &&
      (!Array.isArray(item) ||
        item.length > 100 ||
        item.some((tag) => typeof tag !== 'string' || tag.length > 100))
    )
      fail('invalid_review', 'Use at most 100 plain-text tags.')
    if (
      ['rating', 'conviction'].includes(key) &&
      (!Number.isInteger(item) || Number(item) < 1 || Number(item) > 5)
    )
      fail('invalid_review', 'Choose a rating or conviction score between 1 and 5.')
    if (['planConfirmed', 'riskDefined'].includes(key) && typeof item !== 'boolean')
      fail('invalid_review', 'Review checklist values must be true or false.')
    if (
      key === 'emotion' &&
      Object.values(object(item)).some(
        (score) => !Number.isInteger(score) || Number(score) < 1 || Number(score) > 5
      )
    )
      fail('invalid_review', 'Choose mindset scores between 1 and 5.')
    if (key === 'chartUrl' && item !== '') {
      try {
        if (!['http:', 'https:'].includes(new URL(String(item)).protocol)) throw new Error()
      } catch {
        fail('invalid_review', 'Use an HTTP or HTTPS chart link.')
      }
    }
  }
}
function manual(
  state: WorkspaceState,
  input: Record<string, unknown>,
  previous?: JournalTrade
): JournalTrade {
  if (previous && Object.keys(input).some((key) => IMMUTABLE.has(key)))
    fail(
      'identity_is_immutable',
      'A trade cannot be moved between books or changed into a source execution.'
    )
  if (
    !previous &&
    (input.sessionId != null ||
      input.accountId != null ||
      (input.origin !== undefined && input.origin !== 'manual'))
  )
    fail('manual_destination', 'Create manual trades in the profile’s manual book.')
  if (
    !previous &&
    Object.keys(input).some(
      (key) => IMMUTABLE.has(key) && !['portfolioId', 'journalBookId', 'origin'].includes(key)
    )
  )
    fail(
      'identity_is_immutable',
      'New manual entries cannot supply source identities or prewritten history.'
    )
  const owner = profile(state, previous?.portfolioId ?? input.portfolioId)
  const bookId = previous ? bookOf(previous) : (input.journalBookId ?? `manual:${owner.id}`)
  if (bookId !== `manual:${owner.id}`)
    fail('book_mismatch', 'Manual trades must stay in this profile’s manual book.', 409)
  const trade = {
    openDate: '',
    closeDate: '',
    timeframe: '',
    pair: '',
    strategy: 'Manual',
    direction: 'Buy',
    lots: 0,
    result: 'Open',
    rr: 0,
    sl: 0,
    tp: 0,
    pnl: 0,
    netPnl: 0,
    emotionalNotes: '',
    technicalNotes: '',
    otherNotes: '',
    duration: 0,
    ...previous,
    ...input,
    portfolioId: owner.id,
    journalBookId: bookId,
    origin: 'manual',
  } as JournalTrade
  trade.pair = text(trade.pair, 200).trim()
  if (!trade.pair || !['Buy', 'Sell'].includes(trade.direction))
    fail('invalid_trade', 'Choose a symbol and Buy or Sell direction.')
  if (!['Open', 'Win', 'Loss', 'Break Even'].includes(trade.result))
    fail('invalid_trade', 'Choose a valid position status.')
  if (journalTimestamp(trade.openDate) === null)
    fail('invalid_time', 'Enter a valid open timestamp with its UTC offset.')
  if (
    trade.result !== 'Open' &&
    (journalTimestamp(trade.closeDate) === null ||
      Date.parse(trade.closeDate) < Date.parse(trade.openDate))
  )
    fail('invalid_time', 'A closed trade needs a close timestamp at or after its open time.')
  trade.currency = text(trade.currency ?? owner.currency, 12).toUpperCase()
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(trade.currency))
    fail('invalid_currency', 'Use a native currency or asset code of 3–12 letters/numbers.')
  if (trade.sourceTimezone) validateJournalTimezone(trade.sourceTimezone)
  trade.amounts = { ...trade.amounts }
  for (const key of AMOUNTS) {
    const supplied = trade.amounts[key]
    if (supplied === undefined && !('amounts' in input) && !previous) {
      const legacy = trade[key === 'quantity' ? 'lots' : key]
      trade.amounts[key] =
        typeof legacy === 'number' && Number.isFinite(legacy)
          ? normalizeExactDecimal(String(legacy))
          : null
    } else trade.amounts[key] = supplied == null ? null : normalizeExactDecimal(supplied)
    if (supplied != null && trade.amounts[key] === null)
      fail('invalid_amount', `${key} must be a plain exact decimal.`)
  }
  try {
    validateManualJournalAmounts(trade.amounts)
  } catch (cause) {
    fail('invalid_amount', cause instanceof Error ? cause.message : 'Invalid amounts.')
  }
  if (trade.result !== 'Open' && trade.amounts.netPnl == null)
    fail('unknown_result', 'A closed trade needs known net P&L; unknown is not break-even.')
  if (trade.result === 'Open') trade.closeDate = ''
  else
    trade.result =
      Number(trade.amounts.netPnl) > 0
        ? 'Win'
        : Number(trade.amounts.netPnl) < 0
          ? 'Loss'
          : 'Break Even'
  trade.netPnl = Number(trade.amounts.netPnl ?? 0)
  trade.pnl = trade.netPnl
  trade.lots = Number(trade.amounts.quantity ?? 0)
  for (const key of AMOUNTS.filter((key) => !['netPnl', 'quantity'].includes(key))) {
    if (trade.amounts[key] == null) delete (trade as unknown as Record<string, unknown>)[key]
    else Object.assign(trade, { [key]: Number(trade.amounts[key]) })
  }
  trade.duration = trade.closeDate
    ? (Date.parse(trade.closeDate) - Date.parse(trade.openDate)) / 60000
    : 0
  trade.rMultiple = calculateRMultiple(trade.netPnl, trade.riskAmount)
  const review = Object.fromEntries(Object.entries(input).filter(([key]) => REVIEW.has(key)))
  validateReview(review)
  for (const key of REVIEW)
    if ((trade as unknown as Record<string, unknown>)[key] === null)
      delete (trade as unknown as Record<string, unknown>)[key]
  return trade
}
function saveReviewRecord(trade: JournalTrade, entries: JournalLedger) {
  const value = trade as unknown as Record<string, unknown>
  const record = {
    id: `review:${trade.id}`,
    tradeId: trade.id,
    bookId: bookOf(trade),
    revision: trade.reviewRevision,
    reviewedFactRevision: trade.factRevision ?? 0,
    updatedAt: now(),
    fields: Object.fromEntries(
      [...REVIEW].filter((key) => key in trade).map((key) => [key, value[key]])
    ),
  }
  entries.reviews = [...entries.reviews.filter((row) => row.tradeId !== trade.id), record]
}
function recalculate(trade: JournalTrade) {
  const exits = trade.realizations ?? []
  const initial = tradeMoney(trade, 'quantity').exact
  if (!initial || initial === '0')
    fail('unknown_quantity', 'Record the entry quantity before adding exits.')
  const remaining = sumExactDecimals([
    initial,
    ...exits.map((row) => negateExactDecimal(row.quantity)!),
  ])!
  if (remaining.startsWith('-'))
    fail('over_close', 'Exit quantities exceed the recorded entry quantity.')
  trade.remainingQuantity = remaining
  trade.amounts = { ...trade.amounts }
  for (const key of ['netPnl', 'grossPnl', 'commission', 'swap', 'fees'] as const) {
    trade.amounts[key] = exits.every((row) => row[key] != null)
      ? sumExactDecimals(exits.map((row) => String(row[key])))
      : null
    if (trade.amounts[key] !== null) Object.assign(trade, { [key]: Number(trade.amounts[key]) })
    else if (key !== 'netPnl') delete trade[key]
  }
  trade.netPnl = Number(trade.amounts.netPnl ?? 0)
  trade.pnl = trade.netPnl
  trade.result =
    remaining !== '0' ? 'Open' : trade.netPnl > 0 ? 'Win' : trade.netPnl < 0 ? 'Loss' : 'Break Even'
  trade.closeDate =
    remaining !== '0'
      ? ''
      : exits.reduce(
          (latest, row) =>
            !latest || compareJournalTimestamps(row.closedAt, latest) > 0 ? row.closedAt : latest,
          ''
        )
  trade.duration = trade.closeDate
    ? (Date.parse(trade.closeDate) - Date.parse(trade.openDate)) / 60000
    : 0
  trade.rMultiple = calculateRMultiple(trade.netPnl, trade.riskAmount)
}
function realization(
  trade: JournalTrade,
  input: Record<string, unknown>,
  id = identifier()
): JournalRealization {
  const amounts: Record<string, string | null> = {}
  for (const key of ['quantity', 'netPnl', 'grossPnl', 'commission', 'swap', 'fees', 'exitPrice']) {
    const raw = input[key]
    amounts[key] = raw == null || raw === '' ? null : normalizeExactDecimal(raw)
    if (raw != null && raw !== '' && amounts[key] === null)
      fail('invalid_amount', `${key} must be a plain exact decimal.`)
  }
  try {
    validateManualJournalAmounts(amounts)
  } catch (cause) {
    fail('invalid_amount', cause instanceof Error ? cause.message : 'Invalid exit amounts.')
  }
  if (!amounts.quantity || amounts.quantity === '0' || amounts.netPnl === null)
    fail('invalid_exit', 'Record a positive exit quantity and known net P&L.')
  const closedAt = text(input.closedAt, 50)
  if (journalTimestamp(closedAt) === null || Date.parse(closedAt) < Date.parse(trade.openDate))
    fail('invalid_time', 'An exit needs a timestamp at or after the entry.')
  return { id, kind: 'exit', closedAt, ...amounts } as JournalRealization
}
function selected(state: WorkspaceState, tradeId: unknown) {
  const trade = state.tables.journalTrades.find((row) => row.id === tradeId)
  if (!trade) return fail('trade_missing', 'This journal entry is unavailable.', 404)
  boundBook(state, trade.portfolioId, bookOf(trade))
  return trade
}
function checkScope(state: WorkspaceState, origin: unknown) {
  if (typeof origin !== 'string' || origin !== state.originId)
    fail('workspace_mismatch', 'This journal belongs to another browser workspace.', 404)
}

async function action(body: Record<string, unknown>): Promise<JournalActionResponse> {
  return mutateBrowserWorkspace(
    Number(body.expectedRevision),
    String(body.requestId ?? ''),
    body,
    async (state) => {
      checkScope(state, body.originId)
      const entries = await ledger()
      const payload = object(body.payload)
      const name = String(body.action)
      if (entries.history.length >= 20000)
        fail(
          'history_limit',
          'Export a backup before continuing; the journal history limit was reached.',
          413
        )
      let trade: JournalTrade | undefined
      let result: Record<string, unknown> = {}
      if (name === 'create-trade') {
        trade = manual(state, object(payload.trade))
        trade.id = nextId(state.tables.journalTrades)
        trade.factRevision = 1
        trade.reviewRevision = 0
        trade.reviewStatus = 'unreviewed'
        history(trade, {}, name)
        state.tables.journalTrades.push(trade)
        result = { tradeId: trade.id }
      } else if (name === 'save-mapping') {
        const mapping = validateMapping(object(payload.mapping))
        const id = String(mapping.id ?? `mapping_${identifier()}`)
        const saved = { ...mapping, id, updatedAt: now() }
        entries.mappings = [...entries.mappings.filter((row) => row.id !== id), saved]
        result = { mapping: saved }
      } else if (name === 'review-period') {
        boundBook(state, payload.portfolioId, payload.bookId)
        if (
          !['day', 'week'].includes(String(payload.period)) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(String(payload.startDate)) ||
          !Number.isFinite(Date.parse(`${payload.startDate}T00:00:00Z`))
        )
          fail('invalid_period', 'Choose a valid day or week for this review.')
        validateJournalTimezone(text(payload.timezone, 100))
        if (
          !Array.isArray(payload.includedTradeIds) ||
          payload.includedTradeIds.some((id) => {
            const row = state.tables.journalTrades.find((item) => item.id === id)
            return !row || row.portfolioId !== payload.portfolioId || bookOf(row) !== payload.bookId
          })
        )
          fail('review_scope', 'The selected review entries must belong to this book.')
        const id = [
          payload.bookId,
          payload.period,
          payload.startDate,
          payload.timezone,
          payload.currency,
          payload.strategy,
        ].join('|')
        const prior = entries.periodReviews.find((row) => row.id === id)
        const saved = {
          ...payload,
          notes: text(payload.notes),
          goals: text(payload.goals),
          id,
          revision: Number(prior?.revision ?? 0) + 1,
          updatedAt: now(),
        }
        entries.periodReviews = [...entries.periodReviews.filter((row) => row.id !== id), saved]
        entries.history.push({
          id: identifier(),
          at: now(),
          action: name,
          periodReviewId: id,
          before: prior,
          after: saved,
        })
        result = { review: saved }
      } else if (name === 'create-book') {
        fail(
          'local_engine_required',
          'Account-connected journal books require the optional local connector. Manual and paper books stay on this device.',
          501
        )
      } else {
        trade = selected(state, payload.tradeId)
        if (trade.archivedAt && name !== 'restore-trade')
          fail('trade_archived', 'Restore this entry before editing it.', 409)
        const before = snapshot(trade)
        if (name === 'archive-trade') trade.archivedAt = now()
        else if (name === 'restore-trade') delete trade.archivedAt
        else if (name === 'review-trade') {
          const review = object(payload.review)
          validateReview(review)
          Object.assign(trade, review)
          for (const key of REVIEW)
            if ((trade as unknown as Record<string, unknown>)[key] === null)
              delete (trade as unknown as Record<string, unknown>)[key]
          trade.reviewRevision = (trade.reviewRevision ?? 0) + 1
          if (review.reviewStatus === 'reviewed') trade.reviewedAt = now()
          else if (review.reviewStatus === 'unreviewed') delete trade.reviewedAt
          saveReviewRecord(trade, entries)
        } else {
          if (trade.origin && trade.origin !== 'manual')
            fail(
              'source_fact_locked',
              'Source execution facts are read-only. Edit the review instead.',
              409
            )
          if (name === 'partial-close-trade') {
            if (trade.result !== 'Open')
              fail('position_closed', 'This position is already closed.', 409)
            trade.realizations = [...(trade.realizations ?? []), realization(trade, payload)]
            recalculate(trade)
          } else if (name === 'correct-realization') {
            if (!text(payload.reason, 2000).trim())
              fail('correction_reason_required', 'Enter a reason for correcting this exit.')
            const prior = trade.realizations?.find((row) => row.id === payload.realizationId)
            if (!prior) fail('exit_missing', 'Choose an existing exit to correct.', 404)
            const replacement = realization(trade, { ...prior, ...object(payload.patch) }, prior.id)
            const closed = trade.result !== 'Open'
            trade.realizations = trade.realizations!.map((row) =>
              row.id === prior.id ? replacement : row
            )
            recalculate(trade)
            if ((trade.result !== 'Open') !== closed && payload.confirmStatusChange !== true)
              fail(
                'status_confirmation_required',
                'Confirm that this correction changes the position’s open/closed status.',
                409
              )
          } else if (['update-trade', 'close-trade'].includes(name)) {
            const patch = object(payload.patch)
            if (!text(payload.reason, 2000).trim() && name === 'update-trade')
              fail('correction_reason_required', 'Enter a reason for changing execution facts.')
            if (name === 'close-trade' && trade.result !== 'Open')
              fail('position_closed', 'This position is already closed.', 409)
            const updated = manual(state, patch, trade)
            if (name === 'close-trade' && updated.result === 'Open')
              fail('close_requires_closed_state', 'Enter the close time and known net P&L.')
            if (trade.realizations?.length) {
              if (name !== 'close-trade')
                fail(
                  'realized_facts_locked',
                  'Correct individual exits before changing a partially closed position.',
                  409
                )
              for (const key of [
                'pair',
                'direction',
                'currency',
                'quantityUnit',
                'openDate',
              ] as const)
                if (updated[key] !== trade[key])
                  fail('realized_facts_locked', 'The entry facts cannot change after an exit.', 409)
              for (const key of ['quantity', 'entryPrice'] as const)
                if (updated.amounts?.[key] !== trade.amounts?.[key])
                  fail(
                    'realized_facts_locked',
                    'The entry quantity and price cannot change after an exit.',
                    409
                  )
              const exit: Record<string, unknown> = {
                quantity: trade.remainingQuantity,
                closedAt: updated.closeDate,
                exitPrice: updated.amounts?.exitPrice,
              }
              for (const key of ['netPnl', 'grossPnl', 'commission', 'swap', 'fees'] as const) {
                const total = updated.amounts?.[key]
                const previousTotal = trade.amounts?.[key]
                exit[key] =
                  total != null && previousTotal != null
                    ? sumExactDecimals([total, negateExactDecimal(previousTotal)!])
                    : null
              }
              updated.realizations = [...trade.realizations, realization(trade, exit)]
              recalculate(updated)
            }
            Object.assign(trade, updated)
          } else
            fail(
              'unsupported_action',
              'This journal action is not supported; no saved data was changed.',
              501
            )
          const value = trade as unknown as Record<string, unknown>
          const changedReview = [...REVIEW].some(
            (key) => JSON.stringify(before[key]) !== JSON.stringify(value[key])
          )
          const changedFacts = [...new Set([...Object.keys(before), ...Object.keys(value)])].some(
            (key) =>
              !REVIEW.has(key) &&
              !['history', 'factRevision', 'reviewRevision', 'reviewedAt'].includes(key) &&
              JSON.stringify(before[key]) !== JSON.stringify(value[key])
          )
          trade.factRevision = Number(before.factRevision ?? 0) + Number(changedFacts)
          if (changedFacts) {
            trade.reviewStatus = 'unreviewed'
            delete trade.reviewedAt
          }
          if (changedReview) {
            trade.reviewRevision = Number(before.reviewRevision ?? 0) + 1
            if (trade.reviewStatus === 'reviewed') trade.reviewedAt = now()
            saveReviewRecord(trade, entries)
          }
        }
        history(trade, before, name, payload.reason)
      }
      return {
        result: { workspace: state, ...(trade ? { detail: detail(trade, entries) } : {}), result },
        records: { [LEDGER]: entries },
      }
    }
  )
}

function validateMapping(input: Record<string, unknown>) {
  const mapping = structuredClone(input)
  const columns = object(mapping.columns)
  if (!text(mapping.name, 200).trim() || Object.keys(columns).length > 40)
    fail('invalid_mapping', 'Name the mapping and select its CSV columns.')
  validateJournalTimezone(text(mapping.timezone ?? 'UTC', 100))
  for (const value of Object.values(columns)) text(value, 200)
  if (!['1', '-1'].includes(String(mapping.pnlMultiplier ?? '1')))
    fail('mapping_multiplier', 'Use an explicit P&L sign multiplier of 1 or -1.')
  if (!['positive', 'negative', 'signed'].includes(String(mapping.costConvention ?? 'positive')))
    fail('mapping_costs', 'Choose the statement’s cost sign convention.')
  return mapping
}

export async function browserJournalRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (init.signal?.aborted) throw new DOMException('Journal request cancelled', 'AbortError')
  const url = new URL(path || '/', 'https://journal.invalid')
  const body = typeof init.body === 'string' ? object(JSON.parse(init.body)) : {}
  const state = await readBrowserWorkspace()
  const origin = url.searchParams.get('originId') ?? body.originId
  if (origin !== undefined) checkScope(state, origin)
  if (url.pathname === '/' && (init.method ?? 'GET') === 'GET') {
    const entries = await ledger()
    const imports = (await traderDb.browserRecords.where('key').startsWith(IMPORT).toArray())
      .map((row) => row.value as Record<string, unknown>)
      .map((row) => ({
        id: row.id,
        originId: row.originId,
        bookId: row.bookId,
        portfolioId: row.portfolioId,
        provider: row.provider,
        expectedRevision: row.expectedRevision,
        createdAt: row.createdAt,
        status: row.status,
      }))
    return {
      originId: state.originId,
      revision: state.revision,
      books: state.books,
      ledger: entries,
      imports,
    } as T
  }
  const tradeMatch = /^\/trades\/(\d+)$/.exec(url.pathname)
  if (tradeMatch) return detail(selected(state, Number(tradeMatch[1])), await ledger()) as T
  if (url.pathname === '/actions') return action(body) as Promise<T>
  if (url.pathname === '/attachments' || url.pathname === '/chart-evidence')
    return attachment(body, url.pathname === '/chart-evidence') as Promise<T>
  if (url.pathname === '/export') {
    const profileId = Number(url.searchParams.get('portfolioId'))
    const bookId = url.searchParams.get('bookId')
    boundBook(state, profileId, bookId)
    const trades = state.tables.journalTrades.filter(
      (row) => row.portfolioId === profileId && bookOf(row) === bookId
    )
    const format = url.searchParams.get('format')
    if (format === 'csv')
      return new Blob(
        [
          filteredJournalCsv(
            trades,
            profileId,
            profile(state, profileId).currency,
            profile(state, profileId).timezone ?? 'UTC'
          ),
        ],
        { type: 'text/csv;charset=utf-8' }
      ) as T
    if (format !== 'json') fail('invalid_export', 'Choose JSON or CSV for export.')
    const entries = await ledger()
    const ids = new Set(trades.map((row) => row.id))
    const periodIds = new Set(
      entries.periodReviews.filter((row) => row.bookId === bookId).map((row) => row.id)
    )
    const owned = (row: Record<string, unknown>) =>
      row.bookId === bookId ||
      (typeof row.tradeId === 'number' && ids.has(row.tradeId)) ||
      periodIds.has(row.periodReviewId)
    const selectedLedger: JournalLedger = {
      version: entries.version,
      events: entries.events.filter(owned),
      observations: entries.observations.filter(owned),
      reviews: entries.reviews.filter(owned),
      history: entries.history.filter(owned),
      periodReviews: entries.periodReviews.filter(owned),
      mappings: [],
      batches: entries.batches.filter(owned),
      bookLinks: entries.bookLinks.filter((row) => row.portfolioId === profileId),
    }
    return new Blob(
      [
        JSON.stringify(
          {
            format: 'chartly-device-journal',
            version: 1,
            originId: state.originId,
            portfolioId: profileId,
            bookId,
            trades,
            ledger: selectedLedger,
          },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    ) as T
  }
  if (url.pathname.startsWith('/imports')) return importRequest<T>(url, body, state)
  return fail(
    'unsupported_operation',
    'This journal operation is not available in this browser yet. Your records are unchanged.',
    501
  )
}

interface StoredAttachment {
  id: string
  mimeType: string
  base64: string
  byteLength: number
  createdAt: string
  sha256: string
}
export async function readBrowserJournalAttachmentUrl(id: string): Promise<string | undefined> {
  const record = (await traderDb.browserRecords.get(`browser:journal:attachment:${id}`))?.value as
    | StoredAttachment
    | undefined
  return record ? `data:${record.mimeType};base64,${record.base64}` : undefined
}
async function attachment(
  body: Record<string, unknown>,
  chart: boolean
): Promise<JournalActionResponse> {
  const base64 = text(body.base64, Math.ceil(MAX_CHART_IMAGE_BYTES / 3) * 4)
  const mimeType = String(body.mimeType)
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    fail('invalid_image', 'Choose a PNG, JPEG or WebP image no larger than 8 MiB.')
  let binary: string
  try {
    binary = atob(base64)
    if (btoa(binary) !== base64) throw new Error()
  } catch {
    return fail('invalid_image', 'This image encoding could not be read.')
  }
  if (!binary.length || binary.length > MAX_CHART_IMAGE_BYTES)
    fail('invalid_image', 'Choose an image no larger than 8 MiB.')
  if (
    (mimeType === 'image/png' && !binary.startsWith('\x89PNG\r\n\x1a\n')) ||
    (mimeType === 'image/jpeg' && !binary.startsWith('\xff\xd8\xff')) ||
    (mimeType === 'image/webp' && !(binary.startsWith('RIFF') && binary.slice(8, 12) === 'WEBP'))
  )
    fail('invalid_image', 'The file bytes do not match the chosen image type.')
  const image = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) image[i] = binary.charCodeAt(i)
  const imageSha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', image))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  const captured = chart
    ? validateChartCapture(body.capture as unknown as ChartEvidenceCapture)
    : undefined
  return mutateBrowserWorkspace(
    Number(body.expectedRevision),
    String(body.requestId ?? ''),
    body,
    async (state) => {
      checkScope(state, body.originId)
      const target = chart ? object(body.target) : { kind: 'trade', id: body.tradeId }
      const row =
        target.kind === 'run'
          ? state.tables.practiceSessions.find((item) => item.id === target.id && !item.archivedAt)
          : selected(state, target.id)
      if (!row || row.archivedAt)
        fail('attachment_target_missing', 'The target journal entry or run is unavailable.', 404)
      const profileId = row.portfolioId
      if (chart && target.profileId !== profileId)
        fail('book_mismatch', 'This chart evidence belongs to another profile.', 409)
      if (
        target.bookId &&
        target.bookId !== (target.kind === 'run' ? `paper:${row.id}` : bookOf(row as JournalTrade))
      )
        fail('book_mismatch', 'This chart evidence belongs to another journal book.', 409)
      const id = `image_${imageSha256}`
      const dataUrl = `data:${mimeType};base64,${base64}`
      const stored: StoredAttachment = {
        id,
        mimeType,
        base64,
        byteLength: binary.length,
        sha256: imageSha256,
        createdAt: now(),
      }
      state.attachments = {
        ...state.attachments,
        [id]: { mimeType, base64, originalSource: `browser-attachment:${id}` },
      }
      const before = snapshot(row as JournalTrade)
      if (captured) {
        const { version: _version, ...capture } = captured
        const record: ChartEvidenceRecord = {
          ...capture,
          id: `evidence_${identifier()}`,
          attachmentId: id,
          imageSha256,
          annotations: text(body.annotations, 64000),
          createdAt: now(),
        }
        if ((row.chartEvidence?.length ?? 0) >= 100)
          fail(
            'attachment_limit',
            'Export a backup before adding more than 100 chart captures to one record.',
            413
          )
        row.chartEvidence = [...(row.chartEvidence ?? []), record]
      } else (row as JournalTrade).screenshotUrl = dataUrl
      if (target.kind !== 'run')
        history(row as JournalTrade, before, chart ? 'attach-chart-evidence' : 'attach-image')
      return {
        result: {
          workspace: state,
          ...(target.kind === 'trade'
            ? { detail: detail(row as JournalTrade, await ledger()) }
            : {}),
          result: { attachmentId: id },
        },
        records: { [`browser:journal:attachment:${id}`]: stored },
      }
    }
  )
}

interface BrowserImport extends StatementPreview {
  originId: string
  bookId: string
  portfolioId: number
  provider: string
  createdAt: string
  status: 'preview' | 'completed'
  source: Record<string, unknown>
  receipt?: JournalActionResponse
}
interface ImportEvent extends Record<string, unknown> {
  id: string
  eventId: string
  bookId: string
  provider: string
  type: string
  portfolioId: number
  occurredAt: string
  amounts: JournalAmounts
}
interface PreviewRow extends Record<string, unknown> {
  rowNumber: number
  action: 'new' | 'unchanged' | 'correction' | 'error'
  event?: ImportEvent
  errors: { code: string; message: string }[]
}
function csv(source: string, delimiter: string): Record<string, string>[] {
  if (new TextEncoder().encode(source).length > 8 * 1024 * 1024)
    fail('import_too_large', 'Choose a CSV up to 8 MiB.', 413)
  if (![',', ';', '\t', '|'].includes(delimiter))
    fail('invalid_delimiter', 'Choose a supported single-character delimiter.')
  const rows: string[][] = [],
    row: string[] = []
  let value = '',
    quoted = false,
    closed = false
  const finishCell = () => {
    row.push(value)
    value = ''
    closed = false
  }
  const finishRow = () => {
    finishCell()
    if (row.some((cell) => cell.trim())) rows.push([...row])
    row.length = 0
    if (rows.length > 20001)
      fail('import_too_large', 'Split the statement into at most 20,000 rows.', 413)
  }
  const input = source.replace(/^\uFEFF/, '')
  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          value += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else value += char
    } else if (char === delimiter) finishCell()
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++
      finishRow()
    } else if (char === '"' && !value && !closed) quoted = true
    else {
      if (closed || char === '"') fail('invalid_csv', 'The CSV contains malformed quoted cells.')
      value += char
    }
    if (value.length > 64000 || row.length > 100)
      fail('import_too_large', 'A statement cell or row exceeds the supported limits.', 413)
  }
  if (quoted) fail('invalid_csv', 'The CSV ends inside a quoted cell.')
  if (value || row.length) finishRow()
  const headers = rows.shift()?.map((header) => header.trim()) ?? []
  if (
    !headers.length ||
    headers.some((header) => !header) ||
    new Set(headers).size !== headers.length
  )
    fail('invalid_headers', 'Use unique, nonempty CSV column headers.')
  const secret =
    /^(password|passwordhash|apikey|apisecret|token|authorization|credentials|privatekey|secret|cookie|__proto__|prototype|constructor)$/i
  if (headers.some((header) => secret.test(header.replaceAll(/[^\w]/g, ''))))
    fail('secret_columns', 'Remove credential or secret columns before importing a statement.')
  if (!rows.length) fail('empty_import', 'The statement has no data rows.')
  return rows.map((cells) => {
    if (cells.length !== headers.length)
      fail('invalid_csv', 'Every statement row must match its column headers.')
    return Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
  })
}
async function sha256(value: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
function decimal(
  raw: string | undefined,
  mapping: Record<string, unknown>,
  cost = false
): string | null {
  if (!raw?.trim()) return null
  let value = raw.trim()
  const thousands = String(mapping.thousandsSeparator ?? '')
  if (thousands) value = value.split(thousands).join('')
  const separator = String(mapping.decimalSeparator ?? '.')
  if (![',', '.'].includes(separator) || separator === thousands)
    fail('invalid_mapping', 'Choose different decimal and thousands separators.')
  if (separator !== '.') value = value.replace(separator, '.')
  if (value.startsWith('+')) value = value.slice(1)
  let normalized = normalizeExactDecimal(value)
  if (normalized === null) fail('invalid_amount', 'Mapped amounts must be plain decimals.')
  if (cost && mapping.costConvention === 'negative') normalized = negateExactDecimal(normalized)!
  if (cost && normalized.startsWith('-'))
    fail('invalid_cost', 'The cost sign does not match the chosen convention.')
  return normalized
}
function instant(raw: string, mapping: Record<string, unknown>) {
  if (journalTimestamp(raw) !== null) return raw
  return wallTimestamp(raw.trim().replace(' ', 'T'), String(mapping.timezone ?? 'UTC'))
}
function normalizeImportRow(
  raw: Record<string, string>,
  body: Record<string, unknown>,
  mapping: Record<string, unknown>,
  rowNumber: number,
  sourceHash: string
): ImportEvent {
  const columns = object(mapping.columns)
  const field = (name: string) => text(raw[String(columns[name] ?? name)] ?? '').trim()
  const eventId = field('eventId')
  if (!eventId || eventId.length > 300)
    fail('event_id_required', 'Map a stable event ID for each statement row.')
  const type = field('eventType').toLowerCase() || 'trade'
  if (!['trade', 'deposit', 'withdrawal', 'fee'].includes(type))
    fail(
      'execution_import_format',
      'Browser imports currently accept whole-trade rows, deposits, withdrawals and standalone fees. Keep entry/exit execution statements for the local engine.'
    )
  const amounts: JournalAmounts = {}
  for (const key of AMOUNTS) {
    const declaredZero =
      mapping.missingCostPolicy === 'declared-zero' && ['commission', 'swap', 'fees'].includes(key)
    amounts[key] =
      decimal(field(key), mapping, ['commission', 'fees'].includes(key)) ??
      (declaredZero ? '0' : null)
  }
  for (const key of ['netPnl', 'grossPnl'] as const)
    if (amounts[key] != null && mapping.pnlMultiplier === '-1')
      amounts[key] = negateExactDecimal(amounts[key]!)
  if (
    amounts.netPnl == null &&
    ['grossPnl', 'commission', 'swap', 'fees'].every(
      (key) => amounts[key as keyof JournalAmounts] != null
    )
  )
    amounts.netPnl = sumExactDecimals([
      amounts.grossPnl!,
      negateExactDecimal(amounts.commission!)!,
      amounts.swap!,
      negateExactDecimal(amounts.fees!)!,
    ])
  validateManualJournalAmounts(amounts)
  const currency = field('currency') || String(mapping.currency ?? '').toUpperCase()
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(currency))
    fail('invalid_currency', 'Map a native currency or asset code.')
  if (!mapping.allowMixedCurrencies && mapping.currency && currency !== mapping.currency)
    fail(
      'currency_mismatch',
      'This row has a different currency. Review the mixed-currency option.'
    )
  const occurredAt = instant(field('occurredAt') || field('closedAt') || field('openedAt'), mapping)
  const event: ImportEvent = {
    id: JSON.stringify([body.bookId, body.provider, eventId]),
    eventId,
    type,
    bookId: String(body.bookId),
    portfolioId: Number(body.portfolioId),
    provider: String(body.provider),
    occurredAt,
    currency,
    quantityUnit: field('quantityUnit') || mapping.quantityUnit || 'units',
    amounts,
    positionId: field('positionId') || eventId,
    symbol: field('symbol'),
    side: field('side'),
    strategy: field('strategy') || 'Imported',
    notes: field('notes'),
    orderId: field('orderId'),
    decisionId: field('decisionId'),
    source: { rowNumber, sourceHash, timezone: mapping.timezone, raw },
  }
  if (type === 'trade') {
    if (
      !event.symbol ||
      !['Buy', 'Sell'].includes(String(event.side)) ||
      !amounts.quantity ||
      amounts.quantity === '0' ||
      amounts.netPnl === null
    )
      fail(
        'invalid_trade',
        'A whole-trade row needs symbol, Buy/Sell, positive quantity and known net P&L.'
      )
    event.openedAt = instant(field('openedAt'), mapping)
    event.closedAt = instant(field('closedAt'), mapping)
    if (compareJournalTimestamps(String(event.closedAt), String(event.openedAt)) < 0)
      fail('invalid_time', 'Close time precedes open time.')
  } else {
    const amount = decimal(field('amount'), mapping)
    if (amount === null || amount === '0')
      fail('invalid_cashflow', 'Cash and fee rows need a nonzero signed amount.')
    if (
      (type === 'deposit' && amount.startsWith('-')) ||
      (['withdrawal', 'fee'].includes(type) && !amount.startsWith('-'))
    )
      fail('invalid_cashflow', 'Deposits must be positive; withdrawals and fees must be negative.')
    event.amount = amount
  }
  return event
}
function comparable(event: Record<string, unknown>) {
  const { source: _source, ...facts } = event
  return JSON.stringify(facts)
}
function totals(events: ImportEvent[]) {
  const groups: Record<string, Record<string, string | null>> = {}
  const grouped = new Map<string, ImportEvent[]>()
  for (const event of events)
    grouped.set(String(event.currency), [...(grouped.get(String(event.currency)) ?? []), event])
  for (const [currency, rows] of grouped) {
    const trades = rows.filter((row) => row.type === 'trade')
    const values: Record<string, string | null> = {}
    for (const key of ['netPnl', 'grossPnl', 'commission', 'swap', 'fees'] as const)
      values[key] = trades.every((row) => row.amounts[key] != null)
        ? sumExactDecimals(trades.map((row) => row.amounts[key]!))
        : null
    for (const [key, type] of [
      ['deposits', 'deposit'],
      ['withdrawals', 'withdrawal'],
      ['unallocatedFees', 'fee'],
    ])
      values[key] = sumExactDecimals(
        rows.filter((row) => row.type === type).map((row) => String(row.amount))
      )
    groups[currency] = values
  }
  return { byCurrency: groups }
}
async function previewImport(
  body: Record<string, unknown>,
  state: WorkspaceState
): Promise<BrowserImport> {
  checkScope(state, body.originId)
  const book = boundBook(state, body.portfolioId, body.bookId)
  if (book.kind !== 'manual')
    fail(
      'import_destination',
      'Import a statement into an explicit manual book; paper history is generated by the paper engine.'
    )
  if (body.expectedRevision !== state.revision)
    fail('preview_stale', 'The journal changed. Reload before reviewing this import.', 409)
  const provider = text(body.provider, 150).trim()
  if (!provider)
    fail('provider_required', 'Name the statement source so repeated imports can be matched.')
  if ((await traderDb.browserRecords.where('key').startsWith(IMPORT).count()) >= 250)
    fail(
      'import_limit',
      'Export a backup before starting more than 250 retained statement reviews.',
      413
    )
  const mapping = validateMapping(object(body.mapping))
  const source = text(body.csvText, 8 * 1024 * 1024)
  const sourceHash = await sha256(source)
  const rawRows = csv(source, String(mapping.delimiter ?? ','))
  const entries = await ledger()
  const previousEvents = new Map(entries.events.map((row) => [row.id, row]))
  const seen = new Set<string>()
  const rows: PreviewRow[] = rawRows.map((raw, index) => {
    try {
      const event = normalizeImportRow(raw, { ...body, provider }, mapping, index + 2, sourceHash)
      if (seen.has(event.id))
        fail('duplicate_event_id', 'Each event ID must appear only once in a statement.')
      seen.add(event.id)
      const previous = previousEvents.get(event.id)
      return {
        rowNumber: index + 2,
        event,
        action: !previous
          ? 'new'
          : comparable(previous) === comparable(event)
            ? 'unchanged'
            : 'correction',
        errors: [],
      }
    } catch (cause) {
      return {
        rowNumber: index + 2,
        action: 'error',
        errors: [
          {
            code: cause instanceof LocalStorageError ? cause.code : 'journal.invalid_row',
            message:
              cause instanceof Error ? cause.message : 'This statement row cannot be accepted.',
          },
        ],
      }
    }
  })
  const counts = { new: 0, unchanged: 0, correction: 0, error: 0, conflict: 0 }
  for (const row of rows) counts[row.action]++
  const projected = new Map(
    entries.events
      .filter((row) => row.bookId === body.bookId && row.provider === provider)
      .map((row) => [String(row.id), row as ImportEvent])
  )
  for (const row of rows) if (row.event) projected.set(row.event.id, row.event)
  return {
    id: `import_${identifier()}`,
    originId: state.originId,
    bookId: String(body.bookId),
    portfolioId: Number(body.portfolioId),
    provider,
    expectedRevision: state.revision,
    createdAt: now(),
    status: 'preview',
    source: structuredClone(body),
    preview: {
      rows,
      counts,
      totals: totals([...projected.values()]),
      canCommit: counts.error === 0,
      requiresCorrectionConfirmation: counts.correction > 0,
      sourceHash,
      mapping,
      context: { bookId: body.bookId, portfolioId: body.portfolioId, provider },
    },
  }
}
function projectImport(
  event: ImportEvent,
  state: WorkspaceState,
  previous?: JournalTrade,
  newId?: number
): JournalTrade {
  const amounts = { ...event.amounts }
  const at = String(event.occurredAt)
  const cash = event.type !== 'trade'
  const amount = cash ? String(event.amount) : amounts.netPnl
  if (cash) amounts.netPnl = event.type === 'fee' ? String(event.amount) : null
  const value = Number(amount ?? 0)
  return {
    ...previous,
    id: previous?.id ?? newId ?? nextId(state.tables.journalTrades),
    portfolioId: event.portfolioId,
    journalBookId: event.bookId,
    origin: 'imported',
    externalId: event.id,
    positionKey: event.id,
    sourceEventKeys: [event.id],
    openDate: cash ? at : String(event.openedAt),
    closeDate: cash ? at : String(event.closedAt),
    timeframe: '',
    pair: String(event.symbol ?? ''),
    strategy: previous?.strategy ?? String(event.strategy),
    direction: event.side === 'Sell' ? 'Sell' : 'Buy',
    lots: Number(amounts.quantity ?? 0),
    result: value > 0 ? 'Win' : value < 0 ? 'Loss' : 'Break Even',
    rr: previous?.rr ?? 0,
    sl: previous?.sl ?? 0,
    tp: previous?.tp ?? 0,
    pnl: value,
    netPnl: value,
    amounts,
    currency: String(event.currency),
    quantityUnit: String(event.quantityUnit),
    sourceTimezone: String(object(event.source).timezone ?? 'UTC'),
    eventType: event.type as JournalTrade['eventType'],
    ...(cash ? { cashflowAmount: String(event.amount) } : {}),
    technicalNotes: previous?.technicalNotes ?? '',
    emotionalNotes: previous?.emotionalNotes ?? '',
    otherNotes: previous?.otherNotes ?? String(event.notes ?? ''),
    duration: cash
      ? 0
      : (Date.parse(String(event.closedAt)) - Date.parse(String(event.openedAt))) / 60000,
    factRevision: (previous?.factRevision ?? 0) + 1,
    reviewStatus: 'unreviewed',
    reviewRevision: previous?.reviewRevision ?? 0,
  }
}
async function importRequest<T>(
  url: URL,
  body: Record<string, unknown>,
  state: WorkspaceState
): Promise<T> {
  if (url.pathname === '/imports/preview') {
    const preview = await previewImport(body, state)
    await traderDb.browserRecords.put({ key: IMPORT + preview.id, value: preview })
    return preview as T
  }
  const match = /^\/imports\/([^/]+)(?:\/(commit|repreview))?$/.exec(url.pathname)
  if (!match) return fail('import_missing', 'This saved import is unavailable.', 404)
  const saved = (await traderDb.browserRecords.get(IMPORT + decodeURIComponent(match[1])))?.value as
    | BrowserImport
    | undefined
  if (!saved || saved.originId !== state.originId)
    return fail('import_missing', 'This saved import is unavailable.', 404)
  if (!match[2]) return saved as T
  if (match[2] === 'repreview') {
    if (saved.status !== 'preview')
      fail(
        'import_completed',
        'This statement was already saved. Start another review for new data.',
        409
      )
    const preview = await previewImport(
      { ...saved.source, expectedRevision: body.expectedRevision },
      state
    )
    await traderDb.browserRecords.put({ key: IMPORT + preview.id, value: preview })
    return preview as T
  }
  return mutateBrowserWorkspace(
    Number(body.expectedRevision),
    String(body.requestId ?? ''),
    { importId: saved.id, ...body },
    async (current) => {
      if (saved.status !== 'preview' || saved.expectedRevision !== body.expectedRevision)
        fail('preview_stale', 'This import already completed or needs a fresh comparison.', 409)
      if (!saved.preview.canCommit)
        fail('invalid_import', 'Correct every rejected row before importing.')
      if (saved.preview.counts.correction > 0 && body.acceptCorrections !== true)
        fail(
          'correction_confirmation',
          'Review and explicitly accept source corrections before saving.',
          409
        )
      boundBook(current, saved.portfolioId, saved.bookId)
      const entries = await ledger()
      const events = new Map(entries.events.map((event) => [event.id, event]))
      const positions = new Map(
        current.tables.journalTrades
          .filter((row) => row.positionKey)
          .map((row) => [row.positionKey!, row])
      )
      let nextTradeId =
        current.tables.journalTrades.reduce((highest, row) => Math.max(highest, row.id ?? 0), 0) + 1
      const changes = (saved.preview.rows as PreviewRow[]).filter(
        (row) => row.event && row.action !== 'unchanged'
      )
      if (entries.observations.length + changes.length > 100000)
        fail(
          'observation_limit',
          'Export a backup before adding more than 100,000 source observations.',
          413
        )
      let changed = 0
      for (const row of changes) {
        if (!row.event || row.action === 'unchanged') continue
        const event = row.event
        const previousEvent = events.get(event.id)
        const previous = positions.get(event.id)
        if (
          previous &&
          (previous.portfolioId !== saved.portfolioId || bookOf(previous) !== saved.bookId)
        )
          fail('book_mismatch', 'A saved source event belongs to another book.', 409)
        if (
          !previous &&
          (current.tables.journalTrades.length >= 100000 || !Number.isSafeInteger(nextTradeId))
        )
          fail('entry_limit', 'Export a backup before adding more journal entries.', 413)
        const trade = projectImport(event, current, previous, previous ? undefined : nextTradeId++)
        delete trade.reviewedAt
        history(trade, previous ? snapshot(previous) : {}, 'statement-import')
        if (previous) Object.assign(previous, trade)
        else current.tables.journalTrades.push(trade)
        positions.set(event.id, trade)
        events.set(event.id, event)
        entries.observations.push({
          id: identifier(),
          at: now(),
          tradeId: trade.id,
          previous: previousEvent,
          event: structuredClone(event),
        })
        changed++
      }
      entries.events = [...events.values()]
      const result = {
        changedEvents: changed,
        changedPositions: changed,
        counts: saved.preview.counts,
        totals: saved.preview.totals,
        bookId: saved.bookId,
      }
      const response: JournalActionResponse = { workspace: current, result }
      entries.batches.push({ id: saved.id, at: now(), ...result })
      return {
        result: response as T,
        records: {
          [LEDGER]: entries,
          [IMPORT + saved.id]: { ...saved, status: 'completed', receipt: response },
        },
      }
    }
  )
}
