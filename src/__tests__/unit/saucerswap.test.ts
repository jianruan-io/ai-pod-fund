import { describe, it, expect, beforeEach } from 'vitest'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { readFileSync } from 'node:fs'
import { SaucerSwapClient, evmAddressOf, type SaucerExecutor } from '../../venues/saucerswap.js'
import { ToolError } from '../../errors.js'

const pools = JSON.parse(readFileSync(new URL('../__fixtures__/saucer-pools.json', import.meta.url), 'utf8')) as Array<Record<string, any>>
const pool = pools.find((p) => p.contractId === '0.0.2661044')!
const settings = { apiUrl: 'https://test-api.saucerswap.finance', poolContractId: '0.0.2661044', routerContractId: '0.0.19264', slippagePct: 3 }
const SECRET = '3030020100300706052b8104000a04220420deadbeef'

const rUsdc = Number(pool.tokenReserveA) / 1e6
const rHbar = Number(pool.tokenReserveB) / 1e8
const pHbar = Number(pool.tokenB.priceUsd)
const pUsdc = Number(pool.tokenA.priceUsd)
const lpSupply = Number(pool.lpTokenReserve) / 1e8

function fakeFetch(body: unknown, status = 200) {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
}

async function rejectedWith(p: Promise<unknown>): Promise<ToolError> {
  try {
    await p
  } catch (e) {
    return e as ToolError
  }
  throw new Error('expected a rejection')
}

