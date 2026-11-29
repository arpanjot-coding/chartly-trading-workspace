type ModuleName = 'dataset_quality' | 'paper_engine' | 'browser_paper'
interface Pending {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}
let worker: Worker | undefined
let sequence = 0
const pending = new Map<number, Pending>()

export function stopBrowserPython() {
  worker?.terminate()
  worker = undefined
  for (const request of pending.values()) {
    clearTimeout(request.timer)
    request.reject(new Error('The local calculation stopped. Your saved data is unchanged. Retry.'))
  }
  pending.clear()
}

/** All input stays in this browser worker; only pinned runtime code is downloaded. */
export function runBrowserPython<T>(
  module: ModuleName,
  action: string,
  args: unknown[]
): Promise<T> {
  if (pending.size >= 32)
    return Promise.reject(
      new Error('The local calculation queue is busy. Wait for the current operation and retry.')
    )
  if (!worker) {
    worker = new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      const request = pending.get(data.id)
      if (!request) return
      clearTimeout(request.timer)
      pending.delete(data.id)
      if (data.error) {
        request.reject(
          Object.assign(new Error(data.error.message), {
            code: data.error.code,
            status: data.error.status,
          })
        )
      } else request.resolve(data.result)
    }
    worker.onerror = () => stopBrowserPython()
  }
  const id = ++sequence
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(stopBrowserPython, 120_000)
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
    try {
      worker!.postMessage({ id, module, action, args })
    } catch (error) {
      clearTimeout(timer)
      pending.delete(id)
      reject(error)
    }
  })
}
