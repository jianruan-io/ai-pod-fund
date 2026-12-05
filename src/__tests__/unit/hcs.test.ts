import { describe, it, expect, beforeEach } from 'vitest'
import { createMock, type DeepMocked } from '@golevelup/ts-vitest'
import { createHcsMirror, type HcsClient } from '../../hcs.js'
import { buildEvent } from '../__fixtures__/builders.js'

const hedera = { accountId: '0.0.1234', privateKey: '3030020100300706052b8104000a04220420deadbeef', topicId: '0.0.5678' }

describe('hcs mirror', () => {
  let client: DeepMocked<HcsClient>

  beforeEach(() => {
    client = createMock<HcsClient>()
  })

  describe('close', () => {
    it('closes the client after a send so a one-off script can exit', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.post(buildEvent({ type: 'deny' }))
      mirror.close()
      expect(client.close).toHaveBeenCalledTimes(1)
    })

    it('does nothing when nothing was ever sent', () => {
      const mirror = createHcsMirror(hedera, () => client)
      expect(() => mirror.close()).not.toThrow()
      expect(client.close).not.toHaveBeenCalled()
    })
  })

  describe('post', () => {
    it('sends each ledger event as one message to the topic and waits for the receipt', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.post(buildEvent({ type: 'deny' }))
      await mirror.post(buildEvent({ type: 'veto' }))
      expect(client.submit).toHaveBeenCalledTimes(2)
      expect(client.submit).toHaveBeenCalledWith('0.0.5678', expect.stringContaining('"type":"deny"'))
    })

    it('sends nothing, reports not configured and does not fail when settings are absent', async () => {
      const mirror = createHcsMirror(undefined, () => client)
      expect(mirror.configured).toBe(false)
      await expect(mirror.post(buildEvent({ type: 'deny' }))).resolves.toBeUndefined()
      expect(client.submit).not.toHaveBeenCalled()
    })

    it('fails the caller with UPSTREAM_ERROR when the network send fails, so nothing runs without a receipt', async () => {
      client.submit.mockRejectedValue(new Error('network down'))
      const mirror = createHcsMirror(hedera, () => client)
      expect(mirror.configured).toBe(true)
      await expect(mirror.post(buildEvent({ type: 'deny' }))).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' })
    })

    it('sends a message under 1000 bytes even when rationale and question are long', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.post(buildEvent({ type: 'fill', data: { rationale: 'x'.repeat(3000), question: 'q'.repeat(500) } }))
      expect(Buffer.byteLength(String(client.submit.mock.calls[0]![1]))).toBeLessThanOrEqual(1000)
    })

    it('does not put the private key in the error when a send fails', async () => {
      client.submit.mockRejectedValue(new Error(`bad key ${hedera.privateKey}`))
      const mirror = createHcsMirror(hedera, () => client)
      const err = await mirror.post(buildEvent({ type: 'deny' })).catch((e) => e)
      expect(String(err.message)).not.toContain(hedera.privateKey)
    })

    it('never puts the private key in a message', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.post(buildEvent({ type: 'deny' }))
      const sent = client.submit.mock.calls.map((c) => String(c[1])).join('')
      expect(sent).not.toContain(hedera.privateKey)
    })
  })
})
