import { randomInt } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// A fresh random PIN for the throwaway e2e database, shared with the server via the
// environment (worker processes inherit it, so they see the same value).
process.env.E2E_PIN ??= String(randomInt(10_000_000, 99_999_999));
const port = Number(process.env.E2E_PORT ?? 3002);

export default defineConfig({
  testDir: 'e2e',
  // The tests share one server and database; run them one at a time.
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // These pages show real bank data: keep failure screenshots (gitignored) but no traces/videos.
    screenshot: 'only-on-failure',
    trace: 'off',
    video: 'off',
    ...devices['Pixel 7'],
  },
  webServer: {
    command: 'node scripts/e2e/start.mjs',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    // The first sync backfills up to two years from Akahu.
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
