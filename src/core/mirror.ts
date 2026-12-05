import { ToolError } from '../errors.js'

export interface TopicMessage {
  text: string
  sequence_number: number
  consensus_timestamp: string
}

const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))

/** Every message of a topic, oldest first, read from the public mirror node. Works in Node and in a browser. */
export async function fetchTopicMessages(mirrorUrl: string, topicId: string, fetchFn: typeof fetch = fetch): Promise<TopicMessage[]> {
  const out: TopicMessage[] = []
  const pending = new Map<string, { parts: Map<number, string>; first: { sequence_number: number; consensus_timestamp: string } }>()
  let url: string | null = `${mirrorUrl}/api/v1/topics/${topicId}/messages?limit=100&order=asc`
  while (url) {
    let res: Response
    try {
      res = await fetchFn(url)
    } catch (err) {
      throw new ToolError('UPSTREAM_ERROR', `mirror node request failed: ${(err as Error).message}`)
    }
    if (!res.ok) throw new ToolError('UPSTREAM_ERROR', `mirror node answered ${res.status}`)
    const body = (await res.json()) as {
      messages?: Array<{ message: string; sequence_number: number; consensus_timestamp: string; chunk_info?: { initial_transaction_id?: { account_id?: string; transaction_valid_start?: string }; number?: number; total?: number } }>
      links?: { next?: string | null }
    }
    for (const m of body.messages ?? []) {
      const c = m.chunk_info
      const total = c?.total ?? 1
      if (c && total > 1 && c.initial_transaction_id) {
        // Hedera splits a message over 1,024 bytes into chunks. Join them back into the one message that was sent.
        const key = `${c.initial_transaction_id.account_id}@${c.initial_transaction_id.transaction_valid_start}`
        const part = pending.get(key) ?? { parts: new Map<number, string>(), first: m }
        part.parts.set(c.number ?? 1, decode(m.message))
        pending.set(key, part)
        if (part.parts.size === total) {
          pending.delete(key)
          const text = [...part.parts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('')
          out.push({ text, sequence_number: part.first.sequence_number, consensus_timestamp: part.first.consensus_timestamp })
        }
        continue
      }
      out.push({ text: decode(m.message), sequence_number: m.sequence_number, consensus_timestamp: m.consensus_timestamp })
    }
    url = body.links?.next ? `${mirrorUrl}${body.links.next}` : null
  }
  return out
}
