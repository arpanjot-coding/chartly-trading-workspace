import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { traderDb } from '@/lib/trader/db'
import { openLocalWorkspace } from './localWorkspace'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  localStorage.clear()
})
beforeEach(async () => {
  await traderDb.open()
  await traderDb.browserRecords.clear()
})

it('opens the public website workspace without signup or requests to an authentication backend', async () => {
  vi.stubEnv('VITE_CHARTLY_RUNTIME', 'browser')
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const first = await openLocalWorkspace()
  expect(first).toMatchObject({ authenticated: true, principal: { personal: true } })
  expect(first.principal?.uid).toMatch(/^principal_[a-f0-9]{32}$/)
  expect((await openLocalWorkspace()).principal?.uid).toBe(first.principal?.uid)
  localStorage.clear()
  expect((await openLocalWorkspace()).principal?.uid).toBe(first.principal?.uid)
  expect(fetcher).not.toHaveBeenCalled()
})

it('respects cancellation without creating a device identity', async () => {
  vi.stubEnv('VITE_CHARTLY_RUNTIME', 'browser')
  const controller = new AbortController()
  controller.abort()
  await expect(openLocalWorkspace(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(localStorage.getItem('chartly.browser.principal.v1')).toBeNull()
})
