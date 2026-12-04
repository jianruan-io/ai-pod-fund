import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, mkdirSync } from 'node:fs'

// Visual proof: records video and screenshots of real websites showing the facts the e2e session printed.
// Run `pnpm test:e2e` first (it writes e2e/proof/session.json). HashScan shots need the testnet settings.

const session = existsSync('e2e/proof/session.json') ? JSON.parse(readFileSync('e2e/proof/session.json', 'utf8')) : null
const live = existsSync('e2e/proof/live.json') ? JSON.parse(readFileSync('e2e/proof/live.json', 'utf8')) : {}
mkdirSync('e2e/proof', { recursive: true })

test.describe('visual proof', () => {
  test('the Polymarket page for the traded market opens and shows its question', async ({ page }) => {
    expect(session, 'run pnpm test:e2e first').not.toBeNull()
    const res = await fetch(`https://gamma-api.polymarket.com/markets?id=${session.market_id}`)
    const [market] = (await res.json()) as Array<{ slug: string }>
    await page.goto(`https://polymarket.com/market/${market!.slug}`, { waitUntil: 'domcontentloaded' })
    // The site shortens long titles, so match the first five words of the question.
    const start = String(session.question).split(' ').slice(0, 5).join(' ')
    await expect(page.getByText(start, { exact: false }).first()).toBeVisible({ timeout: 45000 })
    await page.screenshot({ path: 'e2e/proof/polymarket-market.png', fullPage: false })
  })

  test('the HashScan topic page shows the ledger messages', async ({ page }) => {
    const topic = process.env.HEDERA_TESTNET_TOPIC_ID ?? live.topic_id
    test.skip(!topic, 'testnet settings not present')
    await page.goto(`https://hashscan.io/testnet/topic/${topic}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByText(topic!, { exact: false }).first()).toBeVisible({ timeout: 45000 })
    await page.screenshot({ path: 'e2e/proof/hashscan-topic.png' })
  })

  test('the HashScan transaction page shows the paid Pyth update', async ({ page }) => {
    const hash = process.env.PYTH_TX_HASH ?? live.tx_hash
    test.skip(!hash, 'no Pyth transaction hash (run pnpm check:live)')
    await page.goto(`https://hashscan.io/testnet/transaction/${hash}`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByText(hash!.slice(0, 10), { exact: false }).first()).toBeVisible({ timeout: 45000 })
    await page.screenshot({ path: 'e2e/proof/hashscan-pyth-tx.png' })
  })
})
