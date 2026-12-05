// Operator run: `pnpm check:onchain [topicId]`. Reads a Hedera topic from the public mirror node (no keys),
// verifies the event chains, and checks that the page's numbers equal an independent replay of the same messages.
// The topic comes from the argument, or HEDERA_TESTNET_TOPIC_ID in .env.
import { loadConfig } from '../src/config.js'
import { fetchTopicMessages } from '../src/core/mirror.js'
import { verifyChains } from '../src/core/verify.js'
import { buildScorecard, type Marks } from '../src/scorecard.js'
import { sha256Node } from '../src/hash.js'
import type { LedgerEvent, Pod } from '../src/types.js'
import { loadBooks } from '../web/src/data.js'

try {
  process.loadEnvFile('.env')
} catch {
  // the topic may come from the argument
}

const topicId = process.argv[2] ?? process.env.HEDERA_TESTNET_TOPIC_ID
if (!topicId) {
  console.error('Usage: pnpm check:onchain <topicId>   (or set HEDERA_TESTNET_TOPIC_ID in .env)')
  process.exit(1)
}
const mirrorUrl = process.env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com'

// 1. what the page computes
const page = await loadBooks({ mirrorUrl, topicId, network: 'testnet', sha256: sha256Node })

// 2. an independent replay straight from the raw messages
const messages = await fetchTopicMessages(mirrorUrl, topicId)
const events = messages.flatMap((m) => {
  try {
    return [JSON.parse(m.text) as LedgerEvent]
  } catch {
    return []
  }
})
const lastMark = [...events].reverse().find((e) => e.type === 'mark')
const marks: Marks = new Map(Object.entries((lastMark?.data as { marks?: Record<string, number | null> } | undefined)?.marks ?? {}))
const config = loadConfig({ ROLE: 'tywin', MODE: 'paper' })
const asOf = page.asOf

const verify = await verifyChains(messages.map((m) => m.text), sha256Node)
let failed = false
const line = (ok: boolean, text: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`)
  if (!ok) failed = true
}

line(verify.ok, `chains: ${verify.checked} chained messages, ${verify.issues.length} problems, ${verify.legacy} unchained`)
for (const scope of ['pod_a', 'pod_b', 'fund'] as Array<Pod | 'fund'>) {
  const mine = buildScorecard({ events, config, marks, scope, asOf })
  const theirs = scope === 'fund' ? page.fund : page.pods[scope]
  const same = Math.abs(mine.net_pnl_usd - theirs.net_pnl_usd) < 1e-9 && Math.abs(mine.equity_usd - theirs.equity_usd) < 1e-9
  line(same, `${scope}: net P&L ${mine.net_pnl_usd.toFixed(6)}, equity ${mine.equity_usd.toFixed(6)} (page matches)`)
}
line(page.messages === messages.length, `${messages.length} messages read`)

if (failed) process.exit(1)
console.log('\nPASS page math equals scorecard')
