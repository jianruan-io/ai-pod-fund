import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk'
import type { HederaSettings } from './config.js'
import type { LedgerEvent } from './types.js'
import { encodeEvent } from './core/chain.js'
import { ToolError } from './errors.js'

export interface HcsClient {
  submit(topicId: string, message: string): Promise<string | void>
  close?(): void
}

export interface HcsMirror {
  /** True when a topic is configured; events then must be posted before the action they describe runs. */
  readonly configured: boolean
  /** Post one event and wait for the receipt. Throws UPSTREAM_ERROR when it cannot; resolves without sending when no topic is configured. */
  post(event: LedgerEvent): Promise<string | void>
  /** Release the network connection. One-off scripts call this so the process can exit. */
  close(): void
}

function defaultFactory(settings: HederaSettings): HcsClient {
  const client = settings.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()
  client.setOperator(settings.accountId, PrivateKey.fromStringECDSA(settings.privateKey))
  return {
    async submit(topicId, message) {
      const tx = await new TopicMessageSubmitTransaction({ topicId, message }).execute(client)
      await tx.getReceipt(client)
      return tx.transactionId?.toString()
    },
    close() {
      client.close()
    },
  }
}

export function createHcsMirror(
  settings: HederaSettings | undefined,
  factory: (s: HederaSettings) => HcsClient = defaultFactory,
): HcsMirror {
  let client: HcsClient | undefined
  let warned = false
  return {
    configured: settings !== undefined,
    async post(event) {
      if (!settings) {
        if (!warned) {
          warned = true
          process.stderr.write('no Hedera topic configured: events are kept locally only\n')
        }
        return
      }
      try {
        client ??= factory(settings)
        return (await client.submit(settings.topicId, encodeEvent(event))) || undefined
      } catch (err) {
        const text = String((err as Error)?.message ?? err).split(settings.privateKey).join('[key]')
        throw new ToolError('UPSTREAM_ERROR', `could not post to the Hedera topic: ${text}`)
      }
    },
    close() {
      client?.close?.()
    },
  }
}
