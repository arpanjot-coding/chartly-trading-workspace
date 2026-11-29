/** Explicit build target. A failed server request never silently changes storage ownership. */
export function isBrowserRuntime(): boolean {
  return import.meta.env.VITE_CHARTLY_RUNTIME === 'browser'
}

/** Device-local namespace, not an authentication credential for a server. */
export function browserPrincipalId(): string {
  const key = 'chartly.browser.principal.v1'
  const saved = localStorage.getItem(key)
  if (saved && /^principal_[a-f0-9]{32}$/.test(saved)) return saved
  const value = `principal_${crypto.randomUUID().replaceAll('-', '')}`
  localStorage.setItem(key, value)
  return value
}

/** Recover the namespace from IDB when cookies/localStorage alone were cleared. */
export async function openBrowserIdentity(): Promise<string> {
  const { traderDb } = await import('@/lib/trader/db')
  return traderDb.transaction('rw', traderDb.browserRecords, async () => {
    const record = await traderDb.browserRecords.get('browser:identity')
    const saved = record?.value
    if (typeof saved === 'string' && /^principal_[a-f0-9]{32}$/.test(saved)) {
      localStorage.setItem('chartly.browser.principal.v1', saved)
      return saved
    }
    const value = browserPrincipalId()
    await traderDb.browserRecords.put({ key: 'browser:identity', value })
    return value
  })
}
