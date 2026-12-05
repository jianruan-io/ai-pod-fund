// Operator run: proves a paper Polymarket position settles into realized P&L.
//   pnpm check:settlement open     opens a $10 paper position in a market that ends soon
//   pnpm check:settlement status   after the market ends: PASS only if it closed at 1 or 0 with the right P&L
// Uses a persistent ledger (data/settlement.jsonl) so the two commands can run hours apart. No keys needed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { loadConfig } from '../src/config.js'
import { createHcsMirror } from '../src/hcs.js'
import { Ledger } from '../src/ledger.js'
import { createFundServer } from '../src/server.js'
import { PolymarketClient } from '../src/venues/polymarket.js'
import { PythClient } from '../src/venues/pyth.js'
import { SaucerSwapClient } from '../src/venues/saucerswap.js'

const LEDGER = 'data/settlement.jsonl'
const STATE = 'data/settlement-state.json'
const command = process.argv[2]
if (command !== 'open' && command !== 'status') {
  console.error('Usage: pnpm check:settlement open | status')
  process.exit(1)
}

const config = loadConfig({ ...process.env, ROLE: 'sherlock', MODE: 'paper', LEDGER_PATH: LEDGER })
const server = createFundServer({
  config,
  ledger: new Ledger(LEDGER),
  polymarket: new PolymarketClient(),
  pyth: new PythClient(config, {}),
  saucer: new SaucerSwapClient(config.saucer),
  mirror: createHcsMirror(undefined),
})
const [a, b] = InMemoryTransport.createLinkedPair()
const client = new Client({ name: 'check-settlement', version: '1' })
await Promise.all([server.connect(a), client.connect(b)])
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }
  return JSON.parse(res.content[0]!.text) as Record<string, any>
}

if (command === 'open') {
  mkdirSync('data', { recursive: true })
  const listed = await call('polymarket_list_markets', { ending_within_hours: 24, limit: 20 })
  let pick: { market: any; book: any } | undefined
  for (const m of listed.markets ?? []) {
    const book = await call('polymarket_get_orderbook', { token_id: m.yes_token_id })
    if (book.best_bid && book.best_ask && book.asks[0].size * book.best_ask > 20 && book.bids[0].size * book.best_bid > 20) {
      pick = { market: m, book }
      break
    }
  }
  if (!pick) {
    console.error('FAIL no market ending within 24 hours has a tradable book right now. Try again later.')
    process.exit(1)
  }
  const buy = await call('polymarket_place_order', { token_id: pick.market.yes_token_id, side: 'buy', size_usd: 10, rationale: 'settlement proof' })
  if (!buy.ok) {
    console.error(`FAIL could not open the position: ${buy.error?.code} ${buy.error?.message}`)
    process.exit(1)
  }
  writeFileSync(
    STATE,
    JSON.stringify({ token_id: pick.market.yes_token_id, market_id: pick.market.market_id, question: pick.market.question, end_date: pick.market.end_date, shares: buy.shares, price: buy.price, cost_usd: buy.cost_usd }, null, 2),
  )
  console.log(`OPENED ${pick.market.question}`)
  console.log(`  bought ${buy.shares} YES at ${buy.price} for $${buy.cost_usd}; market ends ${pick.market.end_date}`)
  console.log('  Run `pnpm check:settlement status` after it ends.')
} else {
  if (!existsSync(STATE)) {
    console.error('FAIL nothing opened yet. Run: pnpm check:settlement open')
    process.exit(1)
  }
  const st = JSON.parse(readFileSync(STATE, 'utf8')) as { token_id: string; question: string; end_date: string; shares: number; cost_usd: number }
  const positions = await call('fund_get_positions', {}) // settles any resolved market first
  const stillOpen = (positions.pods[0].positions as Array<{ token_id: string }>).some((p) => p.token_id === st.token_id)
  const settlement = new Ledger(LEDGER).readAll().find((e) => e.type === 'fill' && (e.data as any).kind === 'settlement' && (e.data as any).token_id === st.token_id)
  if (stillOpen || !settlement) {
    console.log(`WAIT ${st.question} has not settled yet (ends ${st.end_date}).`)
    process.exit(2)
  }
  const d = settlement.data as { payout_usd: number; won: boolean }
  const expected = d.payout_usd - st.cost_usd
  const score = await call('fund_get_scorecard', {})
  const ok = (d.payout_usd === 0 || Math.abs(d.payout_usd - st.shares) < 1e-6) && Math.abs(score.net_pnl_usd - expected) < 1e-6
  console.log(`${ok ? 'PASS settled' : 'FAIL mismatch'}  ${st.question}`)
  console.log(`  ${d.won ? 'won' : 'lost'}: payout $${d.payout_usd} on cost $${st.cost_usd}; realized P&L $${expected.toFixed(4)}; scorecard net P&L $${score.net_pnl_usd.toFixed(4)}`)
  process.exit(ok ? 0 : 1)
}
process.exit(0)
