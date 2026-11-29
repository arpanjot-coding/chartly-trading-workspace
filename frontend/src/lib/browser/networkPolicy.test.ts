import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reportClientError } from '@/utils/errorReporter'
import { installBrowserNetworkPolicy } from './networkPolicy'

beforeEach(() => vi.stubEnv('VITE_CHARTLY_RUNTIME', 'browser'))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('blocks private legacy requests before network transport while allowing public market data', async () => {
  const transport = vi.fn().mockResolvedValue(new Response('{}'))
  vi.stubGlobal('fetch', transport)
  installBrowserNetworkPolicy()
  await expect(
    fetch('/api/local/v1/connectors', { method: 'POST', body: '{"secret":"never-upload"}' })
  ).rejects.toMatchObject({ code: 'browser.local_connector_required' })
  await expect(fetch('/auth/session-status')).rejects.toMatchObject({ status: 501 })
  await expect(
    fetch('/admin/api/errors/client', { method: 'POST', body: 'private-stack' })
  ).rejects.toMatchObject({ status: 501 })
  await expect(
    fetch('/flow/api/run', { method: 'POST', body: 'private-workflow' })
  ).rejects.toMatchObject({ status: 501 })
  reportClientError({ message: 'private journal detail', stack: 'private-stack' })
  expect(transport).not.toHaveBeenCalled()
  await fetch('https://api.exchange.coinbase.com/products')
  expect(transport).toHaveBeenCalledTimes(1)
})

it('preserves the existing local-server networking when browser runtime is not selected', async () => {
  vi.stubEnv('VITE_CHARTLY_RUNTIME', '')
  const transport = vi.fn().mockResolvedValue(new Response('{}'))
  vi.stubGlobal('fetch', transport)
  installBrowserNetworkPolicy()
  await fetch('/api/local/v1/connectors')
  expect(transport).toHaveBeenCalledTimes(1)
})
