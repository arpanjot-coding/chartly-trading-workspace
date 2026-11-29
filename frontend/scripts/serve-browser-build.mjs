/** Local verification of the exact static build and Vercel routes; no trading backend. */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(new URL('../dist/', import.meta.url)))
const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'))
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.xml': 'application/xml' }
const port = Number(process.env.CHARTLY_BROWSER_PORT ?? 5199)
const appRoots = config.rewrites.map(({ source }) => source.replace('/:path*', ''))
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1')
    const pathname = decodeURIComponent(url.pathname)
    for (const { key, value } of config.headers[0].headers) response.setHeader(key, value)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end('No server-side data storage')
      return
    }
    if (pathname === '/demo' || pathname.startsWith('/demo/')) {
      response.writeHead(308, { Location: '/workspace' }).end()
      return
    }
    let relative = appRoots.some((item) => pathname === item || pathname.startsWith(`${item}/`))
      ? 'app.html' : pathname.replace(/^\/+/, '')
    let target = path.resolve(root, relative)
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error('Invalid path')
    if ((await stat(target)).isDirectory()) { relative = path.join(relative, 'index.html'); target = path.join(target, 'index.html') }
    const data = await readFile(target)
    response.setHeader('Content-Type', `${types[path.extname(target)] ?? 'application/octet-stream'}`)
    response.writeHead(200).end(request.method === 'HEAD' ? undefined : data)
  } catch { response.writeHead(404).end('Not found') }
}).listen(port, '127.0.0.1', () => console.log(`Browser build: http://127.0.0.1:${port}`))
