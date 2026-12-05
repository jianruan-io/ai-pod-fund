import { describe, expect, it } from 'vitest'
import { updownWindowMinutes } from '../../server.js'

describe('updownWindowMinutes', () => {
  it('reads the length of an Up/Down window from its question', () => {
    expect(updownWindowMinutes('Bitcoin Up or Down - December 5, 1:50PM-1:55PM ET')).toBe(5)
    expect(updownWindowMinutes('Bitcoin Up or Down - December 5, 1:45PM-2:00PM ET')).toBe(15)
    expect(updownWindowMinutes('Bitcoin Up or Down - December 5, 1:00PM-2:00PM ET')).toBe(60)
    expect(updownWindowMinutes('Ethereum Up or Down - December 5, 11:45AM-12:00PM ET')).toBe(15)
  })
  it('returns null when the question has no time range', () => {
    expect(updownWindowMinutes('Will it rain tomorrow?')).toBeNull()
  })
})
