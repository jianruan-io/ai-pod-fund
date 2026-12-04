import type { ErrorCode } from './types.js'

export class ToolError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ToolError'
  }
}
