import { defineConfig } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const bind = '127.0.0.1:18931'
const baseURL = 'http://' + bind
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: 'cargo run --quiet --locked',
    cwd: '../backend',
    env: {
      FLOWCORE_ADMIN_USER: 'owner',
      FLOWCORE_ADMIN_PASS: 'flowcore-tests-only',
      FLOWCORE_BIND: bind,
      FLOWCORE_DATA_DIR: 'target/e2e-' + randomUUID(),
    },
    url: baseURL + '/api/health',
    timeout: 180_000,
    reuseExistingServer: false,
  },
})
