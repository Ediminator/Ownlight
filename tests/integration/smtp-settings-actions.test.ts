import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Transporter, SendMailOptions } from 'nodemailer';
import { eq } from 'drizzle-orm';

vi.mock('server-only', () => ({}));

let mockSessionToken: string | undefined;
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        mockSessionToken && name === 'ownlight_session' ? { value: mockSessionToken } : undefined,
      set: () => undefined,
      delete: () => undefined,
    }),
  headers: () => Promise.resolve(new Headers()),
}));

import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { smtpSettings } from '@/server/db/schema/smtp-settings';
import { auditEvents } from '@/server/db/schema/audit';
import { createSession } from '@/server/auth/session';
import { VaultConfigurationError, VaultDecryptionError } from '@/server/crypto/vault';
import { getMailTransporter, resetMailTransporter, setTestTransporter } from '@/server/auth/email';
import {
  resolveSmtpConfig,
  upsertSmtpSettings,
  getSmtpSettingsSummary,
} from '@/server/email/smtp-config';
import {
  getSmtpSettingsAction,
  saveSmtpSettingsAction,
  clearSmtpSettingsAction,
  sendTestEmailAction,
} from '@/server/email/smtp-actions';
import { resetEnvCache } from '@/env';

describe('TASK-0096 Integration: SMTP Settings Vault, Actions, Rate Limit, Audit & Privacy Docs', () => {
  const VALID_KEY_HEX = '4f8c9b2d1e0a3f5c7b9a1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a';
  const originalEnv = { ...process.env };

  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerId: string;
  let ownerSessionToken: string;

  const capturedMails: SendMailOptions[] = [];
  let mockTransporter: Transporter;

  beforeAll(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
  });

  beforeEach(async () => {
    resetEnvCache();
    setTestTransporter(null);
    resetMailTransporter();
    capturedMails.length = 0;

    Reflect.set(process.env, 'NODE_ENV', 'test');
    process.env.USE_PGLITE = 'true';
    process.env.ENCRYPTION_KEY = VALID_KEY_HEX;
    process.env.SMTP_HOST = 'fallback-smtp.example.org';
    process.env.SMTP_PORT = '2525';
    process.env.SMTP_FROM = 'fallback@example.org';
    process.env.SMTP_SECURE = 'true';
    delete process.env.SMTP_ALLOW_PRIVATE_HOSTS;

    mockTransporter = {
      sendMail: (opts: SendMailOptions) => {
        capturedMails.push(opts);
        return Promise.resolve({ messageId: 'test-msg-1' });
      },
    } as unknown as Transporter;

    ownerId = '01912345-6789-7abc-8def-012345678901';
    await dbClient.insert(user).values({
      id: ownerId,
      name: 'Studio Owner',
      email: 'owner@example.com',
      emailVerified: true,
      role: 'owner',
    });

    const createdSession = await createSession(ownerId, dbClient);
    ownerSessionToken = createdSession.token;

    mockSessionToken = ownerSessionToken;
  });

  afterEach(async () => {
    mockSessionToken = undefined;
    setTestTransporter(null);
    resetMailTransporter();
    process.env = { ...originalEnv };
    resetEnvCache();
    await testDb.reset();
  });

  afterAll(async () => {
    await testDb.destroy();
  });

  it('AC-1: resolves DB SMTP config when enabled, caches by fingerprint, rebuilds on reset, and falls back to env.SMTP_* when absent or disabled', async () => {
    // 1. Absent -> env fallback honoring SMTP_SECURE=true
    const envFallback = await resolveSmtpConfig(dbClient);
    expect(envFallback.source).toBe('env');
    expect(envFallback.host).toBe('fallback-smtp.example.org');
    expect(envFallback.port).toBe(2525);
    expect(envFallback.securityMode).toBe('tls');

    // 2. Save disabled config -> still falls back to env
    await saveSmtpSettingsAction(
      {
        isEnabled: false,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'studio-user',
        password: 'super-secret-smtp-password',
        fromName: 'Studio Lumos',
        fromEmail: 'studio@example.com',
        replyToEmail: 'reply@example.com',
      },
      {
        client: dbClient,
        lookup: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      },
    );

    const disabledFallback = await resolveSmtpConfig(dbClient);
    expect(disabledFallback.source).toBe('env');

    // 3. Enable DB config -> resolveSmtpConfig & getMailTransporter use DB config + decrypted password
    await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'studio-user',
        fromName: 'Studio Lumos',
        fromEmail: 'studio@example.com',
        replyToEmail: 'reply@example.com',
      },
      {
        client: dbClient,
        lookup: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      },
    );

    const dbResolved = await resolveSmtpConfig(dbClient);
    expect(dbResolved.source).toBe('db');
    expect(dbResolved.host).toBe('smtp.example.com');
    expect(dbResolved.port).toBe(587);
    expect(dbResolved.pass).toBe('super-secret-smtp-password');

    const t1 = await getMailTransporter({ dbClient });
    const t2 = await getMailTransporter({ dbClient });
    expect(t1).toBe(t2);

    resetMailTransporter();
    const t3 = await getMailTransporter({ dbClient });
    expect(t3).not.toBe(t1);

    // 4. Clear DB config -> falls back cleanly to env
    const clearRes = await clearSmtpSettingsAction({ client: dbClient });
    expect(clearRes.success).toBe(true);
    const afterClear = await resolveSmtpConfig(dbClient);
    expect(afterClear.source).toBe('env');
  });

  it('AC-2: fails closed with VaultConfigurationError when ENCRYPTION_KEY is missing, stores v1 ciphertext, masks password in summaries, and preserves password on partial update', async () => {
    delete process.env.ENCRYPTION_KEY;

    // Even with USE_PGLITE=true and AUTH_SECRET set, missing ENCRYPTION_KEY must fail closed
    process.env.AUTH_SECRET = VALID_KEY_HEX;
    await expect(
      upsertSmtpSettings(
        {
          isEnabled: true,
          host: 'smtp.example.com',
          port: 587,
          securityMode: 'starttls',
          username: 'studio-user',
          password: 'plaintext-password-never-stored',
          fromEmail: 'studio@example.com',
        },
        ownerId,
        dbClient,
        { resolveDns: false },
      ),
    ).rejects.toThrow(VaultConfigurationError);

    const actionErr = await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'studio-user',
        password: 'plaintext-password-never-stored',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    expect(actionErr.success).toBe(false);
    if (!actionErr.success) {
      expect(actionErr.code).toBe('VAULT_ERROR');
    }

    const rowsAfterFail = await dbClient.select().from(smtpSettings);
    expect(rowsAfterFail).toHaveLength(0);

    // Restore ENCRYPTION_KEY and save
    process.env.ENCRYPTION_KEY = VALID_KEY_HEX;
    const saved = await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'studio-user',
        password: 'my-real-smtp-password',
        fromName: 'Studio Lumos',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    expect(saved.success).toBe(true);
    if (saved.success) {
      expect(saved.data.hasPassword).toBe(true);
      expect(JSON.stringify(saved.data)).not.toContain('my-real-smtp-password');
      expect(JSON.stringify(saved.data)).not.toContain('v1:');
    }

    const [rawRow] = await dbClient.select().from(smtpSettings);
    expect(rawRow?.passwordEncrypted).toMatch(/^v1:/);
    expect(rawRow?.passwordEncrypted).not.toContain('my-real-smtp-password');

    // Summary hides password_encrypted
    const summary = await getSmtpSettingsSummary(dbClient);
    expect(summary.hasPassword).toBe(true);
    expect('passwordEncrypted' in summary).toBe(false);

    // Partial update omitting password preserves existing ciphertext
    await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp2.example.com',
        port: 465,
        securityMode: 'tls',
        username: 'studio-user',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    const resolved = await resolveSmtpConfig(dbClient);
    expect(resolved.host).toBe('smtp2.example.com');
    expect(resolved.pass).toBe('my-real-smtp-password');

    // Missing ENCRYPTION_KEY on decrypt fails closed
    delete process.env.ENCRYPTION_KEY;
    await expect(resolveSmtpConfig(dbClient)).rejects.toThrow(VaultConfigurationError);

    // Tampered ciphertext fails closed with VaultDecryptionError
    process.env.ENCRYPTION_KEY = VALID_KEY_HEX;
    await dbClient
      .update(smtpSettings)
      .set({ passwordEncrypted: 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA:AAAA' });
    await expect(resolveSmtpConfig(dbClient)).rejects.toThrow(VaultDecryptionError);
  });

  it('AC-5: sendTestEmailAction sends tracking-free test mail, persists status, audits without PII/secrets, and enforces 5/15m rate limit', async () => {
    await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'studio-user',
        password: 'smtp-secret-value',
        fromName: 'Studio Lumos',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );

    for (let i = 1; i <= 5; i++) {
      const res = await sendTestEmailAction(
        { recipientEmail: 'verify@example.org', locale: 'en' },
        { client: dbClient, transporter: mockTransporter, resolveDns: false },
      );
      expect(res.success).toBe(true);
    }

    expect(capturedMails).toHaveLength(5);
    expect(capturedMails[0]?.headers).toMatchObject({
      'Auto-Submitted': 'auto-generated',
      'X-Auto-Response-Suppress': 'All',
    });
    expect(typeof capturedMails[0]?.text).toBe('string');
    expect(capturedMails[0]?.text).not.toContain('<img');

    const [row] = await dbClient.select().from(smtpSettings);
    expect(row?.lastTestedAt).toBeInstanceOf(Date);
    expect(row?.lastTestStatus).toBe('success');
    expect(row?.lastTestError).toBeNull();

    const audits = await dbClient
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'smtp_settings.tested'));
    expect(audits).toHaveLength(5);
    const serializedAudit = JSON.stringify(audits[0]?.metadata);
    expect(serializedAudit).not.toContain('verify@example.org');
    expect(serializedAudit).not.toContain('smtp-secret-value');
    expect(serializedAudit).not.toContain('studio-user');

    // 6th call within 15 minutes fails with RATE_LIMITED
    const rateLimited = await sendTestEmailAction(
      { recipientEmail: 'verify@example.org', locale: 'en' },
      { client: dbClient, transporter: mockTransporter, resolveDns: false },
    );
    expect(rateLimited.success).toBe(false);
    if (!rateLimited.success) {
      expect(rateLimited.code).toBe('RATE_LIMITED');
    }
    expect(capturedMails).toHaveLength(5);
  });

  it('AC-6: unauthenticated and non-owner callers fail closed across all SMTP server actions', async () => {
    // Unauthenticated
    mockSessionToken = undefined;
    const unauthResults = await Promise.all([
      getSmtpSettingsAction({ client: dbClient }),
      saveSmtpSettingsAction(
        {
          isEnabled: true,
          host: 'smtp.example.com',
          port: 587,
          securityMode: 'starttls',
          fromEmail: 'studio@example.com',
        },
        { client: dbClient },
      ),
      clearSmtpSettingsAction({ client: dbClient }),
      sendTestEmailAction({ recipientEmail: 'test@example.com' }, { client: dbClient }),
    ]);

    for (const res of unauthResults) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('UNAUTHENTICATED');
      }
    }

    // Non-owner session
    const clientUserId = '01912345-6789-7abc-8def-012345678999';
    await dbClient.insert(user).values({
      id: clientUserId,
      name: 'Client User',
      email: 'client@example.com',
      emailVerified: true,
      role: 'client',
    });
    const clientSession = await createSession(clientUserId, dbClient);
    mockSessionToken = clientSession.token;

    const forbiddenRes = await getSmtpSettingsAction({ client: dbClient });
    expect(forbiddenRes.success).toBe(false);
    if (!forbiddenRes.success) {
      expect(forbiddenRes.code).toBe('FORBIDDEN');
    }

    const forbiddenWriteResults = await Promise.all([
      saveSmtpSettingsAction(
        {
          isEnabled: true,
          host: 'smtp.example.com',
          port: 587,
          securityMode: 'starttls',
          fromEmail: 'studio@example.com',
        },
        dbClient,
      ),
      clearSmtpSettingsAction(dbClient),
      sendTestEmailAction({ recipientEmail: 'test@example.com' }, dbClient),
    ]);
    for (const res of forbiddenWriteResults) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('FORBIDDEN');
      }
    }
  });

  it('AC-2, AC-3, AC-5: handles SSRF/validation errors, clearPassword, candidate test sends, failure sanitization, and unconfigured summary', async () => {
    // 1. Unconfigured summary
    const emptySummary = await getSmtpSettingsAction(dbClient);
    expect(emptySummary.success).toBe(true);
    if (emptySummary.success) {
      expect(emptySummary.data.isConfigured).toBe(false);
      expect(emptySummary.data.hasPassword).toBe(false);
    }

    // 2. Validation failure on malformed input
    const invalidInput = await saveSmtpSettingsAction(
      { isEnabled: true, host: '', port: 99999, securityMode: 'starttls', fromEmail: 'bad' },
      dbClient,
    );
    expect(invalidInput.success).toBe(false);
    if (!invalidInput.success) {
      expect(invalidInput.code).toBe('VALIDATION_FAILED');
    }

    // 3. SSRF block via action (metadata IP + disallowed port + securityMode='none' in prod)
    const ssrfRes = await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: '169.254.169.254',
        port: 587,
        securityMode: 'starttls',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    expect(ssrfRes.success).toBe(false);
    if (!ssrfRes.success) {
      expect(ssrfRes.code).toBe('SSRF_BLOCKED');
    }

    const prodNoneRes = await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'none',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, isProduction: true, allowPrivateHosts: false, resolveDns: false },
    );
    expect(prodNoneRes.success).toBe(false);
    if (!prodNoneRes.success) {
      expect(prodNoneRes.code).toBe('SSRF_BLOCKED');
    }

    // 4. Save with password, then clearPassword=true
    await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'owner',
        password: 'temp-password',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    const clearedPw = await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'owner',
        clearPassword: true,
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    expect(clearedPw.success).toBe(true);
    if (clearedPw.success) {
      expect(clearedPw.data.hasPassword).toBe(false);
    }

    // 5. Candidate config test send in German locale (defaults recipientEmail to owner@example.com)
    const candidateRes = await sendTestEmailAction(
      {
        locale: 'de',
        candidate: {
          host: 'smtp.example.com',
          port: 465,
          securityMode: 'tls',
          username: 'candidate-user',
          password: 'candidate-password',
          fromName: 'Lumos Studio',
          fromEmail: 'studio@example.com',
          replyToEmail: 'reply@example.com',
        },
      },
      { client: dbClient, transporter: mockTransporter, resolveDns: false },
    );
    expect(candidateRes.success).toBe(true);
    expect(capturedMails).toHaveLength(1);
    expect(capturedMails[0]?.subject).toContain('SMTP-Testnachricht');
    expect(capturedMails[0]?.to).toBe('owner@example.com');

    // 6. Test failure path sanitizes error string (strips email, URL, and password) and audits failure
    const failingTransporter = {
      sendMail: () =>
        Promise.reject(
          new Error(
            'Auth failed for owner@example.com at https://secret.example.com password=my_leaked_secret',
          ),
        ),
    } as unknown as Transporter;

    const failedTest = await sendTestEmailAction(
      { recipientEmail: 'verify@example.org', locale: 'en' },
      { client: dbClient, transporter: failingTransporter, resolveDns: false },
    );
    expect(failedTest.success).toBe(true);
    if (failedTest.success) {
      expect(failedTest.data.sent).toBe(false);
      expect(failedTest.data.status).toBe('failure');
      expect(failedTest.data.errorSummary).not.toContain('owner@example.com');
      expect(failedTest.data.errorSummary).not.toContain('https://secret.example.com');
      expect(failedTest.data.errorSummary).not.toContain('my_leaked_secret');
      expect(failedTest.data.errorSummary).toContain('[REDACTED_EMAIL]');
      expect(failedTest.data.errorSummary).toContain('[REDACTED_URL]');
    }

    const [rowAfterFail] = await dbClient.select().from(smtpSettings);
    expect(rowAfterFail?.lastTestStatus).toBe('failure');
    expect(rowAfterFail?.lastTestError).toContain('[REDACTED_EMAIL]');

    // 7. Invalid test email input -> VALIDATION_FAILED
    const invalidTestInput = await sendTestEmailAction(
      { recipientEmail: 'not-an-email' },
      { client: dbClient },
    );
    expect(invalidTestInput.success).toBe(false);
    if (!invalidTestInput.success) {
      expect(invalidTestInput.code).toBe('VALIDATION_FAILED');
    }

    // 8. Candidate with securityMode='none' in production -> SSRF_BLOCKED
    const candidateNoneProd = await sendTestEmailAction(
      {
        recipientEmail: 'verify@example.org',
        candidate: {
          host: 'smtp.example.com',
          port: 587,
          securityMode: 'none',
          fromEmail: 'studio@example.com',
        },
      },
      { client: dbClient, isProduction: true, allowPrivateHosts: false, resolveDns: false },
    );
    expect(candidateNoneProd.success).toBe(false);
    if (!candidateNoneProd.success) {
      expect(candidateNoneProd.code).toBe('SSRF_BLOCKED');
    }

    // 9. Candidate omitting password reuses saved passwordEncrypted from DB
    await saveSmtpSettingsAction(
      {
        isEnabled: true,
        host: 'smtp.example.com',
        port: 587,
        securityMode: 'starttls',
        username: 'owner',
        password: 'saved-secret-password',
        fromEmail: 'studio@example.com',
      },
      { client: dbClient, resolveDns: false },
    );
    const candidateReusePw = await sendTestEmailAction(
      {
        recipientEmail: 'verify@example.org',
        candidate: {
          host: 'smtp.example.com',
          port: 587,
          securityMode: 'starttls',
          username: 'owner',
          fromEmail: 'studio@example.com',
        },
      },
      { client: dbClient, transporter: mockTransporter, resolveDns: false },
    );
    expect(candidateReusePw.success).toBe(true);

    // 10. resolveSmtpConfig with masterKeyOverride and securityMode='none' production guard
    delete process.env.ENCRYPTION_KEY;
    const withOverride = await resolveSmtpConfig(dbClient, {
      masterKeyOverride: VALID_KEY_HEX,
      resolveDns: false,
    });
    expect(withOverride.pass).toBe('saved-secret-password');

    process.env.ENCRYPTION_KEY = VALID_KEY_HEX;
    await dbClient.update(smtpSettings).set({ securityMode: 'none' });
    await expect(
      resolveSmtpConfig(dbClient, {
        isProduction: true,
        allowPrivateHosts: false,
        resolveDns: false,
      }),
    ).rejects.toThrow(/not permitted in production/i);

    // 11. Pure unit-test DB-skip path in resolveSmtpConfig() when no dbClient is passed
    delete process.env.USE_PGLITE;
    delete process.env.DATABASE_URL;
    const envOnly = await resolveSmtpConfig();
    expect(envOnly.source).toBe('env');

    // 12. Action called with zero arguments when unauthenticated
    mockSessionToken = undefined;
    const noArgsAction = await getSmtpSettingsAction();
    expect(noArgsAction.success).toBe(false);
    if (!noArgsAction.success) {
      expect(noArgsAction.code).toBe('UNAUTHENTICATED');
    }
  });

  it('AC-7: ADR-0021 is Accepted and privacy docs document smtp_settings (§12) and External SMTP Relay', () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const adrContent = fs.readFileSync(
      path.join(rootDir, 'docs/architecture/adr/0021-email-templates-and-workflow-automations.md'),
      'utf8',
    );
    expect(adrContent).toMatch(/-\s*Status:\s*Accepted/i);

    const inventoryContent = fs.readFileSync(
      path.join(rootDir, 'docs/privacy/data-inventory.md'),
      'utf8',
    );
    expect(inventoryContent).toContain('## 12.');
    expect(inventoryContent).toContain('smtp_settings.password_encrypted');
    expect(inventoryContent).toContain('smtp_settings.from_email');

    const subProcessorsContent = fs.readFileSync(
      path.join(rootDir, 'docs/privacy/sub-processors.md'),
      'utf8',
    );
    expect(subProcessorsContent).toContain('External SMTP Relay');
  });
});
