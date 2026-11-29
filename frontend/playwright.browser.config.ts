import { defineConfig, devices } from '@playwright/test'

const remote = process.env.CHARTLY_BROWSER_E2E_URL
const baseURL = remote ?? 'http://127.0.0.1:5199'
process.env.CHARTLY_BROWSER_E2E_URL = baseURL

export default defineConfig({
  testDir: './e2e',
  testMatch: 'browser-runtime.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: { baseURL, ...devices['Desktop Chrome'], screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: remote ? undefined : {
    command: 'node scripts/serve-browser-build.mjs', url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
})
