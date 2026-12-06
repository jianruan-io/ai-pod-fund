// Demo run: `pnpm demo:onchain`. Creates a fresh Hedera testnet topic, runs a short paper and testnet fund session
// into it (every event is posted to the topic first), and prints the page link. Uses a temp ledger, so nothing local
// is needed. Secrets come from .env (copy .env.example and fill it); the key never leaves this process.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client as HederaClient, PrivateKey, TopicCreateTransaction } from '@hiero-ledger/sdk'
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

const account = process.env.HEDERA_TESTNET_ACCOUNT_ID
const key = process.env.HEDERA_TESTNET_PRIVATE_KEY
if (!account || !key) {
  console.error('Missing Hedera settings. Copy .env.example to .env and fill it')
  process.exit(1)
}

const hedera = HederaClient.forTestnet()
hedera.setOperator(account, PrivateKey.fromStringECDSA(key))
const created = await new TopicCreateTransaction().setTopicMemo('ai-pod-fund demo').execute(hedera)
const topicId = (await created.getReceipt(hedera)).topicId!.toString()
hedera.close()
console.log(`topic created: ${topicId}  https://hashscan.io/testnet/topic/${topicId}`)
process.env.HEDERA_TESTNET_TOPIC_ID = topicId

const dir = mkdtempSync(join(tmpdir(), 'demo-onchain-'))
const ledgerPath = join(dir, 'paper.jsonl')
const base = loadConfig({ ...process.env, ROLE: 'tywin', MODE: 'paper', LEDGER_PATH: ledgerPath })
const mirror = createHcsMirror(base.hedera)
const executor = createHederaSaucerExecutor(base.hedera!, base.saucer, base.mirrorUrl)

async function session(role: 'tywin' | 'sherlock' | 'mike') {
  const config = loadConfig({ ...process.env, ROLE: role, MODE: 'paper', LEDGER_PATH: ledgerPath })
  const server = createFundServer({
    config,
    ledger: new Ledger(ledgerPath),
    polymarket: new PolymarketClient(),
    pyth: new PythClient(config, {}),
    saucer: new SaucerSwapClient(config.saucer, fetch, executor, [key!]),
    mirror,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'demo-onchain', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }
    return JSON.parse(res.content[0]!.text) as Record<string, any>
  }
}

const tywin = await session('tywin')
const sherlock = await session('sherlock')
const mike = await session('mike')
const step = (label: string, r: Record<string, any>) => console.log(`${r.ok === false ? 'FAIL' : 'ok  '} ${label}${r.ok === false ? ` ${r.error?.code}: ${r.error?.message}` : ''}`)

step('tywin scorecard (first mark)', await tywin('fund_get_scorecard'))

const listed = await sherlock('polymarket_list_markets', { limit: 20 })
for (const m of listed.markets ?? []) {
  const book = await sherlock('polymarket_get_orderbook', { token_id: m.yes_token_id })
  if (book.best_ask && book.best_bid && book.best_bid > 0.005 && book.asks[0].size * book.best_ask > 11 && book.bids[0].size * book.best_bid > 11) {
    step(`sherlock buys $10 of "${m.question}"`, await sherlock('polymarket_place_order', { token_id: m.yes_token_id, side: 'buy', size_usd: 10, rationale: 'demo run' }))
    break
  }
}

step('mike adds $2 of liquidity', await mike('saucerswap_add_liquidity', { budget_usd: 2, rationale: 'demo run' }))
step('tywin scorecard (mark after trades)', await tywin('fund_get_scorecard'))
const positions = await mike('fund_get_positions')
const lp = positions.pods?.[0]?.liquidity?.[0]?.lp_tokens
if (lp) step('mike removes the liquidity', await mike('saucerswap_remove_liquidity', { lp_tokens: lp, rationale: 'demo run' }))
step('tywin scorecard (final mark)', await tywin('fund_get_scorecard'))

mirror.close()
executor.close?.()
console.log(`\nPage: pnpm web:preview, then open http://127.0.0.1:4173/?topic=${topicId}`)
process.exit(0)
