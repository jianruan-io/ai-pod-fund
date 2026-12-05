import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk'
import type { HederaSettings } from './config.js'
import type { LedgerEvent } from './types.js'

export interface HcsClient {
  submit(topicId: string, message: string): Promise<void>
  close?(): void
}

export interface HcsMirror {
  mirror(event: LedgerEvent): Promise<void>
  /** Release the network connection. One-off scripts call this so the process can exit. */
  close(): void
}

const MAX_BYTES = 1000

function defaultFactory(settings: HederaSettings): HcsClient {
  const client = Client.forTestnet()
  client.setOperator(settings.accountId, PrivateKey.fromStringECDSA(settings.privateKey))
  return {
    async submit(topicId, message) {
      const tx = await new TopicMessageSubmitTransaction({ topicId, message }).execute(client)
      await tx.getReceipt(client)
    },
    close() {
      client.close()
    },
  }
}

function encode(event: LedgerEvent): string {
  let message = JSON.stringify(event)
  if (Buffer.byteLength(message) > MAX_BYTES) {
    const { rationale: _r, question: _q, ...slim } = event.data as Record<string, unknown>
    message = JSON.stringify({ ...event, data: slim })
  }
  return message
}

export function createHcsMirror(
  settings: HederaSettings | undefined,
  factory: (s: HederaSettings) => HcsClient = defaultFactory,
): HcsMirror {
  let client: HcsClient | undefined
  return {
    async mirror(event) {
      if (!settings) return
      try {
        client ??= factory(settings)
        await client.submit(settings.topicId, encode(event))
      } catch (err) {
        const text = String((err as Error)?.message ?? err).split(settings.privateKey).join('[key]')
        process.stderr.write(`hcs mirror failed: ${text}\n`)
      }
    },
    close() {
      client?.close?.()
    },
  }
}
