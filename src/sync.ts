import type { Ledger } from './ledger.js'
import { fetchTopicMessages } from './core/mirror.js'
import type { LedgerEvent } from './types.js'

export interface SyncResult {
  rebuilt: boolean
  events: number
  skipped: number
}

/**
 * The topic is the truth; the local file is a cache. When the cache is empty (new computer, deleted file),
 * rebuild it from the topic. A cache that already has events is left alone.
 */
export async function rebuildCacheIfEmpty(ledger: Ledger, mirrorUrl: string, topicId: string, fetchFn: typeof fetch = fetch): Promise<SyncResult> {
  if (!ledger.isEmpty()) return { rebuilt: false, events: 0, skipped: 0 }
  const messages = await fetchTopicMessages(mirrorUrl, topicId, fetchFn)
  const events: LedgerEvent[] = []
  let skipped = 0
  for (const m of messages) {
    try {
      const e = JSON.parse(m.text) as LedgerEvent
      if (typeof e?.id === 'string' && typeof e.type === 'string' && typeof e.role === 'string') events.push(e)
      else skipped += 1
    } catch {
      skipped += 1
    }
  }
  if (events.length > 0) ledger.replaceAll(events)
  return { rebuilt: events.length > 0, events: events.length, skipped }
}
