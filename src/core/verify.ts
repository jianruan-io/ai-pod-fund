import type { LedgerEvent, Role } from '../types.js'
import type { Sha256 } from './chain.js'

export interface VerifyIssue {
  role: Role
  kind: 'gap' | 'bad_link' | 'duplicate'
  seq: number
  detail: string
}

export interface VerifyResult {
  ok: boolean
  issues: VerifyIssue[]
  /** messages with chain fields that were checked */
  checked: number
  /** older events without chain fields: counted, not checked */
  legacy: number
  /** text that was not one of our events */
  skipped: number
}

/** Check every role's chain in topic order: counters run 1, 2, 3 with no gap, and each message names the hash of the one before. */
export async function verifyChains(texts: string[], sha256: Sha256): Promise<VerifyResult> {
  const issues: VerifyIssue[] = []
  const last = new Map<Role, { seq: number; text: string }>()
  let checked = 0
  let legacy = 0
  let skipped = 0

  for (const text of texts) {
    let event: LedgerEvent
    try {
      event = JSON.parse(text) as LedgerEvent
    } catch {
      skipped += 1
      continue
    }
    if (typeof event !== 'object' || event === null || typeof event.type !== 'string' || typeof event.role !== 'string') {
      skipped += 1
      continue
    }
    if (typeof event.seq !== 'number') {
      legacy += 1
      continue
    }
    checked += 1
    const role = event.role
    const prior = last.get(role)
    const expected = prior ? prior.seq + 1 : 1

    if (prior && event.seq === prior.seq) {
      issues.push({ role, kind: 'duplicate', seq: event.seq, detail: `${role} counter ${event.seq} appears twice` })
      continue
    }
    if (event.seq > expected) {
      for (let missing = expected; missing < event.seq; missing += 1) {
        issues.push({ role, kind: 'gap', seq: missing, detail: `${role} message ${missing} is missing` })
      }
    } else if (event.seq < expected) {
      issues.push({ role, kind: 'duplicate', seq: event.seq, detail: `${role} counter ${event.seq} is out of order` })
      continue
    } else {
      const want = prior ? await sha256(prior.text) : ''
      if ((event.prev ?? '') !== want) {
        issues.push({ role, kind: 'bad_link', seq: event.seq, detail: `${role} message ${event.seq} does not match the one before it` })
      }
    }
    last.set(role, { seq: event.seq, text })
  }
  return { ok: issues.length === 0, issues, checked, legacy, skipped }
}
