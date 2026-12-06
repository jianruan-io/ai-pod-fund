import { describe, it, expect } from 'vitest'
import { toolsFor, canSeePod } from '../../roles.js'
import { loadConfig, ConfigError } from '../../config.js'

describe('roles', () => {
  describe('toolsFor', () => {
    it('gives tywin exactly the CIO tools', () => {
      expect([...toolsFor('tywin')].sort()).toEqual(
        ['fund_book_overhead', 'fund_get_positions', 'fund_get_results', 'fund_get_scorecard', 'fund_set_allocation', 'fund_set_halt', 'polymarket_list_markets'].sort(),
      )
    })

    it('gives sherlock exactly the Polymarket trading tools plus the crypto price tool', () => {
      expect([...toolsFor('sherlock')].sort()).toEqual(
        ['crypto_price_context', 'fund_get_positions', 'fund_get_results', 'fund_get_scorecard', 'fund_record_reflection', 'polymarket_get_orderbook', 'polymarket_list_markets', 'polymarket_place_order'].sort(),
      )
    })

    it('gives mike exactly the SaucerSwap tools plus the oracle fee tool', () => {
      expect([...toolsFor('mike')].sort()).toEqual(
        [
          'fund_get_positions', 'fund_get_results', 'fund_get_scorecard', 'fund_record_reflection', 'pyth_pay_price_update',
          'saucerswap_add_liquidity', 'saucerswap_get_pool_state', 'saucerswap_remove_liquidity',
        ].sort(),
      )
    })

    it('keeps SaucerSwap tools away from sherlock and Polymarket trading tools away from mike', () => {
      expect(toolsFor('sherlock').some((t) => t.startsWith('saucerswap_'))).toBe(false)
      expect(toolsFor('mike').some((t) => t.startsWith('polymarket_'))).toBe(false)
    })
  })

  describe('canSeePod', () => {
    it('lets sherlock see pod_a, mike see pod_b and tywin see both pods and the fund', () => {
      expect(canSeePod('sherlock', 'pod_a')).toBe(true)
      expect(canSeePod('mike', 'pod_b')).toBe(true)
      expect(canSeePod('tywin', 'pod_a')).toBe(true)
      expect(canSeePod('tywin', 'pod_b')).toBe(true)
      expect(canSeePod('tywin', 'fund')).toBe(true)
    })

    it('denies sherlock pod_b and mike pod_a', () => {
      expect(canSeePod('sherlock', 'pod_b')).toBe(false)
      expect(canSeePod('mike', 'pod_a')).toBe(false)
    })
  })
})

describe('loadConfig', () => {
  it('refuses an unknown role', () => {
    expect(() => loadConfig({ ROLE: 'bob', MODE: 'paper' })).toThrow(ConfigError)
  })

  it('refuses an unknown mode', () => {
    expect(() => loadConfig({ ROLE: 'mike', MODE: 'demo' })).toThrow(ConfigError)
  })

  it('refuses live mode without a deadline, a mainnet topic and, for Sherlock, Polymarket keys', () => {
    expect(() => loadConfig({ ROLE: 'mike', MODE: 'live' })).toThrow(/LIVE_DEADLINE_ISO/)
    expect(() => loadConfig({ ROLE: 'mike', MODE: 'live', LIVE_DEADLINE_ISO: '2026-12-06T11:00:00-05:00' })).toThrow(/HEDERA_MAINNET/)
    const hedera = { HEDERA_MAINNET_ACCOUNT_ID: '0.0.1', HEDERA_MAINNET_PRIVATE_KEY: 'k', HEDERA_MAINNET_TOPIC_ID: '0.0.2' }
    expect(() => loadConfig({ ROLE: 'sherlock', MODE: 'live', LIVE_DEADLINE_ISO: '2026-12-06T11:00:00-05:00', ...hedera })).toThrow(/POLYMARKET_PRIVATE_KEY/)
    expect(() => loadConfig({ ROLE: 'mike', MODE: 'live', LIVE_DEADLINE_ISO: '2026-12-06T11:00:00', ...hedera })).toThrow(/with a zone/)
  })

  it('builds a live config on mainnet with small default caps', () => {
    const c = loadConfig({
      ROLE: 'mike', MODE: 'live', LIVE_DEADLINE_ISO: '2026-12-06T11:00:00-05:00',
      HEDERA_MAINNET_ACCOUNT_ID: '0.0.1', HEDERA_MAINNET_PRIVATE_KEY: 'k', HEDERA_MAINNET_TOPIC_ID: '0.0.2',
    })
    expect(c.hedera).toMatchObject({ network: 'mainnet', topicId: '0.0.2' })
    expect(c.live).toMatchObject({ maxTotalUsd: 18, maxOrderUsd: 5, minConfidence: 0.8, settleBufferHours: 6, minEdge: 0.03, minEntryPrice: 0.7, maxEntryPrice: 0.96 })
    expect(c.saucer).toMatchObject({ poolContractId: '0.0.1462797', routerContractId: '0.0.3045981', whbarTokenId: '0.0.1456986' })
    expect(c.ledgerPath).toBe('data/live.jsonl')
  })

  it('live mode halts at 20% drawdown and halves at 12%, because a $1 bet on a pod of about $13 is already 7.7% (paper keeps 7.5 and 5; an env value still wins)', () => {
    const base = { ROLE: 'mike', MODE: 'live', LIVE_DEADLINE_ISO: '2026-12-06T11:00:00-05:00', HEDERA_MAINNET_ACCOUNT_ID: '0.0.1', HEDERA_MAINNET_PRIVATE_KEY: 'k', HEDERA_MAINNET_TOPIC_ID: '0.0.2' }
    expect(loadConfig(base)).toMatchObject({ haltAtPct: 20, halveAtPct: 12 })
    expect(loadConfig({ ...base, HALT_AT_PCT: '9' }).haltAtPct).toBe(9)
    expect(loadConfig({ ROLE: 'mike', MODE: 'paper' })).toMatchObject({ haltAtPct: 7.5, halveAtPct: 5 })
  })

  it('reads defaults for a valid paper config', () => {
    const cfg = loadConfig({ ROLE: 'mike', MODE: 'paper' })
    expect(cfg.haltAtPct).toBe(7.5)
    expect(cfg.ledgerPath).toBe('data/paper.jsonl')
    expect(cfg.podStartUsd).toEqual({ pod_a: 1000, pod_b: 1000 })
  })
})
