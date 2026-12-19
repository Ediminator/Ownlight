import fs from 'node:fs';
import path from 'node:path';
import { test as setup, expect } from '@playwright/test';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';
import { isVisibleWithin } from '../helpers/e2e-visibility';

const OWNER_AUTH_FILE = '.auth/owner.json';
const VALID_SETUP_TOKEN =
  process.env.SETUP_TOKEN ?? 'c4d7e8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9';

setup('authenticate studio owner and persist storageState', async ({ page }) => {
  fs.mkdirSync(path.dirname(OWNER_AUTH_FILE), { recursive: true });

  const setupResponse = await page.goto('/en/setup');
  const setupForm = page.locator('[data-testid="setup-form"]');

  if (setupResponse?.ok() && (await isVisibleWithin(setupForm, 2000))) {
    await page.fill('[data-testid="setup-token-input"]', VALID_SETUP_TOKEN);
    await page.fill('[data-testid="name-input"]', 'Studio Owner');
    await page.fill('[data-testid="email-input"]', E2E_OWNER_EMAIL);
    await page.fill('[data-testid="password-input"]', E2E_OWNER_PASSWORD);
    await page.click('[data-testid="setup-submit-btn"]');
  } else {
    await page.goto('/en/sign-in');
    await page.fill('[data-testid="email-input"]', E2E_OWNER_EMAIL);
    await page.fill('[data-testid="password-input"]', E2E_OWNER_PASSWORD);
    await page.click('[data-testid="signin-submit-btn"]');
  }

  await expect(page).not.toHaveURL(/\/(?:setup|sign-in)(?:$|[/?])/);
  await expect(page.locator('h1')).toBeVisible();

  await page.context().storageState({ path: OWNER_AUTH_FILE });
});
