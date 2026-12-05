import { describe, it, expect } from 'vitest'
import { toolsFor, canSeePod } from '../../roles.js'
import { loadConfig, ConfigError } from '../../config.js'

describe('roles', () => {
  describe('toolsFor', () => {
    it('gives tywin exactly the CIO tools', () => {
      expect([...toolsFor('tywin')].sort()).toEqual(
        ['fund_get_positions', 'fund_get_scorecard', 'fund_set_allocation', 'fund_set_halt', 'polymarket_list_markets'].sort(),
      )
    })

    it('gives sherlock exactly the Polymarket trading tools', () => {
      expect([...toolsFor('sherlock')].sort()).toEqual(
        ['fund_get_positions', 'fund_get_scorecard', 'polymarket_get_orderbook', 'polymarket_list_markets', 'polymarket_place_order'].sort(),
      )
    })

    it('gives mike exactly the SaucerSwap tools plus the oracle fee tool', () => {
      expect([...toolsFor('mike')].sort()).toEqual(
        [
          'fund_get_positions', 'fund_get_scorecard', 'pyth_pay_price_update',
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

  it('refuses live mode because it is not built yet', () => {
    expect(() => loadConfig({ ROLE: 'mike', MODE: 'live' })).toThrow(/live trading is not built yet/)
  })

  it('reads defaults for a valid paper config', () => {
    const cfg = loadConfig({ ROLE: 'mike', MODE: 'paper' })
    expect(cfg.haltAtPct).toBe(7.5)
    expect(cfg.ledgerPath).toBe('data/paper.jsonl')
    expect(cfg.podStartUsd).toEqual({ pod_a: 1000, pod_b: 1000 })
  })
})
