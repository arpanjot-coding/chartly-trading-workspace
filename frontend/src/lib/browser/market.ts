import { type MarketCandle, MarketDataError, type MarketSymbol } from '@/api/marketData'

const unavailable = () =>
  new MarketDataError(
    'market.local_connector_required',
    'This provider requires its local connector. Choose a public crypto feed or import your own history.',
    501
  )
const intervals: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  D: 86400,
}
const venues = new Set(['binance', 'coinbase', 'kraken', 'bybit'])
const symbolCache = new Map<string, { at: number; symbols: MarketSymbol[] }>()

async function json(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok)
    throw new MarketDataError(
      'market.provider_unavailable',
      `The public feed returned ${response.status}. Choose another provider or use saved history.`,
      response.status
    )
  return response.json()
}
type ObjectRow = Record<string, unknown>
const object = (value: unknown) => value as ObjectRow
const list = (value: unknown) => (Array.isArray(value) ? value : [])

async function symbols(provider: string, signal?: AbortSignal): Promise<MarketSymbol[]> {
  const cached = symbolCache.get(provider)
  if (cached && Date.now() - cached.at < 300_000) return cached.symbols
  let rows: MarketSymbol[]
  if (provider === 'coinbase') {
    const products = list(await json('https://api.exchange.coinbase.com/products', signal))
    rows = products
      .filter((row) => object(row).status === 'online')
      .map((row) => ({
        symbol: String(object(row).id),
        exchange: 'COINBASE',
        name: String(object(row).display_name),
      }))
  } else if (provider === 'kraken') {
    const response = object(await json('https://api.kraken.com/0/public/AssetPairs', signal))
    if (list(response.error).length) throw new Error(String(list(response.error)[0]))
    rows = Object.values(object(response.result))
      .filter((row) => object(row).status === 'online')
      .map((row) => ({
        symbol: String(object(row).altname),
        exchange: 'KRAKEN',
        name: String(object(row).wsname ?? object(row).altname),
      }))
  } else if (provider === 'binance') {
    const response = object(await json('https://api.binance.com/api/v3/exchangeInfo', signal))
    rows = list(response.symbols)
      .filter((row) => object(row).status === 'TRADING')
      .map((row) => ({
        symbol: String(object(row).symbol),
        exchange: 'BINANCE',
        name: `${object(row).baseAsset}/${object(row).quoteAsset}`,
      }))
  } else {
    const response = object(
      await json(
        'https://api.bybit.com/v5/market/instruments-info?category=spot&limit=1000',
        signal
      )
    )
    if (response.retCode !== 0) throw new Error(String(response.retMsg))
    rows = list(object(response.result).list).map((row) => ({
      symbol: String(object(row).symbol),
      exchange: 'BYBIT',
      name: `${object(row).baseCoin}/${object(row).quoteCoin}`,
    }))
  }
  symbolCache.set(provider, { at: Date.now(), symbols: rows.slice(0, 5000) })
  return rows
}

export async function browserMarketRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  const url = new URL(path, 'https://market.invalid')
  const p = url.searchParams
  const provider = p.get('provider') ?? ''
  if (!venues.has(provider)) throw unavailable()
  if (url.pathname === '/symbols') {
    const query = (p.get('q') ?? '').toUpperCase()
    const rows = (await symbols(provider, signal)).filter(
      (row) => row.symbol.includes(query) || row.name.toUpperCase().includes(query)
    )
    return { symbols: rows.slice(0, 100), count: Math.min(rows.length, 100) } as T
  }
  if (url.pathname !== '/candles') throw unavailable()
  const symbol = p.get('symbol') ?? ''
  const interval = p.get('interval') ?? '1m'
  const seconds = intervals[interval]
  if (!seconds || !/^[A-Z0-9][A-Z0-9_/-]{1,30}$/.test(symbol))
    throw new MarketDataError(
      'market.invalid_selection',
      'Choose a valid symbol and interval.',
      400
    )
  const limit = Math.max(1, Math.min(1000, Number(p.get('limit') ?? 500)))
  let rows: unknown[]
  let candles: MarketCandle[]
  const make = (
    time: unknown,
    open: unknown,
    high: unknown,
    low: unknown,
    close: unknown,
    volume: unknown
  ): MarketCandle => ({
    source: provider,
    symbol,
    interval,
    openTimeMs: Number(time),
    open: String(open),
    high: String(high),
    low: String(low),
    close: String(close),
    volume: String(volume),
    utcAlignmentVerified: true,
    timeBasis: 'utc',
    receivedAt: new Date().toISOString(),
  })
  if (provider === 'coinbase') {
    if (seconds === 14400)
      throw new MarketDataError(
        'market.interval_unsupported',
        'Coinbase does not offer native 4h candles.',
        400
      )
    rows = list(
      await json(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/candles?granularity=${seconds}`,
        signal
      )
    )
    candles = rows.map((row) => {
      const c = list(row)
      return make(Number(c[0]) * 1000, c[3], c[2], c[1], c[4], c[5])
    })
  } else if (provider === 'binance') {
    rows = list(
      await json(
        `https://api.binance.com/api/v3/klines?${new URLSearchParams({ symbol, interval: interval === 'D' ? '1d' : interval, limit: String(limit) })}`,
        signal
      )
    )
    candles = rows.map((row) => {
      const c = list(row)
      return make(c[0], c[1], c[2], c[3], c[4], c[5])
    })
  } else if (provider === 'kraken') {
    const response = object(
      await json(
        `https://api.kraken.com/0/public/OHLC?${new URLSearchParams({ pair: symbol, interval: String(seconds / 60) })}`,
        signal
      )
    )
    if (list(response.error).length)
      throw new MarketDataError('market.provider_selection', String(list(response.error)[0]), 400)
    const result = object(response.result)
    rows = list(Object.entries(result).find(([key]) => key !== 'last')?.[1])
    candles = rows.map((row) => {
      const c = list(row)
      return make(Number(c[0]) * 1000, c[1], c[2], c[3], c[4], c[6])
    })
  } else {
    const response = object(
      await json(
        `https://api.bybit.com/v5/market/kline?${new URLSearchParams({ category: 'spot', symbol, interval: seconds === 86400 ? 'D' : String(seconds / 60), limit: String(limit) })}`,
        signal
      )
    )
    if (response.retCode !== 0)
      throw new MarketDataError('market.provider_selection', String(response.retMsg), 400)
    candles = list(object(response.result).list).map((row) => {
      const c = list(row)
      return make(c[0], c[1], c[2], c[3], c[4], c[5])
    })
  }
  candles.sort((a, b) => a.openTimeMs - b.openTimeMs)
  return { candles: candles.slice(-limit), count: Math.min(candles.length, limit) } as T
}
