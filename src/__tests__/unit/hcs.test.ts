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
      await mirror.mirror(buildEvent({ type: 'deny' }))
      mirror.close()
      expect(client.close).toHaveBeenCalledTimes(1)
    })

    it('does nothing when nothing was ever sent', () => {
      const mirror = createHcsMirror(hedera, () => client)
      expect(() => mirror.close()).not.toThrow()
      expect(client.close).not.toHaveBeenCalled()
    })
  })

  describe('mirror', () => {
    it('sends each ledger event as one message to the topic', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.mirror(buildEvent({ type: 'deny' }))
      await mirror.mirror(buildEvent({ type: 'veto' }))
      expect(client.submit).toHaveBeenCalledTimes(2)
      expect(client.submit).toHaveBeenCalledWith('0.0.5678', expect.stringContaining('"type":"deny"'))
    })

    it('sends nothing and does not fail when settings are absent', async () => {
      const mirror = createHcsMirror(undefined, () => client)
      await expect(mirror.mirror(buildEvent({ type: 'deny' }))).resolves.toBeUndefined()
      expect(client.submit).not.toHaveBeenCalled()
    })

    it('does not fail the caller when the network send fails', async () => {
      client.submit.mockRejectedValue(new Error('network down'))
      const mirror = createHcsMirror(hedera, () => client)
      await expect(mirror.mirror(buildEvent({ type: 'deny' }))).resolves.toBeUndefined()
    })

    it('never puts the private key in a message', async () => {
      const mirror = createHcsMirror(hedera, () => client)
      await mirror.mirror(buildEvent({ type: 'deny' }))
      const sent = client.submit.mock.calls.map((c) => String(c[1])).join('')
      expect(sent).not.toContain(hedera.privateKey)
    })
  })
})
