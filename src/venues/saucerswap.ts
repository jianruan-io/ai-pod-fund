import {
  AccountAllowanceApproveTransaction,
  AccountId,
  Client,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  PrivateKey,
  Status,
  TokenAssociateTransaction,
} from '@hiero-ledger/sdk'
import { Interface } from 'ethers'
import type { SaucerSettings } from '../config.js'
import { ToolError } from '../errors.js'

type Fetch = typeof fetch
type Raw = Record<string, any>

const FEE = 0.997 // SaucerSwap V1 pools charge 0.3% on the input side
const USDC_DECIMALS = 6
const HBAR_DECIMALS = 8
const LP_DECIMALS = 8

export interface PoolState {
  pool_contract_id: string
  pair: 'USDC/HBAR'
  lp_token_id: string
  usdc_token_id: string
  reserve_usdc: number
  reserve_hbar: number
  lp_supply: number
  hbar_price_usd: number
  usdc_price_usd: number
  lp_price_usd: number
  fee_pct: number
}

export interface AddQuote {
  hbar_to_swap: number
  hbar_to_add: number
  usdc_expected: number
}

export interface AddResult {
  tx_ids: string[]
  lp_tokens: number
  usdc_amount: number
  hbar_amount: number
  hbar_spent: number
  fee_hbar: number
}

export interface RemoveResult {
  tx_ids: string[]
  usdc_out: number
  hbar_out: number
  fee_hbar: number
}

interface TokenIds {
  usdcTokenId: string
  lpTokenId: string
}

/** The one place that touches the Hedera network. Faked in unit tests, real in `pnpm check:live`. */
export interface SaucerExecutor {
  swapHbarForUsdc(a: TokenIds & { hbar: number; minUsdc: number }): Promise<{ txId: string; usdcOut: number; feeHbar: number }>
  addLiquidity(a: TokenIds & { usdc: number; hbar: number; minUsdc: number; minHbar: number }): Promise<{ txId: string; usdcUsed: number; hbarUsed: number; lpTokens: number; feeHbar: number }>
  removeLiquidity(a: TokenIds & { lpTokens: number; minUsdc: number; minHbar: number }): Promise<{ txId: string; usdcOut: number; hbarOut: number; feeHbar: number }>
}

const floorTo = (x: number, decimals: number) => Math.floor(x * 10 ** decimals) / 10 ** decimals

export class SaucerSwapClient {
  constructor(
    private readonly settings: SaucerSettings,
    private readonly fetchFn: Fetch = fetch,
    private readonly executor?: SaucerExecutor,
    private readonly secrets: string[] = [],
  ) {}

  private clean(message: string): string {
    return this.secrets.reduce((text, secret) => (secret ? text.split(secret).join('[redacted]') : text), message)
  }

