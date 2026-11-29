import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { traderDb } from '@/lib/trader/db'
import type {
  JournalActionResponse,
  JournalState,
} from '@/lib/trader/journalClient'
import { journalClient } from '@/lib/trader/journalClient'
import { browserJournalRequest, readBrowserJournalAttachmentUrl } from './journal'
import { readBrowserWorkspace } from './workspace'

beforeEach(async () => {
  vi.stubEnv('VITE_CHARTLY_RUNTIME', 'browser')
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Private journal requests must stay on-device')
    })
  )
  localStorage.clear()
  for (const table of traderDb.tables) await table.clear()
  await traderDb.portfolios.put({
    id: 1,
    name: 'Personal Portfolio',
    kind: 'live',
    currency: 'USD',
    startingBalance: 0,
    strategyTags: [],
    createdAt: '2026-11-02T09:00:00Z',
    updatedAt: '2026-11-02T09:00:00Z',
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
async function command(
  action: string,
  payload: Record<string, unknown>,
  options: {
    revision?: number
    requestId?: string
  } = {}
) {
  const workspace = await readBrowserWorkspace()
  return browserJournalRequest<JournalActionResponse>('/actions', {
    method: 'POST',
    body: JSON.stringify({
      action,
      payload,
      originId: workspace.originId,
      expectedRevision: options.revision ?? workspace.revision,
      requestId: options.requestId ?? crypto.randomUUID(),
    }),
  })
}
function trade(overrides: Record<string, unknown> = {}) {
  return {
    portfolioId: 1,
    journalBookId: 'manual:1',
    pair: 'EURUSD',
    direction: 'Buy',
    openDate: '2026-11-02T10:00:00Z',
    closeDate: '2026-11-02T11:00:00Z',
    result: 'Win',
    currency: 'USD',
    quantityUnit: 'lots',
    sourceTimezone: 'UTC',
    amounts: {
      quantity: '2',
      netPnl: '9.9',
      grossPnl: '10',
      commission: '0.1',
      fees: '0',
      swap: '0',
      riskAmount: '5',
      entryPrice: '1.23',
      exitPrice: '1.24',
    },
    ...overrides,
  }
}
describe('device-local journal with real IndexedDB transactions', () => {
  it('creates, reviews, edits and reopens a manual entry with exact amounts and retained history', async () => {
    const created = await command('create-trade', { trade: trade() })
    expect(created.workspace.revision).toBe(1)
    expect(created.detail?.trade).toMatchObject({
      id: 1,
      journalBookId: 'manual:1',
      origin: 'manual',
      factRevision: 1,
      amounts: { netPnl: '9.9', commission: '0.1' },
    })
    await command('review-trade', {
      tradeId: 1,
      review: { reviewStatus: 'reviewed', technicalNotes: 'Held the entry plan' },
    })
    const edited = await command('update-trade', {
      tradeId: 1,
      reason: 'Correct the broker statement amount',
      patch: { amounts: { ...created.detail!.trade.amounts, netPnl: '19.9', grossPnl: '20' } },
    })
    expect(edited.workspace.revision).toBe(3)
    expect(edited.detail?.trade).toMatchObject({
      netPnl: 19.9,
      factRevision: 2,
      reviewStatus: 'unreviewed',
      technicalNotes: 'Held the entry plan',
      reviewRevision: 1,
    })
    const reopened = await journalClient.detail(edited.workspace.originId, 1)
    expect(reopened.trade.amounts?.netPnl).toBe('19.9')
    expect(reopened.history.map((row) => row.action)).toEqual([
      'create-trade',
      'review-trade',
      'update-trade',
    ])
    expect(fetch).not.toHaveBeenCalled()
  })
  it('deduplicates an uncertain save and rejects reuse for different values', async () => {
    const requestId = crypto.randomUUID()
    const first = await command('create-trade', { trade: trade() }, { revision: 0, requestId })
    const retry = await command('create-trade', { trade: trade() }, { revision: 0, requestId })
    expect(retry).toEqual(first)
    expect((await readBrowserWorkspace()).tables.journalTrades).toHaveLength(1)
    await expect(
      command('create-trade', { trade: trade({ pair: 'GBPUSD' }) }, { revision: 0, requestId })
    ).rejects.toMatchObject({ code: 'browser.request_conflict' })
  })
  it('allows only one of two tabs to commit the same expected revision', async () => {
    const outcomes = await Promise.allSettled([
      command('create-trade', { trade: trade() }, { revision: 0 }),
      command('create-trade', { trade: trade({ pair: 'GBPUSD' }) }, { revision: 0 }),
    ])
    expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((row) => row.status === 'rejected')).toHaveLength(1)
    expect((await readBrowserWorkspace()).tables.journalTrades).toHaveLength(1)
  })
  it('rejects cross-book creation, immutable identity edits and review attempts to change economics', async () => {
    await expect(
      command('create-trade', { trade: trade({ journalBookId: 'manual:2' }) })
    ).rejects.toMatchObject({ code: 'journal.book_mismatch' })
    await command('create-trade', { trade: trade() })
    await expect(
      command('update-trade', { tradeId: 1, reason: 'Move', patch: { portfolioId: 2 } })
    ).rejects.toMatchObject({ code: 'journal.identity_is_immutable' })
    await expect(
      command('review-trade', { tradeId: 1, review: { netPnl: 999 } })
    ).rejects.toMatchObject({ code: 'journal.invalid_review' })
    expect((await readBrowserWorkspace()).revision).toBe(1)
  })
  it('archives without deleting the source and restores the entry', async () => {
    await command('create-trade', { trade: trade() })
    await command('archive-trade', { tradeId: 1 })
    await expect(
      command('update-trade', { tradeId: 1, reason: 'Edit', patch: { pair: 'GBPUSD' } })
    ).rejects.toMatchObject({ code: 'journal.trade_archived' })
    const restored = await command('restore-trade', { tradeId: 1 })
    expect(restored.detail?.trade.archivedAt).toBeUndefined()
    expect(restored.detail?.history).toHaveLength(3)
  })
  it('versions review annotations independently from execution facts', async () => {
    await command('create-trade', { trade: trade() })
    const result = await command('update-trade', {
      tradeId: 1,
      reason: 'Add context to the existing entry',
      patch: { technicalNotes: 'Waited for confirmation', chartUrl: null },
    })
    expect(result.detail?.trade).toMatchObject({
      factRevision: 1,
      reviewRevision: 1,
      technicalNotes: 'Waited for confirmation',
    })
    expect(result.detail?.trade.chartUrl).toBeUndefined()
    expect(result.detail?.review).toMatchObject({ revision: 1, reviewedFactRevision: 1 })
  })
  it('records partial exits using exact decimal arithmetic and refuses over-closing', async () => {
    await command('create-trade', {
      trade: trade({
        closeDate: '',
        result: 'Open',
        amounts: {
          quantity: '2',
          netPnl: null,
          grossPnl: null,
          commission: null,
          fees: null,
          swap: null,
        },
      }),
    })
    const first = await command('partial-close-trade', {
      tradeId: 1,
      quantity: '0.5',
      netPnl: '0.1',
      closedAt: '2026-11-02T10:15:00Z',
    })
    expect(first.detail?.trade).toMatchObject({
      remainingQuantity: '1.5',
      result: 'Open',
      amounts: { netPnl: '0.1' },
    })
    await expect(
      command('partial-close-trade', {
        tradeId: 1,
        quantity: '2',
        netPnl: '1',
        closedAt: '2026-11-02T10:30:00Z',
      })
    ).rejects.toMatchObject({ code: 'journal.over_close' })
    const last = await command('partial-close-trade', {
      tradeId: 1,
      quantity: '1.5',
      netPnl: '-0.3',
      closedAt: '2026-11-02T10:30:00Z',
    })
    expect(last.detail?.trade).toMatchObject({
      remainingQuantity: '0',
      result: 'Loss',
      amounts: { netPnl: '-0.2' },
    })
    expect(last.detail?.trade.realizations).toHaveLength(2)
  })
  it('validates times and preserves unknown amounts rather than recording false closed profits', async () => {
    await expect(
      command('create-trade', { trade: trade({ openDate: '2026-11-02T10:00:00' }) })
    ).rejects.toMatchObject({ code: 'journal.invalid_time' })
    await expect(
      command('create-trade', { trade: trade({ amounts: { quantity: '1', netPnl: null } }) })
    ).rejects.toMatchObject({ code: 'journal.unknown_result' })
    expect((await readBrowserWorkspace()).tables.journalTrades).toHaveLength(0)
  })
  it('requires confirmation to reopen a fully closed position by correcting an exit', async () => {
    await command('create-trade', {
      trade: trade({ closeDate: '', result: 'Open', amounts: { quantity: '2', netPnl: null } }),
    })
    const closed = await command('partial-close-trade', {
      tradeId: 1,
      quantity: '2',
      netPnl: '1',
      closedAt: '2026-11-02T11:00:00Z',
    })
    const id = closed.detail!.trade.realizations![0].id
    const payload = {
      tradeId: 1,
      realizationId: id,
      patch: { quantity: '1' },
      reason: 'Only half filled',
    }
    await expect(command('correct-realization', payload)).rejects.toMatchObject({
      code: 'journal.status_confirmation_required',
    })
    expect((await readBrowserWorkspace()).tables.journalTrades[0].result).toBe('Win')
    const corrected = await command('correct-realization', {
      ...payload,
      confirmStatusChange: true,
    })
    expect(corrected.detail?.trade).toMatchObject({
      remainingQuantity: '1',
      result: 'Open',
      closeDate: '',
    })
  })
  it('selects the last exit by instant when source timestamps use different UTC offsets', async () => {
    await command('create-trade', {
      trade: trade({
        openDate: '2026-11-02T08:00:00Z',
        closeDate: '',
        result: 'Open',
        amounts: { quantity: '2', netPnl: null },
      }),
    })
    await command('partial-close-trade', {
      tradeId: 1,
      quantity: '1',
      netPnl: '1',
      closedAt: '2026-11-02T11:00:00+02:00',
    })
    const closed = await command('partial-close-trade', {
      tradeId: 1,
      quantity: '1',
      netPnl: '1',
      closedAt: '2026-11-02T10:00:00Z',
    })
    expect(closed.detail?.trade.closeDate).toBe('2026-11-02T10:00:00Z')
    expect(closed.detail?.trade.duration).toBe(120)
  })
  it('saves owned period reviews and exports only the selected book', async () => {
    const saved = await command('create-trade', { trade: trade() })
    await command('review-period', {
      portfolioId: 1,
      bookId: 'manual:1',
      period: 'day',
      startDate: '2026-11-02',
      timezone: 'UTC',
      currency: 'USD',
      strategy: '',
      notes: 'One reviewed setup',
      goals: 'Keep risk stable',
      includedTradeIds: [1],
    })
    const state = await journalClient.state(saved.workspace.originId)
    expect(state.ledger.periodReviews[0]).toMatchObject({
      notes: 'One reviewed setup',
      revision: 1,
    })
    const exported = await journalClient.export(saved.workspace.originId, 1, 'manual:1', 'csv')
    expect(exported.type).toBe('text/csv;charset=utf-8')
    await expect(
      journalClient.export(saved.workspace.originId, 1, 'manual:2', 'json')
    ).rejects.toMatchObject({ code: 'journal.book_mismatch' })
  })
  it('excludes other books’ reviews from a JSON book export', async () => {
    const created = await command('create-trade', { trade: trade() })
    await command('review-trade', { tradeId: 1, review: { technicalNotes: 'Selected book note' } })
    await traderDb.portfolios.put({
      id: 2,
      name: 'Other account',
      kind: 'live',
      currency: 'USD',
      startingBalance: 0,
      createdAt: '2026-11-02T09:00:00Z',
      updatedAt: '2026-11-02T09:00:00Z',
    })
    await command('create-trade', { trade: trade({ portfolioId: 2, journalBookId: 'manual:2' }) })
    await command('review-trade', {
      tradeId: 2,
      review: { technicalNotes: 'Other book confidential note' },
    })
    const blob = await journalClient.export(created.workspace.originId, 1, 'manual:1', 'json')
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsText(blob)
    })
    expect(text).toContain('Selected book note')
    expect(text).not.toContain('Other book confidential note')
    expect(JSON.parse(text).trades).toHaveLength(1)
  })
})

