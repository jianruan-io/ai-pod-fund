import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/__tests__/**/*.test.ts', 'e2e/**/*.e2e.test.ts'],
    testTimeout: 30000,
    clearMocks: true,
  },
})
