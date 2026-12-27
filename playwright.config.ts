import { defineConfig } from '@playwright/test';

const executablePath =
  process.env.CHROME_PATH ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/*.spec.ts', '**/*.browser.test.ts'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  use: {
    headless: true,
    launchOptions: process.env.CI ? {} : { executablePath }
  },
  projects: [
    {
      name: 'desktop-1280',
      use: { viewport: { width: 1280, height: 800 } }
    },
    {
      name: 'mobile-320',
      use: { viewport: { width: 320, height: 640 } }
    }
  ]
});
