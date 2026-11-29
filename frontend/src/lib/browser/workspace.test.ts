import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TRADER_TABLES } from '@/lib/trader/browserSnapshot'
import { traderDb } from '@/lib/trader/db'
import { browserWorkspaceRequest, mutateBrowserWorkspace, readBrowserWorkspace } from './workspace'

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  await traderDb.open()
  for (const name of TRADER_TABLES) await traderDb.table(name).clear()
  await traderDb.browserRecords.clear()
})
const put = (path: string, body: unknown) =>
  browserWorkspaceRequest(path, { method: 'PUT', body: JSON.stringify(body) })

describe('device-owned workspace transactions', () => {
  it('opens the real workspace without sign-up, sample trades or a remote request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const first = await readBrowserWorkspace()
    expect(first.tables.portfolios).toHaveLength(1)
    expect(first.tables.journalTrades).toEqual([])
    expect(first.tables.portfolios[0].chartSource).toMatchObject({
      providerId: 'coinbase',
      symbol: 'BTC-USD',
    })
    expect(await browserWorkspaceRequest('/context')).toMatchObject({
      authenticated: true,
      setupRequired: false,
      activeOriginId: first.originId,
    })
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()
  })

  it('allows only one racing writer and retains a current-state receipt without snapshot duplication', async () => {
    const state = await readBrowserWorkspace()
    const change = (name: string) =>
      mutateBrowserWorkspace(0, name, { name }, async (next) => {
        next.tables.portfolios[0].name = name
        return { result: next }
      })
    const results = await Promise.allSettled([change('first'), change('second')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect((await readBrowserWorkspace()).revision).toBe(1)
    const saved = await traderDb.browserRecords.where('key').startsWith('browser:receipt:').first()
    expect(JSON.stringify(saved)).not.toContain('portfolios')
    expect(JSON.stringify(saved).length).toBeLessThan(300)
    expect((await readBrowserWorkspace()).originId).toBe(state.originId)
  })

  it('rejects an altered retry but replays the exact request against the latest saved workspace', async () => {
    const first = await readBrowserWorkspace()
    const request = { expectedRevision: 0, requestId: 'retained', tables: first.tables }
    await put('/workspace', request)
    const second = await readBrowserWorkspace()
    second.tables.portfolios[0].name = 'Newer change'
    await put('/workspace', { expectedRevision: 1, requestId: 'newer', tables: second.tables })
    expect(await put('/workspace', request)).toMatchObject({
      revision: 2,
      tables: { portfolios: [{ name: 'Newer change' }] },
    })
    await expect(put('/workspace', { ...request, tables: second.tables })).rejects.toMatchObject({
      code: 'browser.request_conflict',
    })
  })

  it('keeps chart settings independent of journal revisions without losing concurrent metadata', async () => {
    const state = await readBrowserWorkspace()
    await put('/preferences', {
      originId: state.originId,
      requestId: 'theme',
      expectedPreferences: {},
      preferences: { theme: 'light' },
    })
    await put('/native/workspace', {
      originId: state.originId,
      namespace: 'charts',
      requestId: 'layout',
      expectedCatalogRevision: 0,
      catalog: { revision: 1, layouts: ['original chart'] },
    })
    expect((await readBrowserWorkspace()).revision).toBe(0)
    state.tables.portfolios[0].name = 'Saved journal'
    await put('/workspace', { expectedRevision: 0, requestId: 'profile', tables: state.tables })
    const current = await readBrowserWorkspace()
    expect(current.preferences).toEqual({ theme: 'light' })
    expect(current.nativeCatalogs).toMatchObject({ workspace: { charts: { revision: 1 } } })
    await expect(
      put('/native/workspace', {
        namespace: 'charts',
        requestId: 'stale-layout',
        expectedCatalogRevision: 0,
        catalog: {},
      })
    ).rejects.toMatchObject({ code: 'native.conflict' })
  })

  it('does not replace an existing portfolio or accept incomplete saves', async () => {
    const first = await readBrowserWorkspace()
    await traderDb.portfolios.update(first.tables.portfolios[0].id!, { name: 'My existing book' })
    expect((await readBrowserWorkspace()).tables.portfolios[0].name).toBe('My existing book')
    await expect(
      put('/workspace', { expectedRevision: 0, requestId: 'bad', tables: {} })
    ).rejects.toMatchObject({ code: 'workspace.invalid_tables' })
    expect((await readBrowserWorkspace()).revision).toBe(0)
  })
})
