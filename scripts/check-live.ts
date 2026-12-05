// Operator run: `pnpm check:live`. Calls every tool against the real services and prints PASS or FAIL per tool.
// Run with `pnpm check:live` (secrets come from 1Password via .env.tpl). Needs the Hedera testnet settings; the Pyth check runs only if PYTH_API_KEY is set.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { loadConfig } from '../src/config.js'
import { createHcsMirror } from '../src/hcs.js'
import { Ledger } from '../src/ledger.js'
import { createFundServer } from '../src/server.js'
import { PolymarketClient } from '../src/venues/polymarket.js'
import { PythClient } from '../src/venues/pyth.js'
import { createHederaSaucerExecutor, SaucerSwapClient } from '../src/venues/saucerswap.js'

try {
  process.loadEnvFile('.env')
} catch {
  // settings may come from the shell
}

const dir = mkdtempSync(join(tmpdir(), 'check-live-'))
const ledgerPath = join(dir, 'paper.jsonl')
const results: Array<{ tool: string; pass: boolean; note: string }> = []
let pythTx = ''

const mirrorConfig = loadConfig({ ...process.env, ROLE: 'tywin', MODE: 'paper' })
const mirror = createHcsMirror(mirrorConfig.hedera)
const executor = mirrorConfig.hedera ? createHederaSaucerExecutor(mirrorConfig.hedera, mirrorConfig.saucer, mirrorConfig.mirrorUrl) : undefined

async function session(role: 'tywin' | 'sherlock' | 'mike') {
  const config = loadConfig({ ...process.env, ROLE: role, MODE: 'paper', LEDGER_PATH: ledgerPath })
  const server = createFundServer({
    config,
    ledger: new Ledger(ledgerPath),
    polymarket: new PolymarketClient(),
    pyth: new PythClient(config, { apiKey: config.pythApiKey, accountId: config.hedera?.accountId, privateKey: config.hedera?.privateKey }),
    saucer: new SaucerSwapClient(config.saucer, fetch, executor, config.hedera ? [config.hedera.privateKey] : []),
    mirror,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'check-live', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }
    return JSON.parse(res.content[0]!.text) as Record<string, any>
  }
}

async function check(tool: string, run: () => Promise<Record<string, any>>, note: (r: Record<string, any>) => string) {
  try {
    const r = await run()
    results.push({ tool, pass: r.ok === true, note: r.ok ? note(r) : `${r.error?.code}: ${r.error?.message}` })
    return r
  } catch (err) {
    results.push({ tool, pass: false, note: (err as Error).message })
    return { ok: false }
  }
}

const config = loadConfig({ ...process.env, ROLE: 'tywin', MODE: 'paper' })
if (!config.hedera) {
  console.error('Missing Hedera settings. Run `pnpm setup:hedera`, then `pnpm check:live` (it reads them from 1Password).')
  process.exit(1)
}

const sherlock = await session('sherlock')
const mike = await session('mike')
const tywin = await session('tywin')

const listed = await check('polymarket_list_markets', () => sherlock('polymarket_list_markets', { limit: 20 }), (r) => `${r.markets.length} markets`)
let token = ''
for (const m of listed.markets ?? []) {
  const book = await sherlock('polymarket_get_orderbook', { token_id: m.yes_token_id })
  if (book.best_bid && book.best_ask && book.best_bid > 0.005 && book.asks[0].size * book.best_ask > 50) { token = m.yes_token_id; break }
}
const book = await check('polymarket_get_orderbook', () => sherlock('polymarket_get_orderbook', { token_id: token }), (r) => `bid ${r.best_bid} ask ${r.best_ask}`)
const buy = await check('polymarket_place_order', () => sherlock('polymarket_place_order', { token_id: token, side: 'buy', size_usd: 10 }), (r) => `bought ${r.shares} at ${r.price}`)
await check('fund_get_positions', () => sherlock('fund_get_positions', {}), (r) => `cash ${r.pods[0].cash_usd}, ${r.pods[0].positions.length} position(s)`)
await sherlock('polymarket_place_order', { token_id: token, side: 'sell', size_usd: (buy.shares ?? 0) * (book.best_bid ?? 0) })
await check('fund_get_scorecard', () => tywin('fund_get_scorecard', {}), (r) => `equity ${r.equity_usd}, net P&L ${r.net_pnl_usd}, ${r.trades} trades`)
await check('fund_set_allocation', () => tywin('fund_set_allocation', { pod: 'pod_b', amount_usd: 900 }), (r) => `pod_b allocation ${r.allocation_usd}`)
await check('fund_set_halt', () => tywin('fund_set_halt', { scope: 'pod_a', on: true, reason: 'check-live' }), (r) => `halted ${r.halted}`)
// Mike: real Hedera testnet transactions on the SaucerSwap V1 USDC/HBAR pool (small budget).
const pool = await check('saucerswap_get_pool_state', () => mike('saucerswap_get_pool_state', {}), (r) => `${r.pair} reserves ${r.reserve_usdc.toFixed(0)} USDC / ${r.reserve_hbar.toFixed(0)} HBAR`)
const added = pool.ok ? await check('saucerswap_add_liquidity', () => mike('saucerswap_add_liquidity', { budget_usd: 2, rationale: 'check-live' }), (r) => `${r.lp_tokens} LP tokens, ${r.hashscan_urls.join(' ')}`) : { ok: false }
if (added.ok) {
  await check('fund_get_scorecard (pod_b)', () => mike('fund_get_scorecard', {}), (r) => `equity ${r.equity_usd}, costs ${r.costs_usd}`)
  await check('saucerswap_remove_liquidity', () => mike('saucerswap_remove_liquidity', { lp_tokens: added.lp_tokens }), (r) => `got ${r.usdc_out} USDC and ${r.hbar_out} HBAR, ${r.hashscan_urls.join(' ')}`)
}

if (config.pythApiKey) {
  const pyth = await check('pyth_pay_price_update', () => mike('pyth_pay_price_update', {}), (r) => `paid ${r.fee_hbar} HBAR, HBAR/USD ${r.price_usd}, ${r.hashscan_url}`)
  pythTx = pyth.tx_hash ?? ''
} else {
  results.push({ tool: 'pyth_pay_price_update', pass: true, note: 'skipped (no PYTH_API_KEY)' })
}

// The events above were mirrored to the topic. Read the newest one back from the public mirror node.
await new Promise((r) => setTimeout(r, 6000))
await check('hcs_topic_readback', async () => {
  const res = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/topics/${config.hedera!.topicId}/messages?limit=1&order=desc`)
  const body = (await res.json()) as { messages?: Array<{ sequence_number: number; message: string }> }
  const last = body.messages?.[0]
  if (!last) return { ok: false, error: { code: 'UPSTREAM_ERROR', message: 'topic has no messages' } }
  return { ok: true, seq: last.sequence_number, text: Buffer.from(last.message, 'base64').toString().slice(0, 80) }
}, (r) => `latest message #${r.seq}: ${r.text}`)
mirror.close()
executor?.close()

mkdirSync('e2e/proof', { recursive: true })
writeFileSync('e2e/proof/live.json', JSON.stringify({ tx_hash: pythTx, topic_id: config.hedera.topicId }, null, 2))
rmSync(dir, { recursive: true, force: true })

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.tool.padEnd(26)} ${r.note}`)
console.log(`HashScan topic: https://hashscan.io/testnet/topic/${config.hedera.topicId}`)
const failed = results.filter((r) => !r.pass).length
console.log(failed === 0 ? `\nAll ${results.length} tools PASS` : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
