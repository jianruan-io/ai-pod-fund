import type { Config } from '../../config.js'
import type { LedgerEvent, NewEvent } from '../../types.js'
import type { Orderbook } from '../../types.js'

export function buildConfig(overrides: Partial<Config> = {}): Config {
  return {
    role: 'sherlock',
    mode: 'paper',
    fundBankrollUsd: 2000,
    podStartUsd: { pod_a: 1000, pod_b: 1000 },
    halveAtPct: 5,
    haltAtPct: 7.5,
    orderCapPct: 10,
    feeBps: 0,
    ledgerPath: 'data/paper.jsonl',
    hermesUrl: 'https://hermes.pyth.network',
    pythContract: '0xA2aa501b19aff244D90cc15a4Cf739D2725B5729',
    pythFeed: '3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd',
    evmRpcUrl: 'https://testnet.hashio.io/api',
    mirrorUrl: 'https://testnet.mirrornode.hedera.com',
    saucer: { apiUrl: 'https://test-api.saucerswap.finance', poolContractId: '0.0.2661044', routerContractId: '0.0.19264', slippagePct: 3 },
    ...overrides,
  }
}

let counter = 0
export function buildEvent(overrides: Partial<NewEvent> & Pick<NewEvent, 'type'>): LedgerEvent {
  counter += 1
  return {
    id: `evt-${counter}`,
    ts: `2026-12-05T10:00:${String(counter % 60).padStart(2, '0')}.000Z`,
    role: 'sherlock',
    mode: 'paper',
    pod: 'pod_a',
    data: {},
    ...overrides,
  } as LedgerEvent
}

export function buildBook(overrides: Partial<Orderbook> = {}): Orderbook {
  return {
    token_id: '111',
    best_bid: 0.38,
    best_ask: 0.4,
    mid: 0.39,
    tick_size: 0.01,
    min_order_shares: 5,
    bids: [{ price: 0.38, size: 1000 }, { price: 0.37, size: 500 }],
    asks: [{ price: 0.4, size: 1000 }, { price: 0.41, size: 500 }],
    ...overrides,
  }
}
