// Read-only: prints the real balances of the two live wallets, and how much of each is usable above the reserve.
// Needs only public addresses (no keys): POLYMARKET_WALLET_ADDRESS and HEDERA_MAINNET_ACCOUNT_ID, from .env.live or the shell.
import { hederaBalanceUsd, polymarketBalanceUsd } from '../src/balances.js'

try {
  process.loadEnvFile('.env.live')
} catch {
  // values may come from the shell
}

const reserve = Number(process.env.LIVE_MIN_BALANCE_USD ?? '5')
const poly = process.env.POLYMARKET_WALLET_ADDRESS?.trim()
const hedera = process.env.HEDERA_MAINNET_ACCOUNT_ID?.trim()
if (!poly || !hedera) {
  console.error('Need POLYMARKET_WALLET_ADDRESS and HEDERA_MAINNET_ACCOUNT_ID (put them in .env.live, or pass them in the shell).')
  process.exit(1)
}

const usable = (b: number) => Math.max(0, b - reserve)
const polyUsd = await polymarketBalanceUsd(poly, { rpcUrl: process.env.POLYGON_RPC_URL })
const h = await hederaBalanceUsd(hedera, { mirrorUrl: process.env.HEDERA_MIRROR_URL || 'https://mainnet.mirrornode.hedera.com' })

console.log(`Polymarket wallet ${poly}`)
console.log(`  balance $${polyUsd.toFixed(2)}   reserve $${reserve}   usable by Pod A: $${usable(polyUsd).toFixed(2)}`)
console.log(`Hedera account ${hedera}`)
console.log(`  HBAR ${h.hbar.toFixed(4)} = $${h.hbarUsd.toFixed(2)}   USDC $${h.usdc.toFixed(2)}   total $${h.totalUsd.toFixed(2)}`)
console.log(`  reserve $${reserve}   usable by Pod B: $${usable(h.totalUsd).toFixed(2)}`)
if (h.otherTokens.length) console.log(`  other tokens (not valued): ${h.otherTokens.map((t) => `${t.token_id}=${t.balance}`).join(', ')}`)
