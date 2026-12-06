import type { Mode, Pod, Role } from './types.js'
import type { LiveSettings } from './live.js'
import type { PolymarketLiveSettings } from './venues/polymarket-live.js'

export class ConfigError extends Error {}

export interface HederaSettings {
  network?: 'testnet' | 'mainnet'
  accountId: string
  privateKey: string
  topicId: string
}

/**
 * The live fund's starting point: what each pod's wallet really held at this moment, read from the chains
 * with `pnpm live:balances`. P&L is measured against these numbers. The $5 reserve is a spending limit,
 * not part of the baseline. Pod B holds HBAR, so its dollar value moves with the HBAR price.
 */
export const LIVE_START = { at: '2026-12-05T18:36:00Z', pod_a: 13.97, pod_b: 12.9 } as const

export interface SaucerSettings {
  apiUrl: string
  poolContractId: string
  routerContractId: string
  slippagePct: number
  whbarTokenId?: string
}

export interface Config {
  role: Role
  mode: Mode
  fundBankrollUsd: number
  podStartUsd: Record<Pod, number>
  halveAtPct: number
  haltAtPct: number
  orderCapPct: number
  feeBps: number
  ledgerPath: string
  hermesUrl: string
  pythContract: string
  pythFeed: string
  evmRpcUrl: string
  mirrorUrl: string
  saucer: SaucerSettings
  pythApiKey?: string
  hedera?: HederaSettings
  /** real-money limits; present only in live mode */
  live?: LiveSettings
  polymarketLive?: PolymarketLiveSettings
}

type Env = Record<string, string | undefined>

function num(env: Env, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) throw new ConfigError(`${key} must be a number of 0 or more`)
  return value
}