  async getPoolState(): Promise<PoolState> {
    let res: Response
    try {
      res = await this.fetchFn(`${this.settings.apiUrl}/pools`)
    } catch (err) {
      throw new ToolError('UPSTREAM_ERROR', this.clean(`saucerswap request failed: ${(err as Error).message}`))
    }
    if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `saucerswap answered ${res.status}`)
    const pools = (await res.json()) as Raw[]
    const p = pools.find((x) => x.contractId === this.settings.poolContractId)
    if (!p || p.tokenA?.symbol !== 'USDC' || p.tokenB?.symbol !== 'HBAR') {
      throw new ToolError('NOT_FOUND', `no USDC/HBAR pool ${this.settings.poolContractId}`)
    }
    const reserveUsdc = Number(p.tokenReserveA) / 10 ** USDC_DECIMALS
    const reserveHbar = Number(p.tokenReserveB) / 10 ** HBAR_DECIMALS
    const lpSupply = Number(p.lpTokenReserve) / 10 ** LP_DECIMALS
    const hbarPrice = Number(p.tokenB.priceUsd)
    const usdcPrice = Number(p.tokenA.priceUsd)
    return {
      pool_contract_id: p.contractId,
      pair: 'USDC/HBAR',
      lp_token_id: p.lpToken.id,
      usdc_token_id: p.tokenA.id,
      reserve_usdc: reserveUsdc,
      reserve_hbar: reserveHbar,
      lp_supply: lpSupply,
      hbar_price_usd: hbarPrice,
      usdc_price_usd: usdcPrice,
      lp_price_usd: lpSupply > 0 ? (reserveUsdc * usdcPrice + reserveHbar * hbarPrice) / lpSupply : 0,
      fee_pct: 0.3,
    }
  }

  private quote(state: PoolState, budgetUsd: number): AddQuote {
    if (!(budgetUsd > 0)) throw new ToolError('BAD_INPUT', 'budget_usd must be above 0')
    const hbarTotal = budgetUsd / state.hbar_price_usd
    const hbarToSwap = hbarTotal / 2
    const out = (hbarToSwap * FEE * state.reserve_usdc) / (state.reserve_hbar + hbarToSwap * FEE)
    const usdcExpected = floorTo(out, USDC_DECIMALS)
    if (usdcExpected <= 0) throw new ToolError('BAD_INPUT', 'budget_usd is too small to swap into any USDC')
    return { hbar_to_swap: hbarToSwap, hbar_to_add: hbarTotal - hbarToSwap, usdc_expected: usdcExpected }
  }

  async quoteAdd(budgetUsd: number): Promise<AddQuote> {
    return this.quote(await this.getPoolState(), budgetUsd)
  }

  private needExecutor(): SaucerExecutor {
    if (!this.executor) throw new ToolError('UPSTREAM_ERROR', 'saucerswap: not configured (Hedera account and key are missing)')
    return this.executor
  }

  private wrap(err: unknown): ToolError {
    if (err instanceof ToolError) return err
    return new ToolError('UPSTREAM_ERROR', this.clean(`saucerswap transaction failed: ${(err as Error).message}`))
  }

  async addLiquidity(budgetUsd: number): Promise<AddResult> {
    const executor = this.needExecutor()
    const state = await this.getPoolState()
    const q = this.quote(state, budgetUsd)
    const keep = 1 - this.settings.slippagePct / 100
    const tokens = { usdcTokenId: state.usdc_token_id, lpTokenId: state.lp_token_id }
    try {
      const swap = await executor.swapHbarForUsdc({ ...tokens, hbar: q.hbar_to_swap, minUsdc: q.usdc_expected * keep })
      const add = await executor.addLiquidity({
        ...tokens, usdc: swap.usdcOut, hbar: q.hbar_to_add, minUsdc: swap.usdcOut * keep, minHbar: q.hbar_to_add * keep,
      })
      return {
        tx_ids: [swap.txId, add.txId],
        lp_tokens: add.lpTokens,
        usdc_amount: add.usdcUsed,
        hbar_amount: add.hbarUsed,
        hbar_spent: q.hbar_to_swap + add.hbarUsed,
        fee_hbar: swap.feeHbar + add.feeHbar,
      }
    } catch (err) {
      throw this.wrap(err)
    }
  }

  async removeLiquidity(lpTokens: number): Promise<RemoveResult> {
    if (!(lpTokens > 0)) throw new ToolError('BAD_INPUT', 'lp_tokens must be above 0')
    const executor = this.needExecutor()
    const state = await this.getPoolState()
    const share = lpTokens / state.lp_supply
    const keep = 1 - this.settings.slippagePct / 100
    try {
      const r = await executor.removeLiquidity({
        usdcTokenId: state.usdc_token_id, lpTokenId: state.lp_token_id, lpTokens,
        minUsdc: share * state.reserve_usdc * keep, minHbar: share * state.reserve_hbar * keep,
      })
      return { tx_ids: [r.txId], usdc_out: r.usdcOut, hbar_out: r.hbarOut, fee_hbar: r.feeHbar }
    } catch (err) {
      throw this.wrap(err)
    }
  }
}

// ---- Real Hedera executor (SaucerSwap V1 router, UniswapV2-style ABI) ----

const ROUTER_ABI = new Interface([
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function addLiquidityETH(address token, uint256 amountTokenDesired, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline) payable returns (uint256 amountToken, uint256 amountETH, uint256 liquidity)',
  'function removeLiquidityETH(address token, uint256 liquidity, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline) returns (uint256 amountToken, uint256 amountETH)',
])

/** Hedera ids map to a 20-byte EVM address: the number, zero-padded ("long zero" form). */
const longZero = (id: string) => `0x${BigInt(id.split('.')[2]!).toString(16).padStart(40, '0')}`

/**
 * The router sends tokens to an EVM address. For an account with an ECDSA key that must be the account's
 * alias address (from the mirror node); the long-zero form makes the router's token transfer revert.
 */
export async function evmAddressOf(accountId: string, mirrorUrl: string, fetchFn: Fetch = fetch): Promise<string> {
  let res: Response
  try {
    res = await fetchFn(`${mirrorUrl}/api/v1/accounts/${accountId}`)
  } catch (err) {
    throw new ToolError('UPSTREAM_ERROR', `mirror node request failed: ${(err as Error).message}`)
  }
  if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `mirror node answered ${res.status} for account ${accountId}`)
  const body = (await res.json()) as { evm_address?: string }
  if (!body.evm_address) throw new ToolError('UPSTREAM_ERROR', `mirror node has no EVM address for account ${accountId}`)
  return body.evm_address
}

// Gas limits found by simulating against the mirror node: remove needs about 3M (1.5M ran out inside the router).
const GAS_SWAP = 1_000_000
const GAS_ADD = 2_500_000
const GAS_REMOVE = 4_000_000

