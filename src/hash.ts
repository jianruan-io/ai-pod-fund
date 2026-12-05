import { createHash } from 'node:crypto'
import type { Sha256 } from './core/chain.js'

export const sha256Node: Sha256 = async (text) => createHash('sha256').update(text).digest('hex')
