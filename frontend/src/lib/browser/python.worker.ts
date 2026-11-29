import sessionSource from '../../../../services/browser_paper.py?raw'
import qualitySource from '../../../../services/dataset_quality.py?raw'
import engineSource from '../../../../services/paper_engine.py?raw'

interface PythonRuntime {
  loadPackage: (name: string) => Promise<unknown>
  runPython: (code: string) => unknown
  globals: { set: (key: string, value: string) => void; delete: (key: string) => void }
}
const VERSION = '314.0.8'
const runtimeURL = `https://cdn.jsdelivr.net/pyodide/v${VERSION}/full/`
let ready: Promise<PythonRuntime> | undefined
function runtime() {
  if (!ready)
    ready = (async () => {
      const { loadPyodide } = await import(/* @vite-ignore */ `${runtimeURL}pyodide.mjs`)
      const python = (await loadPyodide({ indexURL: runtimeURL })) as PythonRuntime
      await python.loadPackage('tzdata')
      python.runPython(
        'import sys, types, json\nsys.modules["services"] = types.ModuleType("services")'
      )
      for (const [name, source] of Object.entries({
        dataset_quality: qualitySource,
        paper_engine: engineSource,
        browser_paper: sessionSource,
      })) {
        python.globals.set('_module_name', `services.${name}`)
        python.globals.set('_module_source', source)
        python.runPython(
          [
            '_module = types.ModuleType(_module_name)',
            'sys.modules[_module_name] = _module',
            'setattr(sys.modules["services"], _module_name.split(".")[-1], _module)',
            'exec(compile(_module_source, _module_name, "exec"), _module.__dict__)',
          ].join('\n')
        )
      }
      python.globals.delete('_module_source')
      return python
    })().catch((error) => {
      ready = undefined
      throw error
    })
  return ready
}
// A single queue owns the interpreter. No simultaneous globals or Decimal contexts.
let queue = Promise.resolve()
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (
        !['paper_engine', 'dataset_quality', 'browser_paper'].includes(data.module) ||
        !/^[a-z][a-z_]{0,80}$/.test(data.action)
      )
        throw new Error('Invalid local calculation')
      const python = await runtime()
      python.globals.set('_request', JSON.stringify(data))
      const output = python.runPython(
        [
          '_call = json.loads(_request)',
          'try:',
          '    _value = getattr(sys.modules["services." + _call["module"]], _call["action"])(*_call["args"])',
          '    _reply = {"result": _value}',
          'except Exception as _error:',
          '    _reply = {"error": {"code": getattr(_error, "code", "browser.calculation_failed"), "status": getattr(_error, "status", 400), "message": str(_error)}}',
          'json.dumps(_reply, allow_nan=False)',
        ].join('\n')
      ) as string
      python.globals.delete('_request')
      python.runPython('del _call, _reply\n_value = None')
      self.postMessage({ id: data.id, ...JSON.parse(output) })
    } catch (error) {
      self.postMessage({
        id: data.id,
        error: {
          code: 'browser.engine_unavailable',
          status: 503,
          message:
            error instanceof Error
              ? error.message
              : 'The browser engine could not load. Reconnect and retry.',
        },
      })
    }
  })
}
