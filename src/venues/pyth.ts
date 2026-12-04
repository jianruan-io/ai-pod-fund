import { Contract, JsonRpcProvider, Wallet } from 'ethers'
import type { Config } from '../config.js'
import { ToolError } from '../errors.js'

export interface EvmClient {
  getUpdateFee(updateData: string[]): Promise<bigint>
  sendUpdate(updateData: string[], value: bigint): Promise<{ hash: string; status: number }>
  getPrice(): Promise<{ price: bigint; expo: number; publishTime: number }>
}

export interface PythSecrets {
  apiKey?: string
  accountId?: string
  privateKey?: string
}

export interface PythResult {
  tx_hash: string
  hashscan_url: string
  fee_hbar: number
  price_usd: number
  publish_time: number
  cost_usd: number
}

interface Deps {
  fetchFn?: typeof fetch
  evm?: EvmClient
  sleep?: (ms: number) => Promise<void>
}

const ABI = [
  'function getUpdateFee(bytes[] updateData) view returns (uint256)',
  'function updatePriceFeeds(bytes[] updateData) payable',
  'function getPriceUnsafe(bytes32 id) view returns (tuple(int64 price, uint64 conf, int32 expo, uint256 publishTime))',
]

export function createEthersEvm(config: Config, privateKey: string): EvmClient {
  const provider = new JsonRpcProvider(config.evmRpcUrl)
  const signer = new Wallet(privateKey.startsWith('0x') ? privateKey : `0x${privateKey}`, provider)
  const contract = new Contract(config.pythContract, ABI, signer) as Contract & Record<string, any>
  return {
    async getUpdateFee(data) {
      return (await contract.getUpdateFee!(data)) as bigint
    },
    async sendUpdate(data, value) {
      const tx = await contract.updatePriceFeeds!(data, { value })
      const receipt = await tx.wait()
      return { hash: tx.hash as string, status: Number(receipt?.status ?? 0) }
    },
    async getPrice() {
      const p = await contract.getPriceUnsafe!(`0x${config.pythFeed}`)
      return { price: BigInt(p.price), expo: Number(p.expo), publishTime: Number(p.publishTime) }
    },
  }
}

export class PythClient {
  private readonly fetchFn: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private evm?: EvmClient

  constructor(
    private readonly config: Config,
    private readonly secrets: PythSecrets,
    deps: Deps = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.evm = deps.evm
  }

  private clean(text: string): string {
    let out = text
    for (const s of [this.secrets.apiKey, this.secrets.privateKey]) if (s) out = out.split(s).join('[hidden]')
    return out
  }

  async payUpdate(): Promise<PythResult> {
    const { apiKey, accountId, privateKey } = this.secrets
    if (!apiKey || !accountId || !privateKey) {
      throw new ToolError('UPSTREAM_ERROR', 'pyth: not configured (needs PYTH_API_KEY, HEDERA_TESTNET_ACCOUNT_ID, HEDERA_TESTNET_PRIVATE_KEY)')
    }
    try {
      const evm = (this.evm ??= createEthersEvm(this.config, privateKey))
      const url = `${this.config.hermesUrl}/v2/updates/price/latest?ids[]=${this.config.pythFeed}&encoding=hex`
      const res = await this.fetchFn(url, { headers: { Authorization: `Bearer ${apiKey}` } })
      if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `pyth: hermes answered ${res.status}`)
      const body = (await res.json()) as { binary?: { data?: string[] } }
      const raw = body.binary?.data?.[0]
      if (!raw) throw new ToolError('UPSTREAM_ERROR', 'pyth: hermes returned no update data')
      const updateData = [raw.startsWith('0x') ? raw : `0x${raw}`]

      const fee = await evm.getUpdateFee(updateData)
      const sent = await evm.sendUpdate(updateData, fee)
      if (sent.status !== 1) throw new ToolError('UPSTREAM_ERROR', `pyth: transaction ${sent.hash} reverted`)
      const posted = await evm.getPrice()
      const priceUsd = Number(posted.price) * 10 ** posted.expo

      const amount = await this.paidTinybar(sent.hash)
      const feeHbar = amount / 1e8
      return {
        tx_hash: sent.hash,
        hashscan_url: `https://hashscan.io/testnet/transaction/${sent.hash}`,
        fee_hbar: feeHbar,
        price_usd: priceUsd,
        publish_time: posted.publishTime,
        cost_usd: feeHbar * priceUsd,
      }
    } catch (err) {
      if (err instanceof ToolError) throw new ToolError(err.code, this.clean(err.message))
      throw new ToolError('UPSTREAM_ERROR', this.clean(`pyth: ${(err as Error).message}`))
    }
  }

  private async paidTinybar(hash: string): Promise<number> {
    const url = `${this.config.mirrorUrl}/api/v1/contracts/results/${hash}`
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await this.fetchFn(url)
      if (res.ok) {
        const body = (await res.json()) as { amount?: number }
        return Number(body.amount ?? 0)
      }
      if (res.status !== 404) break
      await this.sleep(2000)
    }
    throw new ToolError('UPSTREAM_ERROR', 'pyth: mirror node has no record of the transaction')
  }
}
