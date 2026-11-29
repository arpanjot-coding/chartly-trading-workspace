import { isBrowserRuntime } from './runtime'

export function localEngineRequired(): Error {
  return Object.assign(
    new Error(
      'This operation needs a local connector. The browser edition has not sent your data or credentials to a server.'
    ),
    { code: 'browser.local_connector_required', status: 501 }
  )
}

/** Fail closed if a legacy server-only feature is called in the browser edition. */
export function installBrowserNetworkPolicy() {
  if (!isBrowserRuntime()) return
  const original = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (
      !['GET', 'HEAD'].includes(method) ||
      (url.origin === window.location.origin &&
        /(?:^|\/)(?:api|auth|socket\.io|custom-indicators)(?:\/|$)/.test(url.pathname))
    )
      return Promise.reject(localEngineRequired())
    return original(input, init)
  }
}
