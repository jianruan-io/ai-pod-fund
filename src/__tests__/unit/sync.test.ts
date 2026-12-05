import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchTopicMessages } from '../../core/mirror.js'
import { rebuildCacheIfEmpty } from '../../sync.js'
import { Ledger } from '../../ledger.js'
import { replay } from '../../core/replay.js'
import { buildConfig, buildEvent } from '../__fixtures__/builders.js'

const MIRROR = 'https://mirror.test'
const b64 = (s: string) => Buffer.from(s).toString('base64')

/** A fake mirror node that serves messages in pages of `pageSize`. */
function fakeMirror(texts: string[], pageSize = 100, fail = false) {
  const calls: string[] = []
  const fn = (async (url: string) => {
    calls.push(url)
    if (fail) return new Response('down', { status: 503 })
    const offset = Number(new URL(url).searchParams.get('offset') ?? 0)
    const slice = texts.slice(offset, offset + pageSize)
    const next = offset + pageSize < texts.length ? `/api/v1/topics/0.0.9/messages?limit=${pageSize}&order=asc&offset=${offset + pageSize}` : null
    return new Response(
      JSON.stringify({
        messages: slice.map((t, i) => ({ message: b64(t), sequence_number: offset + i + 1, consensus_timestamp: `1796000000.${String(offset + i).padStart(9, '0')}` })),
        links: { next },
      }),
      { status: 200 },
    )
  }) as unknown as typeof fetch
  return { fn, calls }
}

describe('fetchTopicMessages', () => {
  it('decodes every message and keeps the order', async () => {
    const { fn } = fakeMirror(['a', 'b', 'c'])
    const msgs = await fetchTopicMessages(MIRROR, '0.0.9', fn)
    expect(msgs.map((m) => m.text)).toEqual(['a', 'b', 'c'])
    expect(msgs[0]).toMatchObject({ sequence_number: 1, consensus_timestamp: '1796000000.000000000' })
  })

  it('follows the next link until every page is read', async () => {
    const { fn, calls } = fakeMirror(['a', 'b', 'c', 'd', 'e'], 2)
    const msgs = await fetchTopicMessages(MIRROR, '0.0.9', fn)
    expect(msgs).toHaveLength(5)
    expect(calls).toHaveLength(3)
  })

  it('joins a message that Hedera split into chunks back into one', async () => {
    const whole = JSON.stringify({ id: 'x', note: 'a'.repeat(30) })
    const tx = { account_id: '0.0.5', transaction_valid_start: '1796511913.468210175' }
    const fn = (async () =>
      new Response(
        JSON.stringify({
          messages: [
            { message: b64('first'), sequence_number: 1, consensus_timestamp: '1796000000.000000001' },
            { message: b64(whole.slice(0, 20)), sequence_number: 2, consensus_timestamp: '1796000000.000000002', chunk_info: { initial_transaction_id: tx, number: 1, total: 2 } },
            { message: b64(whole.slice(20)), sequence_number: 3, consensus_timestamp: '1796000000.000000003', chunk_info: { initial_transaction_id: tx, number: 2, total: 2 } },
            { message: b64('last'), sequence_number: 4, consensus_timestamp: '1796000000.000000004' },
          ],
          links: { next: null },
        }),
        { status: 200 },
      )) as unknown as typeof fetch
    const msgs = await fetchTopicMessages(MIRROR, '0.0.9', fn)
    expect(msgs.map((m) => m.text)).toEqual(['first', whole, 'last'])
    expect(msgs[1]).toMatchObject({ sequence_number: 2, consensus_timestamp: '1796000000.000000002' })
  })

  it('fails with UPSTREAM_ERROR when the mirror node is down', async () => {
    const { fn } = fakeMirror([], 100, true)
    await expect(fetchTopicMessages(MIRROR, '0.0.9', fn)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
  })
})

describe('rebuildCacheIfEmpty', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sync-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const events = [
    buildEvent({ type: 'allocation', pod: 'pod_a', data: { amount_usd: 800, previous_usd: 1000, equity_usd: 1000 } }),
    buildEvent({ type: 'cost', pod: 'pod_a', data: { kind: 'gas', amount_usd: 0.5 } }),
  ]

  it('rebuilds the books after the cache file is deleted', async () => {
    const config = buildConfig()
    const ledger = new Ledger(join(dir, 'cache.jsonl'))
    events.forEach((e) => ledger.store(e))
    const before = replay(ledger.readAll(), config)
    rmSync(join(dir, 'cache.jsonl'))
    const { fn } = fakeMirror(events.map((e) => JSON.stringify(e)))
    const result = await rebuildCacheIfEmpty(ledger, MIRROR, '0.0.9', fn)
    expect(result).toMatchObject({ rebuilt: true, events: 2 })
    expect(replay(ledger.readAll(), config)).toEqual(before)
  })

  it('leaves a cache that already has events alone and does not call the mirror node', async () => {
    const ledger = new Ledger(join(dir, 'cache.jsonl'))
    ledger.store(events[0]!)
    const { fn, calls } = fakeMirror([])
    expect(await rebuildCacheIfEmpty(ledger, MIRROR, '0.0.9', fn)).toMatchObject({ rebuilt: false })
    expect(calls).toHaveLength(0)
    expect(ledger.readAll()).toHaveLength(1)
  })

  it('leaves an empty cache empty and reports UPSTREAM_ERROR when the mirror node fails', async () => {
    const ledger = new Ledger(join(dir, 'cache.jsonl'))
    const { fn } = fakeMirror([], 100, true)
    await expect(rebuildCacheIfEmpty(ledger, MIRROR, '0.0.9', fn)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    expect(ledger.readAll()).toEqual([])
  })

  it('skips messages that are not our events and counts them', async () => {
    const ledger = new Ledger(join(dir, 'cache.jsonl'))
    const { fn } = fakeMirror(['hello', JSON.stringify(events[0])])
    const result = await rebuildCacheIfEmpty(ledger, MIRROR, '0.0.9', fn)
    expect(result).toMatchObject({ rebuilt: true, events: 1, skipped: 1 })
  })
})