describe('SaucerSwapClient', () => {
  let executor: DeepMocked<SaucerExecutor>

  beforeEach(() => {
    executor = createMock<SaucerExecutor>()
    executor.swapHbarForUsdc.mockResolvedValue({ txId: '0.0.1@1.1', usdcOut: 40, feeHbar: 0.1 })
    executor.addLiquidity.mockResolvedValue({ txId: '0.0.1@2.2', usdcUsed: 40, hbarUsed: 900, lpTokens: 12.5, feeHbar: 0.2 })
    executor.removeLiquidity.mockResolvedValue({ txId: '0.0.1@3.3', usdcOut: 20, hbarOut: 450, feeHbar: 0.1 })
  })

  describe('getPoolState', () => {
    it('returns reserves, LP supply and prices from the real response shape', async () => {
      const state = await new SaucerSwapClient(settings, fakeFetch(pools), executor).getPoolState()
      expect(state.pool_contract_id).toBe('0.0.2661044')
      expect(state.reserve_usdc).toBeCloseTo(rUsdc, 6)
      expect(state.reserve_hbar).toBeCloseTo(rHbar, 6)
      expect(state.lp_supply).toBeCloseTo(lpSupply, 8)
      expect(state.hbar_price_usd).toBe(pHbar)
      expect(state.lp_token_id).toBe(pool.lpToken.id)
      expect(state.lp_price_usd).toBeCloseTo((rUsdc * pUsdc + rHbar * pHbar) / lpSupply, 8)
    })

    it('throws NOT_FOUND for a pool that is not in the list', async () => {
      const client = new SaucerSwapClient({ ...settings, poolContractId: '0.0.1' }, fakeFetch(pools), executor)
      const err = await rejectedWith(client.getPoolState())
      expect(err.code).toBe('NOT_FOUND')
    })

    it('throws UPSTREAM_ERROR when the API fails', async () => {
      const err = await rejectedWith(new SaucerSwapClient(settings, fakeFetch('down', 500), executor).getPoolState())
      expect(err.code).toBe('UPSTREAM_ERROR')
    })
  })

  describe('quoteAdd', () => {
    it('splits a USD budget into the HBAR side and the USDC side at the pool ratio', async () => {
      const q = await new SaucerSwapClient(settings, fakeFetch(pools), executor).quoteAdd(50)
      const hbarTotal = 50 / pHbar
      expect(q.hbar_to_swap).toBeCloseTo(hbarTotal / 2, 6)
      const hbarIn = q.hbar_to_swap
      const expectedOut = (hbarIn * 0.997 * rUsdc) / (rHbar + hbarIn * 0.997)
      expect(q.usdc_expected).toBeCloseTo(expectedOut, 4)
      expect(q.hbar_to_add).toBeCloseTo(hbarTotal - hbarIn, 6)
    })

    it('rejects a budget so small the USDC side rounds to zero', async () => {
      const err = await rejectedWith(new SaucerSwapClient(settings, fakeFetch(pools), executor).quoteAdd(0.00000001))
      expect(err.code).toBe('BAD_INPUT')
    })
  })

  describe('addLiquidity', () => {
    it('swaps first and then adds, returning both transaction ids and the LP tokens received', async () => {
      const result = await new SaucerSwapClient(settings, fakeFetch(pools), executor).addLiquidity(50)
      expect(executor.swapHbarForUsdc.mock.invocationCallOrder[0]).toBeLessThan(executor.addLiquidity.mock.invocationCallOrder[0]!)
      expect(result.tx_ids).toEqual(['0.0.1@1.1', '0.0.1@2.2'])
      expect(result.lp_tokens).toBe(12.5)
      expect(result.fee_hbar).toBeCloseTo(0.3, 8)
    })

    it('sets the minimum amounts from the slippage limit', async () => {
      await new SaucerSwapClient(settings, fakeFetch(pools), executor).addLiquidity(50)
      const swap = executor.swapHbarForUsdc.mock.calls[0]![0]
      const expected = (swap.hbar * 0.997 * rUsdc) / (rHbar + swap.hbar * 0.997)
      expect(swap.minUsdc).toBeCloseTo(expected * 0.97, 4)
      const add = executor.addLiquidity.mock.calls[0]![0]
      expect(add.minUsdc).toBeCloseTo(add.usdc * 0.97, 6)
      expect(add.minHbar).toBeCloseTo(add.hbar * 0.97, 6)
    })

    it('sends no add and throws UPSTREAM_ERROR when the swap reverts', async () => {
      executor.swapHbarForUsdc.mockRejectedValue(new Error('CONTRACT_REVERT_EXECUTED'))
      const err = await rejectedWith(new SaucerSwapClient(settings, fakeFetch(pools), executor).addLiquidity(50))
      expect(err.code).toBe('UPSTREAM_ERROR')
      expect(executor.addLiquidity).not.toHaveBeenCalled()
    })

    it('sends nothing and says not configured when there is no Hedera account', async () => {
      const err = await rejectedWith(new SaucerSwapClient(settings, fakeFetch(pools), undefined).addLiquidity(50))
      expect(err.code).toBe('UPSTREAM_ERROR')
      expect(err.message).toContain('not configured')
    })

    it('never puts the private key in an error', async () => {
      executor.swapHbarForUsdc.mockRejectedValue(new Error(`signing failed for ${SECRET}`))
      const client = new SaucerSwapClient(settings, fakeFetch(pools), executor, [SECRET])
      const err = await rejectedWith(client.addLiquidity(50))
      expect(err.message).not.toContain(SECRET)
    })
  })

  describe('removeLiquidity', () => {
    it('burns the requested LP tokens and returns both amounts received', async () => {
      const result = await new SaucerSwapClient(settings, fakeFetch(pools), executor).removeLiquidity(6)
      expect(executor.removeLiquidity).toHaveBeenCalledTimes(1)
      const call = executor.removeLiquidity.mock.calls[0]![0]
      expect(call.lpTokens).toBe(6)
      expect(call.minUsdc).toBeCloseTo(((6 / lpSupply) * rUsdc) * 0.97, 4)
      expect(call.minHbar).toBeCloseTo(((6 / lpSupply) * rHbar) * 0.97, 4)
      expect(result).toMatchObject({ tx_ids: ['0.0.1@3.3'], usdc_out: 20, hbar_out: 450 })
    })

    it('rejects zero or negative LP tokens as BAD_INPUT', async () => {
      const err = await rejectedWith(new SaucerSwapClient(settings, fakeFetch(pools), executor).removeLiquidity(0))
      expect(err.code).toBe('BAD_INPUT')
    })
  })
})

describe('evmAddressOf', () => {
  it('returns the EVM alias address the mirror node reports for the account', async () => {
    const calls: string[] = []
    const fn = (async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ evm_address: '0xabc0000000000000000000000000000000000def' }), { status: 200 })
    }) as unknown as typeof fetch
    expect(await evmAddressOf('0.0.1234', 'https://testnet.mirrornode.hedera.com', fn)).toBe('0xabc0000000000000000000000000000000000def')
    expect(calls[0]).toBe('https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.1234')
  })

  it('throws UPSTREAM_ERROR when the mirror node has no address for the account', async () => {
    const fn = (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch
    await expect(evmAddressOf('0.0.1234', 'https://testnet.mirrornode.hedera.com', fn)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
  })
})
