import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Config } from './config.js'
import { EVENT_TYPES, type LedgerEvent, type NewEvent, type Pod } from './types.js'

const POD_VALUES = new Set<string | null>(['pod_a', 'pod_b', null])

export class Ledger {
  constructor(
    private readonly path: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Give an event its id, time and chain fields without writing it. */
  stamp(event: NewEvent, link?: { seq: number; prev: string }): LedgerEvent {
    if (!(EVENT_TYPES as readonly string[]).includes(event.type)) throw new Error(`unknown event type: ${String(event.type)}`)
    if (!POD_VALUES.has(event.pod)) throw new Error('bad pod on event')
    if (typeof event.data !== 'object' || event.data === null) throw new Error('event data must be an object')
    return { id: randomUUID(), ts: this.now().toISOString(), ...event, ...link }
  }

  /** Write an already stamped event to the local cache. */
  store(full: LedgerEvent): void {
    mkdirSync(dirname(this.path), { recursive: true })
    appendFileSync(this.path, `${JSON.stringify(full)}\n`)
  }

  append(event: NewEvent): LedgerEvent {
    const full = this.stamp(event)
    this.store(full)
    return full
  }

  isEmpty(): boolean {
    return this.readAll().length === 0
  }

  /** Replace the cache with these events. Written to a temp file first so a reader never sees half of it. */
  replaceAll(events: LedgerEvent[]): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    writeFileSync(tmp, events.map((e) => `${JSON.stringify(e)}\n`).join(''))
    renameSync(tmp, this.path)
  }

  readAll(): LedgerEvent[] {
    if (!existsSync(this.path)) return []
    const out: LedgerEvent[] = []
    for (const line of readFileSync(this.path, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as LedgerEvent)
      } catch {
        // a torn last line from a write in progress: skip it
      }
    }
    return out
  }
}

export * from './core/replay.js'
