// Operator run, real money on Hedera mainnet: tests Mike's SaucerSwap path outside Buzz.
//   pnpm mainnet:swap-test                         DRY RUN: reads the pool and your balance, places nothing.
//   pnpm mainnet:swap-test -- --execute            Adds liquidity with up to $1 (swap part of the HBAR to USDC, then add).
//   pnpm mainnet:swap-test -- --execute --remove   Same, then removes everything it just added.
// Spend is capped at $2 here no matter what is passed. Keys come from .env.live (filled by `pnpm live:env`); nothing is printed.
import { loadConfig } from '../src/config.js'
import { hederaBalanceUsd } from '../src/balances.js'
import { createHederaSaucerExecutor, SaucerSwapClient } from '../src/venues/saucerswap.js'

const CAP_USD = 2

try {
  process.loadEnvFile('.env.live')
} catch {
  // values may come from the shell
}

const args = process.argv.slice(2)
const execute = args.includes('--execute')
const remove = args.includes('--remove')
const i = args.indexOf('--amount')
const budget = Math.min(Number(i >= 0 ? args[i + 1] : '1'), CAP_USD)
if (!Number.isFinite(budget) || budget <= 0) {
  console.error('--amount must be a positive number')
  process.exit(1)
}

const config = loadConfig({ ...process.env, ROLE: 'mike', MODE: 'live' })
if (!config.hedera || config.hedera.network !== 'mainnet') {
  console.error('This needs the Hedera mainnet settings from .env.live (run pnpm live:env).')
  process.exit(1)
}

const saucer = new SaucerSwapClient(
  config.saucer,
  fetch,
  createHederaSaucerExecutor(config.hedera, config.saucer, config.mirrorUrl),
  [config.hedera.privateKey],
)

const before = await hederaBalanceUsd(config.hedera.accountId, { mirrorUrl: config.mirrorUrl })
const state = await saucer.getPoolState()

console.log('')
console.log('=============== MAINNET SWAP TEST ===============')
console.log(`ACCOUNT : ${config.hedera.accountId} (Hedera mainnet)`)
console.log(`POOL    : ${state.pair}  ${state.pool_contract_id}`)
console.log(`PRICES  : HBAR $${state.hbar_price_usd}  USDC $${state.usdc_price_usd}`)
console.log(`HOLDS   : ${before.hbar.toFixed(4)} HBAR = $${before.hbarUsd.toFixed(2)}, USDC $${before.usdc.toFixed(2)}`)
console.log(`WILL    : add liquidity with up to $${budget.toFixed(2)}${remove ? ', then remove it again' : ''}`)
console.log(`MODE    : ${execute ? 'REAL TRANSACTIONS, real money' : 'dry run, nothing is sent'}`)
console.log('=================================================')
console.log('')

if (!execute) {
  console.log('DRY RUN: nothing was sent. Re-run with --execute to add liquidity.')
  process.exit(0)
}

const add = await saucer.addLiquidity(budget)
console.log('ADDED   :', `${add.usdc_amount} USDC + ${add.hbar_amount} HBAR  =>  ${add.lp_tokens} LP tokens  (gas ${add.fee_hbar} HBAR)`)
for (const id of add.tx_ids) console.log(`          https://hashscan.io/mainnet/transaction/${id.replace('@', '-').replace('.', '-')}`)

if (remove) {
  const out = await saucer.removeLiquidity(add.lp_tokens)
  console.log('REMOVED :', `${out.usdc_out} USDC + ${out.hbar_out} HBAR  (gas ${out.fee_hbar} HBAR)`)
  for (const id of out.tx_ids) console.log(`          https://hashscan.io/mainnet/transaction/${id.replace('@', '-').replace('.', '-')}`)
}

const after = await hederaBalanceUsd(config.hedera.accountId, { mirrorUrl: config.mirrorUrl })
console.log('')
console.log(`BALANCE : $${before.totalUsd.toFixed(2)} before  ->  $${after.totalUsd.toFixed(2)} after  (HBAR ${after.hbar.toFixed(4)}, USDC ${after.usdc.toFixed(2)})`)
process.exit(0)
