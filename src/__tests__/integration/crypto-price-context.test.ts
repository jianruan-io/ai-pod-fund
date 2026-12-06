import { describe, expect, it, afterEach } from 'vitest'
import { createMock } from '@golevelup/ts-vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createFundServer } from '../../server.js'
import { Ledger } from '../../ledger.js'
import type { PolymarketClient } from '../../venues/polymarket.js'
import type { PythClient } from '../../venues/pyth.js'
import type { SaucerSwapClient } from '../../venues/saucerswap.js'
import type { CryptoPriceClient } from '../../venues/crypto-price.js'
import type { ChainlinkFeed } from '../../venues/chainlink-feed.js'
import { buildConfig } from '../__fixtures__/builders.js'

const START = Date.parse('2026-12-05T19:00:00Z')
const dirs: string[] = []
const clients: Client[] = []

async function start(role: 'sherlock' | 'mike', spot: number, nowMs: number, chainlink?: ChainlinkFeed, priceToBeat?: (a: string, s: number) => Promise<number | undefined>) {
  const dir = mkdtempSync(join(tmpdir(), 'cpc-'))
  dirs.push(dir)
  // 60 one-minute candles before the start, then the window itself; closes wobble 0.05%
  const candles = Array.from({ length: 75 }, (_, i) => {
    const t = START / 1000 - 60 * 60 + i * 60
    const px = 1000 * (1 + (i % 2 === 0 ? 0.0005 : -0.0005))
    return { t, open: i === 60 ? 1000 : px, close: px }
  })
  const cryptoPrice = createMock<CryptoPriceClient>({ spot: async () => spot, candles: async () => candles })
  const config = buildConfig({ role, ledgerPath: join(dir, 'l.jsonl') })
  const server = createFundServer({
    config, ledger: new Ledger(config.ledgerPath), polymarket: createMock<PolymarketClient>(), pyth: createMock<PythClient>(),
    saucer: createMock<SaucerSwapClient>(), mirror: { configured: false, post: async () => {}, close: () => {} }, cryptoPrice, chainlink, priceToBeat: priceToBeat as never, now: () => nowMs,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 't', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
  clients.push(client)
  return client
}
const ask = async (c: Client, args: Record<string, unknown>) =>
  JSON.parse(((await c.callTool({ name: 'crypto_price_context', arguments: args })) as any).content[0].text) as Record<string, any>
const window = { asset: 'ETH', window_start: '2026-12-05T19:00:00Z', window_end: '2026-12-05T19:15:00Z' }

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()))
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('crypto_price_context', () => {
  it('uses the Chainlink start and live price when both are known, and says so', async () => {
    // Coinbase says 996 against a start of 1000; Chainlink says 1001 against a start of 1000, so the call flips
    const feed: ChainlinkFeed = { spot: () => 1001, twapAt: () => 1000, close: () => {} }
    const c = await start('sherlock', 996, START + 13 * 60_000, feed)
    const res = await ask(c, window)
    expect(res.source).toContain('Chainlink')
    expect(res.start_price).toBe(1000)
    expect(res.spot).toBe(1001)
    expect(res.p_up).toBeGreaterThan(0.5)
  })
  it('uses Polymarket\'s published start line when the live feed has no start price yet (a freshly started server)', async () => {
    const feed: ChainlinkFeed = { spot: () => 1001, twapAt: () => undefined, ready: async () => {}, close: () => {} }
    const c = await start('sherlock', 996, START + 13 * 60_000, feed, async () => 1000)
    const res = await ask(c, window)
    expect(res.source).toContain('Chainlink')
    expect(res.start_price).toBe(1000)
    expect(res.spot).toBe(1001)
  })
  it('waits for the first live Chainlink price on a cold start', async () => {
    let price: number | undefined
    const feed: ChainlinkFeed = { spot: () => price, twapAt: () => 1000, ready: async () => { price = 1002 }, close: () => {} }
    const c = await start('sherlock', 996, START + 13 * 60_000, feed)
    const res = await ask(c, window)
    expect(res.spot).toBe(1002)
    expect(res.source).toContain('Chainlink')
  })
  it('falls back to Coinbase for both ends when the Chainlink start price is not known yet', async () => {
    const feed: ChainlinkFeed = { spot: () => 1001, twapAt: () => undefined, close: () => {} }
    const c = await start('sherlock', 996, START + 13 * 60_000, feed)
    const res = await ask(c, window)
    expect(res.source).toContain('Coinbase')
    expect(res.spot).toBe(996)
    expect(res.p_down).toBeGreaterThan(0.95)
  })
  it('gives Down a high chance when the price is below the start with two minutes left', async () => {
    const c = await start('sherlock', 996, START + 13 * 60_000)
    const res = await ask(c, window)
    expect(res.ok).toBe(true)
    expect(res.start_price).toBe(1000)
    expect(res.p_down).toBeGreaterThan(0.95)
    expect(res.confidence_down).toBeLessThanOrEqual(0.97)
    expect(res.seconds_left).toBe(120)
  })
  it('says 50 / 50 before the window starts', async () => {
    const c = await start('sherlock', 1000, START - 60_000)
    const res = await ask(c, window)
    expect(res.ok).toBe(true)
    expect(res.note).toMatch(/50 \/ 50/)
  })
  it('refuses a window that already ended', async () => {
    const c = await start('sherlock', 1000, START + 20 * 60_000)
    expect((await ask(c, window)).ok).toBe(false)
  })
  it('is not available to mike', async () => {
    const c = await start('mike', 1000, START + 5 * 60_000)
    const res = await ask(c, window)
    expect(res.ok).toBe(false)
  })
})
