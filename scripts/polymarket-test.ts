// Operator run, real money: `pnpm polymarket:test -- --slug <market-slug>` is a DRY RUN (reads only, places nothing).
// Add `--execute` to place ONE small market buy. Spend is capped at $2 here no matter what is passed.
// Keys come from .env.polymarket (filled once by `pnpm polymarket:env`, which only you run); nothing is printed.
import { createSecureClient, forkEnvironmentConfig, OrderSide, relayerApiKey } from '@polymarket/client'
import { privateKey } from '@polymarket/client/viem'

const CAP_USD = 2
const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2)

try {
  process.loadEnvFile('.env.polymarket')
} catch {
  // values may come from the shell
}

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(`--${name}`)
const value = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

const slug = value('slug')
const amount = Math.min(Number(value('amount') ?? '1'), CAP_USD)
const execute = flag('execute')
const key = process.env.POLYMARKET_PRIVATE_KEY
const wallet = process.env.POLYMARKET_WALLET_ADDRESS

if (!slug) {
  console.error('Usage: pnpm polymarket:test -- --slug <market-slug> [--amount 1] [--execute]')
  process.exit(1)
}
if (!key || !wallet) {
  console.error('Missing POLYMARKET_PRIVATE_KEY or POLYMARKET_WALLET_ADDRESS. Run: pnpm polymarket:env')
  process.exit(1)
}
if (!Number.isFinite(amount) || amount <= 0) {
  console.error('--amount must be a positive number')
  process.exit(1)
}

// MetaMask exports the key as 64 hex characters without 0x. Accept both; never print the key itself.
const hex = key.trim().replace(/^["']|["']$/g, '').replace(/^0x/i, '')
if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
  console.error(`POLYMARKET_PRIVATE_KEY is not a 64-character hex key (found ${hex.length} characters after removing 0x). Re-copy it into 1Password and run pnpm polymarket:env again.`)
  process.exit(1)
}
const address = wallet.trim()
if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
  console.error(`POLYMARKET_WALLET_ADDRESS is not a 0x address of 42 characters (found ${address.length}).`)
  process.exit(1)
}

const client = await createSecureClient({
  wallet: address as `0x${string}`,
  signer: privateKey(`0x${hex}` as `0x${string}`),
  // the SDK's default free Polygon RPC (polygon.drpc.org) can reject calls with 400; override with POLYGON_RPC_URL
  // a deposit (type 3) wallet sends its approvals through Polymarket's relayer, which needs this key
  ...(process.env.RELAYER_API_KEY && process.env.RELAYER_API_KEY_ADDRESS ? { apiKey: relayerApiKey({ key: process.env.RELAYER_API_KEY.trim(), address: process.env.RELAYER_API_KEY_ADDRESS.trim() }) } : {}),
  environment: forkEnvironmentConfig({ name: 'production-rpc', rpc: process.env.POLYGON_RPC_URL ?? 'https://polygon-bor-rpc.publicnode.com' }),
})

const { walletType } = client.account
console.log(`wallet ${wallet}  wallet type ${walletType}`)

const market = await client.fetchMarket({ slug })
const { yes } = market.outcomes
const assetId = market.version === 'v2' ? yes.positionId : yes.tokenId
if (!assetId) {
  console.error('This market has no tradable YES token id')
  process.exit(1)
}
console.log(`market: ${market.question ?? slug}`)
console.log(`will buy YES with up to $${amount.toFixed(2)} (cap $${CAP_USD})`)

const approvals = await client.fetchTradingApprovalsState()
console.log('trading approvals state:', show(approvals))

if (!execute) {
  console.log('\nDRY RUN: nothing was placed. Re-run with --execute to place the order.')
  process.exit(0)
}

await client.setupTradingApprovals()
const response = await client.placeMarketOrder({ assetId, side: OrderSide.BUY, amount: amount.toFixed(2) })
if (!response.ok) {
  console.error(`order rejected: ${response.message}`)
  process.exit(1)
}
console.log(`order id: ${response.orderId}`)

const hashes = await client.waitForOrderFillSettlement(response)
for (const h of hashes) console.log(`settled: https://polygonscan.com/tx/${h}`)

const positions = await client.listPositions({ conditionId: market.conditionId! }).firstPage()
const held = positions.items.find((p) => p.assetId === assetId)
console.log('position:', held ? show(held) : 'not visible yet')
process.exit(0)
