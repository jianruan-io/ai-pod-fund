import type { Mode, Pod, Role } from './types.js'

export class ConfigError extends Error {}

export interface HederaSettings {
  accountId: string
  privateKey: string
  topicId: string
}

export interface SaucerSettings {
  apiUrl: string
  poolContractId: string
  routerContractId: string
  slippagePct: number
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
  if (mode === 'live') throw new ConfigError('live trading is not built yet')

  const hasHedera = env.HEDERA_TESTNET_ACCOUNT_ID && env.HEDERA_TESTNET_PRIVATE_KEY && env.HEDERA_TESTNET_TOPIC_ID
  return {
    role,
    mode,
    fundBankrollUsd: num(env, 'FUND_BANKROLL_USD', 2000),
    podStartUsd: { pod_a: num(env, 'POD_A_START_USD', 1000), pod_b: num(env, 'POD_B_START_USD', 1000) },
    halveAtPct: num(env, 'HALVE_AT_PCT', 5),
    haltAtPct: num(env, 'HALT_AT_PCT', 7.5),
    orderCapPct: num(env, 'ORDER_CAP_PCT', 10),
    feeBps: num(env, 'FEE_BPS', 0),
    ledgerPath: env.LEDGER_PATH || `data/${mode}.jsonl`,
    hermesUrl: env.HERMES_URL || 'https://hermes.pyth.network',
    pythContract: env.PYTH_CONTRACT || '0xA2aa501b19aff244D90cc15a4Cf739D2725B5729',
    pythFeed: env.PYTH_HBAR_USD_FEED || '3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd',
    evmRpcUrl: env.HEDERA_EVM_RPC_URL || 'https://testnet.hashio.io/api',
    mirrorUrl: env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com',
    saucer: {
      apiUrl: env.SAUCER_API_URL || 'https://test-api.saucerswap.finance',
      poolContractId: env.SAUCER_POOL_ID || '0.0.2661044',
      routerContractId: env.SAUCER_ROUTER_ID || '0.0.19264',
      slippagePct: num(env, 'SAUCER_SLIPPAGE_PCT', 3),
    },
    pythApiKey: env.PYTH_API_KEY || undefined,
    hedera: hasHedera
      ? {
          accountId: env.HEDERA_TESTNET_ACCOUNT_ID as string,
          privateKey: env.HEDERA_TESTNET_PRIVATE_KEY as string,
          topicId: env.HEDERA_TESTNET_TOPIC_ID as string,
        }
      : undefined,
  }
}
