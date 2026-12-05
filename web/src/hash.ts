import type { Sha256 } from '../../src/core/chain.js'

/** sha256 in the browser, as lowercase hex. Matches the server's Node implementation. */
export const sha256Web: Sha256 = async (text) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
