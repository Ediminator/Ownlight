import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.PORT ?? '3000';
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e-mfa',
  globalSetup: './tests/helpers/e2e-mfa-global-setup.ts',
  timeout: 30 * 1000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-mfa' }]],
  use: {
    baseURL: BASE_URL,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'mfa-enforcement',
      use: {
        ...devices['Desktop Chrome'],
        storageState: { cookies: [], origins: [] },
      },
    },
  ],
  webServer: {
    command: 'pnpm run start',
    url: `${BASE_URL}/en`,
    reuseExistingServer: false,
    timeout: 60 * 1000,
    env: {
      USE_PGLITE: 'true',
      PGLITE_DATA_DIR: './.pglite-e2e-mfa',
      PGLITE_SKIP_INIT_MIGRATIONS: 'true',
      AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
      SETUP_TOKEN: 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9',
      PUBLIC_FORMS_EMBED_ORIGINS:
        'http://localhost:3000,https://photographer.example,https://studio.example',
    },
  },
});