async function preview(csvText: string, provider = 'my-statement') {
  const workspace = await readBrowserWorkspace()
  return journalClient.previewImport({
    originId: workspace.originId,
    expectedRevision: workspace.revision,
    portfolioId: 1,
    bookId: 'manual:1',
    provider,
    csvText,
    mapping: {
      version: 1,
      name: 'Normalized',
      columns: {},
      timezone: 'UTC',
      currency: 'USD',
      quantityUnit: 'lots',
    },
  })
}
const statement = (net = '9.9') =>
  `eventId,eventType,openedAt,closedAt,symbol,side,quantity,netPnl,currency\nfill-1,trade,2026-11-02T10:00:00Z,2026-11-02T11:00:00Z,EURUSD,Buy,2,${net},USD`
describe('reviewed browser statement imports', () => {
  it('reviews locally, commits once, recognizes repeated events and locks imported source facts', async () => {
    const review = await preview(statement())
    expect(review.preview).toMatchObject({ canCommit: true, counts: { new: 1, error: 0 } })
    expect((await readBrowserWorkspace()).tables.journalTrades).toHaveLength(0)
    const requestId = crypto.randomUUID()
    const result = await journalClient.commitImport(review.id, {
      expectedRevision: review.expectedRevision,
      requestId,
      acceptCorrections: false,
    })
    expect(result.workspace.tables.journalTrades[0]).toMatchObject({
      origin: 'imported',
      amounts: { netPnl: '9.9' },
    })
    const retry = await journalClient.commitImport(review.id, {
      expectedRevision: review.expectedRevision,
      requestId,
      acceptCorrections: false,
    })
    expect(retry).toEqual(result)
    const repeated = await preview(statement())
    expect(repeated.preview.counts).toMatchObject({ unchanged: 1, new: 0 })
    await expect(
      command('update-trade', {
        tradeId: 1,
        reason: 'Edit imported profit',
        patch: { netPnl: 900 },
      })
    ).rejects.toMatchObject({ code: 'journal.source_fact_locked' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('requires confirmation before source corrections and preserves review history', async () => {
    const initial = await preview(statement())
    await journalClient.commitImport(initial.id, {
      expectedRevision: initial.expectedRevision,
      requestId: crypto.randomUUID(),
      acceptCorrections: false,
    })
    await command('review-trade', {
      tradeId: 1,
      review: { technicalNotes: 'Do not erase this review', reviewStatus: 'reviewed' },
    })
    const correction = await preview(statement('19.9'))
    expect(correction.preview.counts.correction).toBe(1)
    await expect(
      journalClient.commitImport(correction.id, {
        expectedRevision: correction.expectedRevision,
        requestId: crypto.randomUUID(),
        acceptCorrections: false,
      })
    ).rejects.toMatchObject({ code: 'journal.correction_confirmation' })
    const corrected = await journalClient.commitImport(correction.id, {
      expectedRevision: correction.expectedRevision,
      requestId: crypto.randomUUID(),
      acceptCorrections: true,
    })
    expect(corrected.workspace.tables.journalTrades[0]).toMatchObject({
      technicalNotes: 'Do not erase this review',
      reviewStatus: 'unreviewed',
      amounts: { netPnl: '19.9' },
      factRevision: 2,
    })
    const detail = await journalClient.detail(corrected.workspace.originId, 1)
    expect(detail.history).toHaveLength(3)
    expect(detail.observations).toHaveLength(2)
  })
  it('rejects duplicate event IDs and unsupported execution rows before modifying records', async () => {
    const duplicate = await preview(`${statement()}\n${statement().split('\n')[1]}`)
    expect(duplicate.preview.canCommit).toBe(false)
    expect(duplicate.preview.counts.error).toBe(1)
    const execution = await preview(statement().replace('fill-1,trade', 'fill-1,entry'))
    expect(execution.preview.canCommit).toBe(false)
    expect((await readBrowserWorkspace()).tables.journalTrades).toHaveLength(0)
  })
  it('records deposits separately from trading P&L and returns saved import state', async () => {
    const review = await preview(
      'eventId,eventType,occurredAt,amount,currency\ndep-1,deposit,2026-11-02T09:00:00Z,1000,USD'
    )
    expect(review.preview.canCommit).toBe(true)
    const result = await journalClient.commitImport(review.id, {
      expectedRevision: review.expectedRevision,
      requestId: crypto.randomUUID(),
      acceptCorrections: false,
    })
    expect(result.workspace.tables.journalTrades[0]).toMatchObject({
      eventType: 'deposit',
      cashflowAmount: '1000',
      amounts: { netPnl: null },
    })
    const reopened = await journalClient.importPreview(review.id, result.workspace.originId)
    expect(reopened.status).toBe('completed')
    const state = await browserJournalRequest<JournalState>(
      `?originId=${result.workspace.originId}`
    )
    expect(state.imports?.[0].id).toBe(review.id)
  })
})

describe('browser journal attachment privacy', () => {
  it('retains an image and its metadata on-device and refuses executable image formats', async () => {
    const created = await command('create-trade', { trade: trade() })
    const body = {
      originId: created.workspace.originId,
      expectedRevision: created.workspace.revision,
      requestId: crypto.randomUUID(),
      tradeId: 1,
      mimeType: 'image/png',
      base64: btoa('\x89PNG\r\n\x1a\nlocal-test'),
    }
    const result = await journalClient.uploadAttachment(body)
    const id = String(result.result?.attachmentId)
    expect(await readBrowserJournalAttachmentUrl(id)).toBe(`data:image/png;base64,${body.base64}`)
    expect(result.detail?.trade.screenshotUrl).toBe(`data:image/png;base64,${body.base64}`)
    expect(result.workspace.attachments?.[id].base64).toBe(body.base64)
    await expect(
      journalClient.uploadAttachment({ ...body, mimeType: 'image/svg+xml', base64: btoa('<svg/>') })
    ).rejects.toMatchObject({ code: 'journal.invalid_image' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
