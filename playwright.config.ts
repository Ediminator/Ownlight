import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.PORT ?? '3000';
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/helpers/e2e-global-setup.ts',
  timeout: 30 * 1000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'first-run',
      testMatch: /auth\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: { cookies: [], origins: [] },
      },
    },
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      dependencies: ['first-run'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Transitional project until TASK-0091–TASK-0093 migrate Waves 1–3 into `authenticated` and remove this project.
    {
      name: 'authenticated-legacy',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        storageState: { cookies: [], origins: [] },
      },
      testIgnore: [
        /auth\.spec\.ts/,
        /auth\.setup\.ts/,
        /clients\.upsert\.spec\.ts/,
        /mfa\.spec\.ts/,
        /clients\.spec\.ts/,
        /consent\.spec\.ts/,
        /dsar-export\.spec\.ts/,
        /erasure\.spec\.ts/,
        /legal-hold\.spec\.ts/,
        /timeline\.spec\.ts/,
        /google-calendar-settings\.spec\.ts/,
        /google-contacts-sync-toggle\.spec\.ts/,
        /google-integration\.spec\.ts/,
        /inquiry-forms\.spec\.ts/,
        /inquiry-embed-and-share\.spec\.ts/,
        /leads\.spec\.ts/,
        /lead-conversion\.spec\.ts/,
        /epic-e2-smoke\.spec\.ts/,
        /app-shell\.spec\.ts/,
        /health-and-home\.spec\.ts/,
        /hosted-inquiry-form\.spec\.ts/,
        /public-booking\.spec\.ts/,
      ],
    },
    {
      name: 'authenticated',
      dependencies: ['setup'],
      testMatch: [
        /clients\.upsert\.spec\.ts/,
        /mfa\.spec\.ts/,
        /clients\.spec\.ts/,
        /consent\.spec\.ts/,
        /dsar-export\.spec\.ts/,
        /erasure\.spec\.ts/,
        /legal-hold\.spec\.ts/,
        /timeline\.spec\.ts/,
        /google-calendar-settings\.spec\.ts/,
        /google-contacts-sync-toggle\.spec\.ts/,
        /google-integration\.spec\.ts/,
        /inquiry-forms\.spec\.ts/,
        /inquiry-embed-and-share\.spec\.ts/,
        /leads\.spec\.ts/,
        /lead-conversion\.spec\.ts/,
        /epic-e2-smoke\.spec\.ts/,
      ],
      use: {
        ...devices['Desktop Chrome'],
        storageState: '.auth/owner.json',
      },
    },
    {
      name: 'public',
      dependencies: ['setup'],
      testMatch: [
        /app-shell\.spec\.ts/,
        /health-and-home\.spec\.ts/,
        /hosted-inquiry-form\.spec\.ts/,
        /public-booking\.spec\.ts/,
      ],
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
      PGLITE_DATA_DIR: './.pglite-e2e',
      PGLITE_SKIP_INIT_MIGRATIONS: 'true',
      AUTH_SECRET: '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a',
      SETUP_TOKEN: 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9',
      PUBLIC_FORMS_EMBED_ORIGINS:
        'http://localhost:3000,https://photographer.example,https://studio.example',
    },
  },
});
