import { test, expect } from '@playwright/test';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from '../helpers/e2e-global-setup';

test.describe('TASK-0008 AC-8: Mandatory MFA Enforcement E2E', () => {
  test('AC-8: Forced MFA enrolment intercepts navigation from protected routes and allows postponement', async ({
    page,
  }) => {
    test.setTimeout(60000);

    // 1. Sign in with pre-seeded owner credentials (mfa_required=true, expired postponement, zero MFA factors)
    await page.goto('/en/sign-in');
    await page.fill('[data-testid="email-input"]', E2E_OWNER_EMAIL);
    await page.fill('[data-testid="password-input"]', E2E_OWNER_PASSWORD);
    await page.click('[data-testid="signin-submit-btn"]');

    // 2. Assert sign-in automatically forces redirect to security settings with mfa_enforced=1
    await expect(page).toHaveURL(/\/settings\/security\?mfa_enforced=1/);

    // 3. Attempt to navigate directly to a protected app route (/en/settings) before enrolling MFA
    await page.goto('/en/settings');

    // Assert automatic interception/redirection back to /settings/security?mfa_enforced=1
    await expect(page).toHaveURL(/\/settings\/security\?mfa_enforced=1/);

    // 4. Verify alert banner is rendered with role="alert"
    const alert = page.locator('[data-testid="mfa-enforcement-alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert).toContainText(
      /Multi-factor authentication is required|Mehrstufige Authentifizierung ist erforderlich/i,
    );

    // 5. Verify postponement button is rendered and functional
    const postponeBtn = page.locator('[data-testid="postpone-mfa-btn"]');
    await expect(postponeBtn).toBeVisible();
    await postponeBtn.click();

    // Verify postponement success notice appears
    const successAlert = page.locator('[data-testid="security-success-alert"]');
    await expect(successAlert).toBeVisible();

    // 6. Verify owner can now navigate to protected app route (/en/settings) without being intercepted
    await page.goto('/en/settings');
    await expect(page).toHaveURL(/\/en\/settings$/);
    await page.waitForLoadState('networkidle');
  });
});
