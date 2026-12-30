import { defineConfig } from '@playwright/test';

// BROWSER_CHANNEL=chrome uses an installed Chrome instead of Playwright's own Chromium.
const channel = process.env.BROWSER_CHANNEL;

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  // On its own Playwright would use a single worker on GitHub's Macs.
  workers: process.env.CI ? 2 : undefined,
  // GitHub's machines freeze for seconds at times. A test that needs its second try is listed as flaky.
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', ...(channel ? { channel } : {}) } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
