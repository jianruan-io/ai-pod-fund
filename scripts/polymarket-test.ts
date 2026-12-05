// Operator run, real money: `pnpm polymarket:test -- --slug <market-slug> --side <up|down>` is a DRY RUN (reads only, places nothing).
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
const side = value('side')
const amount = Math.min(Number(value('amount') ?? '1'), CAP_USD)
// --shares N buys an exact number of shares (a limit order) instead of a dollar amount.
const sharesWanted = value('shares') === undefined ? undefined : Number(value('shares'))
const maxPriceCap = Number(value('max-price') ?? '0.9')
if (sharesWanted !== undefined && (!Number.isFinite(sharesWanted) || sharesWanted < 1 || sharesWanted * maxPriceCap > CAP_USD)) {
  console.error(`--shares must be at least 1 and shares x max price (${maxPriceCap}) must stay under the $${CAP_USD} cap.`)
  process.exit(1)
}
const execute = flag('execute')
const key = process.env.POLYMARKET_PRIVATE_KEY
const wallet = process.env.POLYMARKET_WALLET_ADDRESS

if (!slug || !side) {
  console.error('Usage: pnpm polymarket:test -- --slug <market-slug> --side <up|down|yes|no> [--amount 1] [--execute]')
  console.error('Both --slug (which market) and --side (which outcome) are required.')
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
const { yes, no } = market.outcomes
// The side is always explicit and matched by its label (Up/Down, Yes/No); nothing is guessed.
const wanted = side.toLowerCase()
const picked = [yes, no].find((o) => o.label?.toLowerCase() === wanted) ?? (wanted === 'yes' ? yes : wanted === 'no' ? no : undefined)
if (!picked) {
  console.error(`--side ${side} matches neither outcome of this market: "${yes.label}" or "${no.label}"`)
  process.exit(1)
}
const other = picked === yes ? no : yes
const assetId = market.version === 'v2' ? picked.positionId : picked.tokenId
if (!assetId) {
  console.error('This market has no tradable token id for that side')
  process.exit(1)
}
console.log('')
console.log('==================== ORDER ====================')
console.log(`MARKET : ${market.question ?? slug}`)
console.log(`LINK   : https://polymarket.com/event/${slug}`)
console.log(`BET ON : ${picked.label.toUpperCase()}   (price ${picked.price} per share; pays $1 per share if ${picked.label} wins)`)
console.log(`AGAINST: ${other.label} (price ${other.price})`)
console.log(
  sharesWanted !== undefined
    ? `SIZE   : exactly ${sharesWanted} share${sharesWanted === 1 ? '' : 's'}, at most ${maxPriceCap} each (up to $${(sharesWanted * maxPriceCap).toFixed(2)} plus fee)`
    : `SPEND  : up to $${amount.toFixed(2)} (cap $${CAP_USD})`,
)
console.log(`MODE   : ${execute ? 'REAL ORDER, real money' : 'dry run, nothing is placed'}`)
console.log('===============================================')
console.log('')

// The prices above are Polymarket's last-trade snapshot and can be stale. This is the real order book right now.
const book = await client.fetchOrderBook({ assetId })
const asks = [...book.asks].sort((a, b) => Number(a.price) - Number(b.price))
const bids = [...book.bids].sort((a, b) => Number(b.price) - Number(a.price))
console.log(`LIVE BOOK for ${picked.label}: best ask ${asks[0] ? `${asks[0].price} (${asks[0].size} shares)` : 'NONE'}, best bid ${bids[0] ? `${bids[0].price} (${bids[0].size} shares)` : 'NONE'}`)
if (asks.length === 0) {
  console.error(`No one is selling ${picked.label} right now, so a buy cannot fill. Nothing was placed. Try again in a moment or pick the other side.`)
  process.exit(1)
}

const approvals = await client.fetchTradingApprovalsState()
console.log('trading approvals state:', show(approvals))

if (!execute) {
  console.log('\nDRY RUN: nothing was placed. Re-run with --execute to place the order.')
  process.exit(0)
}

await client.setupTradingApprovals()
// Fill-and-kill orders die if the book moves between the quote and the order, so allow 5 cents of slippage over the live price.
const livePrice = sharesWanted !== undefined ? Number(asks[0]!.price) : await client.estimateMarketPrice({ assetId, side: OrderSide.BUY, amount: Number(amount.toFixed(2)) })
const maxPrice = Math.min(maxPriceCap, livePrice + 0.05)
if (livePrice > maxPrice) {
  console.error(`Live price ${livePrice.toFixed(3)} is above the max price ${maxPrice.toFixed(3)} (--max-price, default 0.9). Nothing was placed.`)
  process.exit(1)
}
console.log(`live price ${livePrice.toFixed(3)}, will accept up to ${maxPrice.toFixed(3)}`)
// With --shares the limit price sits at the cap, so it fills right away against asks at or below it; any unfilled rest is cancelled below.
const response =
  sharesWanted !== undefined
    ? await client.placeLimitOrder({ assetId, side: OrderSide.BUY, price: maxPrice.toFixed(2), size: sharesWanted })
    : await client.placeMarketOrder({ assetId, side: OrderSide.BUY, amount: amount.toFixed(2), maxPrice: maxPrice.toFixed(3) })
if (!response.ok) {
  console.error(`order rejected: ${response.message}`)
  process.exit(1)
}
console.log(`order id: ${response.orderId}`)
// Polymarket's own numbers for this order, not a pre-trade quote. For a buy: making = collateral spent, taking = shares received.
const spent = Number(response.makingAmount)
const shares = Number(response.takingAmount)
console.log('')
console.log('=============== FILL (from Polymarket) ===============')
console.log(`status : ${response.status}`)
console.log(shares > 0 ? `bought : ${shares} ${picked.label.toUpperCase()} shares for $${spent}  =>  average price ${(spent / shares).toFixed(4)} per share` : 'bought : nothing matched at placement (no fill yet)')
console.log('======================================================')
console.log('')
if (sharesWanted !== undefined && shares < sharesWanted) {
  // a limit order rests on the book when it is not fully filled: pull the rest so nothing fills later by surprise
  await client.cancelOrder({ orderId: response.orderId })
  console.log(`Wanted ${sharesWanted}, got ${shares}. The unfilled rest was cancelled.`)
}

const hashes = await client.waitForOrderFillSettlement(response)
for (const h of hashes) console.log(`settled: https://polygonscan.com/tx/${h}`)

const positions = await client.listPositions({ conditionId: market.conditionId! }).firstPage()
const held = positions.items.find((p) => p.assetId === assetId)
console.log('position:', held ? show(held) : 'not visible yet')
process.exit(0)
