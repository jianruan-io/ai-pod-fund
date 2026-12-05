import type { LedgerEvent, Role } from '../types.js'

/** Hedera topic messages are capped at 1024 bytes; stay safely under it. */
export const MAX_BYTES = 1000

export type Sha256 = (text: string) => Promise<string>

const byteLength = (s: string) => new TextEncoder().encode(s).length

/** The exact text posted to the topic for an event. Long free text is dropped to fit. */
export function encodeEvent(event: LedgerEvent): string {
  let message = JSON.stringify(event)
  if (byteLength(message) > MAX_BYTES) {
    const { rationale: _r, question: _q, ...slim } = event.data as Record<string, unknown>
    message = JSON.stringify({ ...event, data: slim })
  }
  return message
}

/** Counter and previous-hash for the next event of a role, from the events seen so far. */
export async function nextLink(events: LedgerEvent[], role: Role, sha256: Sha256): Promise<{ seq: number; prev: string }> {
  let last: LedgerEvent | undefined
  for (const e of events) {
    if (e.role === role && typeof e.seq === 'number' && (!last || e.seq > (last.seq as number))) last = e
  }
  if (!last) return { seq: 1, prev: '' }
  return { seq: (last.seq as number) + 1, prev: await sha256(encodeEvent(last)) }
}
