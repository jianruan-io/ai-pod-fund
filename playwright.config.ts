import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  testMatch: 'proof.spec.ts',
  outputDir: 'e2e/proof/recordings',
  timeout: 90000,
  workers: 1,
  use: { video: 'on', screenshot: 'on', viewport: { width: 1280, height: 900 } },
})
