import { createSecureClient, forkEnvironmentConfig, OrderSide, relayerApiKey } from '@polymarket/client'
import { privateKey } from '@polymarket/client/viem'
import { ToolError } from '../errors.js'

export interface PolymarketLiveSettings {
  privateKey: string
  walletAddress: string
}

export interface LiveFill {
  orderId: string
  /** Polygon transaction hashes of the settled fill; empty if settlement is still pending */
  txHashes: string[]
  /** what the exchange says it filled: dollars (spent on a buy, received on a sell) and shares. 0 when it does not say */
  usd: number
  shares: number
}

/** The only place that sends real Polymarket orders. Faked in tests. */
export interface PolymarketLive {
  buy(a: { tokenId: string; usd: number; maxPrice: number }): Promise<LiveFill>
  sell(a: { tokenId: string; shares: number; minPrice: number }): Promise<LiveFill>
}

const hexKey = (raw: string) => {
  const hex = raw.trim().replace(/^["']|["']$/g, '').replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new ToolError('UPSTREAM_ERROR', 'polymarket: the private key is not 64 hex characters')
  return `0x${hex}` as `0x${string}`
}

export function createPolymarketLive(settings: PolymarketLiveSettings): PolymarketLive {
  const wallet = settings.walletAddress.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new ToolError('UPSTREAM_ERROR', 'polymarket: the wallet address is not a 0x address')
  let clientPromise: ReturnType<typeof createSecureClient> | undefined
  const client = () => (clientPromise ??= createSecureClient({ wallet: wallet as `0x${string}`, signer: privateKey(hexKey(settings.privateKey)), ...(process.env.RELAYER_API_KEY && process.env.RELAYER_API_KEY_ADDRESS ? { apiKey: relayerApiKey({ key: process.env.RELAYER_API_KEY.trim(), address: process.env.RELAYER_API_KEY_ADDRESS.trim() }) } : {}), environment: forkEnvironmentConfig({ name: 'production-rpc', rpc: process.env.POLYGON_RPC_URL ?? 'https://polygon-bor-rpc.publicnode.com' }) }))

  const settle = async (c: Awaited<ReturnType<typeof createSecureClient>>, response: { ok: boolean; message?: string; orderId?: string; makingAmount?: string | number; takingAmount?: string | number }, side: 'buy' | 'sell'): Promise<LiveFill> => {
    if (!response.ok || !response.orderId) throw new ToolError('UPSTREAM_ERROR', `polymarket rejected the order: ${response.message ?? 'no reason given'}`)
    let hashes: string[] = []
    try {
      hashes = (await c.waitForOrderFillSettlement(response as never)).map(String)
    } catch {
      hashes = []
    }
    // For a buy, making is the dollars spent and taking the shares received; for a sell it is the other way round.
    const making = Number(response.makingAmount)
    const taking = Number(response.takingAmount)
    const ok = Number.isFinite(making) && Number.isFinite(taking)
    return { orderId: response.orderId, txHashes: hashes, usd: ok ? (side === 'buy' ? making : taking) : 0, shares: ok ? (side === 'buy' ? taking : making) : 0 }
  }

  return {
    async buy({ tokenId, usd, maxPrice }) {
      const c = await client()
      await c.setupTradingApprovals()
      const response = await c.placeMarketOrder({ assetId: tokenId, side: OrderSide.BUY, amount: usd.toFixed(2), maxPrice: maxPrice.toFixed(3) })
      return settle(c, response as never, 'buy')
    },
    async sell({ tokenId, shares, minPrice }) {
      const c = await client()
      const response = await c.placeMarketOrder({ assetId: tokenId, side: OrderSide.SELL, shares: shares.toFixed(2), minPrice: minPrice.toFixed(3) })
      return settle(c, response as never, 'sell')
    },
  }
}