const WHBAR_TOKEN_TESTNET = '0.0.15058'
const toUnits = (x: number, decimals: number) => BigInt(Math.floor(x * 10 ** decimals))
const fromUnits = (x: bigint, decimals: number) => Number(x) / 10 ** decimals

export function createHederaSaucerExecutor(
  hedera: { accountId: string; privateKey: string; network?: 'testnet' | 'mainnet' },
  saucer: SaucerSettings,
  mirrorUrl: string,
  whbarTokenId = saucer.whbarTokenId || WHBAR_TOKEN_TESTNET,
): SaucerExecutor & { close(): void } {
  const client = hedera.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()
  const account = AccountId.fromString(hedera.accountId)
  client.setOperator(account, PrivateKey.fromStringECDSA(hedera.privateKey))
  const router = ContractId.fromString(saucer.routerContractId)
  let myAddress: string | undefined
  const me = async () => (myAddress ??= await evmAddressOf(hedera.accountId, mirrorUrl))
  const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 300)
  const addr = longZero
  const associated = new Set<string>()

  async function associate(tokenId: string): Promise<void> {
    if (associated.has(tokenId)) return
    try {
      const tx = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([tokenId]).execute(client)
      await tx.getReceipt(client)
    } catch (err) {
      if (!String((err as { status?: unknown }).status ?? err).includes(Status.TokenAlreadyAssociatedToAccount.toString()) && !String(err).includes('TOKEN_ALREADY_ASSOCIATED')) throw err
    }
    associated.add(tokenId)
  }

  async function approve(tokenId: string, amount: bigint): Promise<void> {
    const tx = await new AccountAllowanceApproveTransaction()
      .approveTokenAllowance(tokenId, account, AccountId.fromString(saucer.routerContractId), Number(amount))
      .execute(client)
    await tx.getReceipt(client)
  }

  async function call(fn: 'swapExactETHForTokens' | 'addLiquidityETH' | 'removeLiquidityETH', args: unknown[], payableHbar: number, gas: number) {
    const tx = new ContractExecuteTransaction()
      .setContractId(router)
      .setGas(gas)
      .setFunctionParameters(Buffer.from(ROUTER_ABI.encodeFunctionData(fn, args).slice(2), 'hex'))
    if (payableHbar > 0) tx.setPayableAmount(Hbar.fromTinybars(Math.floor(payableHbar * 10 ** HBAR_DECIMALS)))
    const response = await tx.execute(client)
    const record = await response.getRecord(client)
    const decoded = ROUTER_ABI.decodeFunctionResult(fn, record.contractFunctionResult!.bytes)
    return { txId: record.transactionId.toString(), feeHbar: record.transactionFee.toTinybars().toNumber() / 10 ** HBAR_DECIMALS, decoded }
  }

  return {
    async swapHbarForUsdc(a) {
      await associate(a.usdcTokenId)
      const r = await call('swapExactETHForTokens', [toUnits(a.minUsdc, USDC_DECIMALS), [addr(whbarTokenId), addr(a.usdcTokenId)], await me(), deadline()], a.hbar, GAS_SWAP)
      const amounts = r.decoded[0] as bigint[]
      return { txId: r.txId, usdcOut: fromUnits(amounts[amounts.length - 1]!, USDC_DECIMALS), feeHbar: r.feeHbar }
    },
    async addLiquidity(a) {
      await associate(a.lpTokenId)
      await approve(a.usdcTokenId, toUnits(a.usdc, USDC_DECIMALS))
      const r = await call(
        'addLiquidityETH',
        [addr(a.usdcTokenId), toUnits(a.usdc, USDC_DECIMALS), toUnits(a.minUsdc, USDC_DECIMALS), toUnits(a.minHbar, HBAR_DECIMALS), await me(), deadline()],
        a.hbar,
        GAS_ADD,
      )
      return {
        txId: r.txId, feeHbar: r.feeHbar,
        usdcUsed: fromUnits(r.decoded[0] as bigint, USDC_DECIMALS),
        hbarUsed: fromUnits(r.decoded[1] as bigint, HBAR_DECIMALS),
        lpTokens: fromUnits(r.decoded[2] as bigint, LP_DECIMALS),
      }
    },
    async removeLiquidity(a) {
      await approve(a.lpTokenId, toUnits(a.lpTokens, LP_DECIMALS))
      const r = await call(
        'removeLiquidityETH',
        [addr(a.usdcTokenId), toUnits(a.lpTokens, LP_DECIMALS), toUnits(a.minUsdc, USDC_DECIMALS), toUnits(a.minHbar, HBAR_DECIMALS), await me(), deadline()],
        0,
        GAS_REMOVE,
      )
      return { txId: r.txId, feeHbar: r.feeHbar, usdcOut: fromUnits(r.decoded[0] as bigint, USDC_DECIMALS), hbarOut: fromUnits(r.decoded[1] as bigint, HBAR_DECIMALS) }
    },
    close() {
      client.close()
    },
  }
}