export function loadConfig(env: Env): Config {
  const role = env.ROLE
  if (role !== 'tywin' && role !== 'sherlock' && role !== 'mike') {
    throw new ConfigError('ROLE must be exactly tywin, sherlock or mike')
  }
  const mode = env.MODE
  if (mode !== 'paper' && mode !== 'live') throw new ConfigError('MODE must be exactly paper or live')
  const isLive = mode === 'live'
  const net = isLive ? 'MAINNET' : 'TESTNET'
  const hasHedera = env[`HEDERA_${net}_ACCOUNT_ID`] && env[`HEDERA_${net}_PRIVATE_KEY`] && env[`HEDERA_${net}_TOPIC_ID`]
  let live: LiveSettings | undefined
  let polymarketLive: PolymarketLiveSettings | undefined
  if (isLive) {
    const deadlineIso = env.LIVE_DEADLINE_ISO
    if (!deadlineIso || !/(Z|[+-]\d{2}:?\d{2})$/.test(deadlineIso) || !Number.isFinite(Date.parse(deadlineIso))) {
      throw new ConfigError('LIVE_DEADLINE_ISO must be a time with a zone, like 2026-12-06T11:00:00-05:00')
    }
    if (!hasHedera) throw new ConfigError('live mode needs HEDERA_MAINNET_ACCOUNT_ID, HEDERA_MAINNET_PRIVATE_KEY and HEDERA_MAINNET_TOPIC_ID')
    if (role === 'sherlock' && (!env.POLYMARKET_PRIVATE_KEY || !env.POLYMARKET_WALLET_ADDRESS)) {
      throw new ConfigError('live Sherlock needs POLYMARKET_PRIVATE_KEY and POLYMARKET_WALLET_ADDRESS')
    }
    live = {
      deadlineIso,
      maxTotalUsd: num(env, 'LIVE_MAX_TOTAL_USD', 18),
      maxOrderUsd: num(env, 'LIVE_MAX_ORDER_USD', 5),
      minConfidence: num(env, 'LIVE_MIN_CONFIDENCE', 0.8),
      unwindHours: num(env, 'LIVE_UNWIND_HOURS', 3),
      settleBufferHours: num(env, 'LIVE_SETTLE_BUFFER_HOURS', 6),
      minEdge: num(env, 'LIVE_MIN_EDGE', 0.03),
      minEntryPrice: num(env, 'LIVE_MIN_ENTRY_PRICE', 0.7),
      maxEntryPrice: num(env, 'LIVE_MAX_ENTRY_PRICE', 0.96),
      minRationaleChars: num(env, 'LIVE_MIN_RATIONALE_CHARS', 40),
      minBalanceUsd: num(env, 'LIVE_MIN_BALANCE_USD', 5),
      operatorDemo: ['1', 'true'].includes((env.LIVE_OPERATOR_DEMO ?? '').toLowerCase()),
      operatorMinPrice: num(env, 'LIVE_OPERATOR_MIN_PRICE', 0.7),
      operatorMaxPrice: num(env, 'LIVE_OPERATOR_MAX_PRICE', 0.9),
      fallbackMinPrice: num(env, 'LIVE_FALLBACK_MIN_PRICE', 0.6),
      startAtIso: env.LIVE_START_AT || LIVE_START.at,
    }
    if (role === 'sherlock') polymarketLive = { privateKey: env.POLYMARKET_PRIVATE_KEY as string, walletAddress: env.POLYMARKET_WALLET_ADDRESS as string }
  }
  return {
    role,
    mode,
    fundBankrollUsd: num(env, 'FUND_BANKROLL_USD', isLive ? 22 : 2000),
    podStartUsd: { pod_a: num(env, 'POD_A_START_USD', isLive ? LIVE_START.pod_a : 1000), pod_b: num(env, 'POD_B_START_USD', isLive ? LIVE_START.pod_b : 1000) },
    halveAtPct: num(env, 'HALVE_AT_PCT', isLive ? 12 : 5),
    haltAtPct: num(env, 'HALT_AT_PCT', isLive ? 20 : 7.5),
    orderCapPct: num(env, 'ORDER_CAP_PCT', isLive ? 50 : 10),
    feeBps: num(env, 'FEE_BPS', 0),
    ledgerPath: env.LEDGER_PATH || `data/${mode}.jsonl`,
    hermesUrl: env.HERMES_URL || 'https://hermes.pyth.network',
    pythContract: env.PYTH_CONTRACT || '0xA2aa501b19aff244D90cc15a4Cf739D2725B5729',
    pythFeed: env.PYTH_HBAR_USD_FEED || '3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd',
    evmRpcUrl: env.HEDERA_EVM_RPC_URL || (isLive ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api'),
    mirrorUrl: env.HEDERA_MIRROR_URL || (isLive ? 'https://mainnet.mirrornode.hedera.com' : 'https://testnet.mirrornode.hedera.com'),
    saucer: {
      apiUrl: env.SAUCER_API_URL || (isLive ? 'https://api.saucerswap.finance' : 'https://test-api.saucerswap.finance'),
      poolContractId: env.SAUCER_POOL_ID || (isLive ? '0.0.1462797' : '0.0.2661044'),
      routerContractId: env.SAUCER_ROUTER_ID || (isLive ? '0.0.3045981' : '0.0.19264'),
      whbarTokenId: env.SAUCER_WHBAR_TOKEN_ID || (isLive ? '0.0.1456986' : '0.0.15058'),
      slippagePct: num(env, 'SAUCER_SLIPPAGE_PCT', 3),
    },
    pythApiKey: env.PYTH_API_KEY || undefined,
    hedera: hasHedera
      ? {
          network: isLive ? ('mainnet' as const) : ('testnet' as const),
          accountId: env[`HEDERA_${net}_ACCOUNT_ID`] as string,
          privateKey: env[`HEDERA_${net}_PRIVATE_KEY`] as string,
          topicId: env[`HEDERA_${net}_TOPIC_ID`] as string,
        }
      : undefined,
    live,
    polymarketLive,
  }
}
