// Real wallet balances, read from public chain data. No keys: both reads take only an address.
import { ToolError } from './errors.js'

type FetchFn = typeof fetch

/** The collateral token Polymarket trades in (6 decimals), as reported by the SDK's production environment. */
export const POLYMARKET_COLLATERAL_TOKEN = '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB'
export const DEFAULT_POLYGON_RPC = 'https://polygon-bor-rpc.publicnode.com'
/** Native USDC on Hedera mainnet (6 decimals). */
export const HEDERA_MAINNET_USDC = '0.0.456858'

/** Dollars of collateral held by a Polymarket wallet on Polygon (ERC-20 balanceOf over JSON-RPC). */
export async function polymarketBalanceUsd(wallet: string, opts: { rpcUrl?: string; token?: string; fetchFn?: FetchFn } = {}): Promise<number> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new ToolError('BAD_INPUT', 'polymarket balance: the wallet is not a 0x address')
  const fetchFn = opts.fetchFn ?? fetch
  const data = `0x70a08231${wallet.slice(2).toLowerCase().padStart(64, '0')}`
  const res = await fetchFn(opts.rpcUrl ?? DEFAULT_POLYGON_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: opts.token ?? POLYMARKET_COLLATERAL_TOKEN, data }, 'latest'] }),
  })
  if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `polygon rpc answered ${res.status}`)
  const body = (await res.json()) as { result?: string; error?: { message?: string } }
  if (!body.result || body.error) throw new ToolError('UPSTREAM_ERROR', `polygon rpc: ${body.error?.message ?? 'no result'}`)
  return Number(BigInt(body.result)) / 1e6
}

export interface HederaBalance {
  hbar: number
  hbarUsd: number
  usdc: number
  /** every other token the account holds, listed so nothing is hidden; not valued */
  otherTokens: Array<{ token_id: string; balance: number }>
  totalUsd: number
}

/** HBAR (at the network exchange rate) plus native USDC held by a Hedera account, read from the mirror node. */
export async function hederaBalanceUsd(accountId: string, opts: { mirrorUrl: string; usdcTokenId?: string; fetchFn?: FetchFn }): Promise<HederaBalance> {
  const fetchFn = opts.fetchFn ?? fetch
  const get = async (path: string) => {
    const res = await fetchFn(`${opts.mirrorUrl}${path}`)
    if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `mirror node answered ${res.status} for ${path.split('?')[0]}`)
    return res.json() as Promise<any>
  }
  const [acct, rate] = await Promise.all([get(`/api/v1/accounts/${accountId}`), get('/api/v1/network/exchangerate')])
  const hbar = Number(acct.balance?.balance ?? 0) / 1e8
  const usdPerHbar = Number(rate.current_rate.cent_equivalent) / Number(rate.current_rate.hbar_equivalent) / 100
  const usdcId = opts.usdcTokenId ?? HEDERA_MAINNET_USDC
  let usdc = 0
  const otherTokens: HederaBalance['otherTokens'] = []
  for (const t of (acct.balance?.tokens ?? []) as Array<{ token_id: string; balance: number }>) {
    if (t.token_id === usdcId) usdc = t.balance / 1e6
    else if (t.balance > 0) otherTokens.push({ token_id: t.token_id, balance: t.balance })
  }
  const hbarUsd = hbar * usdPerHbar
  return { hbar, hbarUsd, usdc, otherTokens, totalUsd: hbarUsd + usdc }
}
