import { defineConfig, devices } from '@playwright/test';

const ci = !!process.env.CI;
// At home the Chrome you already have is used. On GitHub also Safari's engine, for iPhones.
const browser = ci ? {} : { channel: process.env.BROWSER_CHANNEL ?? 'chrome' };
const phone = { ...devices['Pixel 7'], viewport: { width: 375, height: 740 } };

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/build.ts',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : 4,
  timeout: 30_000,
  expect: { timeout: 5000 },
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure', locale: 'en-GB', timezoneId: 'Europe/Berlin' },
  projects: [
    { name: 'phone', use: { ...phone, ...browser } },
    { name: 'tablet', use: { ...devices['Desktop Chrome'], viewport: { width: 820, height: 1180 }, hasTouch: true, ...browser } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, ...browser } },
    ...(ci ? [{ name: 'iphone', use: { ...devices['iPhone 14'] } }] : []),
  ],
});
