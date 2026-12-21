import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mockCookiesStore = new Map<string, string>();
const mockHeadersStore = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const val = mockCookiesStore.get(name);
        return val ? { name, value: val } : undefined;
      },
      set: (name: string, value: string) => {
        mockCookiesStore.set(name, value);
      },
      delete: (name: string) => {
        mockCookiesStore.delete(name);
      },
    }),
  headers: () =>
    Promise.resolve({
      get: (name: string) => mockHeadersStore.get(name.toLowerCase()) ?? null,
    }),
}));

import { eq, desc } from 'drizzle-orm';
import { createIsolatedTestDatabase, type TestDatabaseInstance } from '../helpers/db-test-helper';
import type { DbClient } from '@/server/db/client';
import { user } from '@/server/db/schema/auth';
import { emailTemplates } from '@/server/db/schema/automations';
import { auditEvents } from '@/server/db/schema/audit';
import { createSession, SESSION_COOKIE_NAME } from '@/server/auth/session';
import { seedEmailTemplates, STARTER_EMAIL_TEMPLATES } from '@/server/db/seeds';
import { seedAll } from '@/server/db/seed';
import {
  getEmailTemplateById,
  getEmailTemplateBySlug,
  EmailTemplateNotFoundError,
} from '@/server/email/templates-repo';
import { getEmailTemplateByIdService } from '@/server/email/templates-service';
import {
  listEmailTemplatesAction,
  createEmailTemplateAction,
  updateEmailTemplateAction,
  duplicateEmailTemplateAction,
  archiveEmailTemplateAction,
  previewEmailTemplateAction,
} from '@/server/email/templates-actions';

describe('TASK-0097: Email Templates Actions & Seeds Integration Tests (AC-3, AC-4, AC-5, AC-6)', () => {
  let testDb: TestDatabaseInstance;
  let dbClient: DbClient;
  let ownerUser: { id: string; name: string; email: string; role: string };
  let sessionToken: string;

  beforeEach(async () => {
    testDb = await createIsolatedTestDatabase();
    dbClient = testDb.db as unknown as DbClient;
    mockCookiesStore.clear();
    mockHeadersStore.clear();

    const [createdOwner] = await dbClient
      .insert(user)
      .values({
        name: 'Elena Rostova',
        email: 'elena@example.org',
        emailVerified: true,
        role: 'owner',
      })
      .returning();

    if (!createdOwner) {
      throw new Error('Failed to create owner user');
    }
    ownerUser = createdOwner;

    const sessionResult = await createSession(ownerUser.id, dbClient);
    sessionToken = sessionResult.token;
    mockCookiesStore.set(SESSION_COOKIE_NAME, sessionToken);
  });

  afterEach(async () => {
    await testDb.destroy();
  });

  it('AC-3: authenticated owner can create, edit (incrementing version on content/category/html changes), duplicate, archive, and record audit events', async () => {
    // 1. Create
    const createRes = await createEmailTemplateAction(
      {
        slug: 'vip-booking-welcome',
        name: 'VIP Booking Welcome',
        category: 'transactional',
        description: 'Sent to VIP wedding clients',
        subjectEn: 'Welcome {{client.name}} — {{project.title}}',
        subjectDe: 'Willkommen {{client.name}} — {{project.title}}',
        bodyEn: '**Hello {{client.name}}**\n\n- Bring your timeline',
        bodyDe: '**Hallo {{client.name}}**\n\n- Bitte Zeitplan mitbringen',
        includeHtmlPart: true,
      },
      dbClient,
    );

    expect(createRes.success).toBe(true);
    if (!createRes.success) throw new Error('Expected create success');
    expect(createRes.data.version).toBe(1);
    expect(createRes.data.isSystem).toBe(false);
    expect(createRes.data.isActive).toBe(true);
    const createdId = createRes.data.id;

    // Duplicate slug on create -> SLUG_TAKEN
    const dupSlugCreate = await createEmailTemplateAction(
      {
        slug: 'vip-booking-welcome',
        name: 'Duplicate Slug',
        category: 'transactional',
        subjectEn: 'Sub',
        subjectDe: 'Sub',
        bodyEn: 'Body',
        bodyDe: 'Body',
      },
      dbClient,
    );
    expect(dupSlugCreate.success).toBe(false);
    if (!dupSlugCreate.success) {
      expect(dupSlugCreate.code).toBe('SLUG_TAKEN');
    }

    // Read by ID and Slug
    const fetchedById = await getEmailTemplateByIdService(createdId, dbClient, dbClient);
    expect(fetchedById.slug).toBe('vip-booking-welcome');
    const fetchedBySlug = await getEmailTemplateBySlug('vip-booking-welcome', dbClient, dbClient);
    expect(fetchedBySlug.id).toBe(createdId);

    // Non-existent lookup throws EmailTemplateNotFoundError
    await expect(
      getEmailTemplateById('01920000-0000-7000-8000-999999999999', dbClient, dbClient),
    ).rejects.toThrow(EmailTemplateNotFoundError);
    await expect(getEmailTemplateBySlug('missing-slug-999', dbClient, dbClient)).rejects.toThrow(
      EmailTemplateNotFoundError,
    );

    // 2. Edit non-content fields (name, description, isActive) -> version stays 1
    const renameRes = await updateEmailTemplateAction(
      {
        id: createdId,
        name: 'VIP Wedding Welcome',
        description: 'Updated description',
        isActive: true,
      },
      dbClient,
    );
    expect(renameRes.success).toBe(true);
    if (!renameRes.success) throw new Error('Expected rename success');
    expect(renameRes.data.version).toBe(1);
    expect(renameRes.data.name).toBe('VIP Wedding Welcome');

    // 3. Edit content fields & category & includeHtmlPart -> version increments atomically
    const updateBodyEn = await updateEmailTemplateAction(
      {
        id: createdId,
        bodyEn: '**Hello {{client.name}}**\n\n- Bring rings and timeline',
      },
      dbClient,
    );
    expect(updateBodyEn.success).toBe(true);
    if (!updateBodyEn.success) throw new Error('Expected update success');
    expect(updateBodyEn.data.version).toBe(2);

    const updateAllContentFields = await updateEmailTemplateAction(
      {
        id: createdId,
        category: 'marketing',
        subjectEn: 'Updated Subject EN',
        subjectDe: 'Updated Subject DE',
        bodyDe: 'Aktualisierter Text',
        includeHtmlPart: false,
      },
      dbClient,
    );
    expect(updateAllContentFields.success).toBe(true);
    if (!updateAllContentFields.success) throw new Error('Expected update success');
    expect(updateAllContentFields.data.version).toBe(3);

    // 4. Duplicate twice -> -copy and -copy-2
    const dupRes = await duplicateEmailTemplateAction({ id: createdId }, dbClient);
    expect(dupRes.success).toBe(true);
    if (!dupRes.success) throw new Error('Expected duplicate success');
    expect(dupRes.data.id).not.toBe(createdId);
    expect(dupRes.data.slug).toBe('vip-booking-welcome-copy');
    expect(dupRes.data.isSystem).toBe(false);
    expect(dupRes.data.version).toBe(1);

    const dupRes2 = await duplicateEmailTemplateAction({ id: createdId }, dbClient);
    expect(dupRes2.success).toBe(true);
    if (!dupRes2.success) throw new Error('Expected second duplicate success');
    expect(dupRes2.data.slug).toBe('vip-booking-welcome-copy-2');

    // Rename slug on dupRes2 and check SLUG_TAKEN on update
    const slugUpdate = await updateEmailTemplateAction(
      { id: dupRes2.data.id, slug: 'vip-booking-custom' },
      dbClient,
    );
    expect(slugUpdate.success).toBe(true);

    const slugCollisionUpdate = await updateEmailTemplateAction(
      { id: dupRes2.data.id, slug: 'vip-booking-welcome' },
      dbClient,
    );
    expect(slugCollisionUpdate.success).toBe(false);
    if (!slugCollisionUpdate.success) expect(slugCollisionUpdate.code).toBe('SLUG_TAKEN');

    // Duplicate with long name & slug + custom overrides
    const longTpl = await createEmailTemplateAction(
      {
        slug: 'a'.repeat(98),
        name: 'Long Template Name '.repeat(7).trim(),
        category: 'transactional',
        subjectEn: 'Sub',
        subjectDe: 'Sub',
        bodyEn: 'Body',
        bodyDe: 'Body',
      },
      dbClient,
    );
    expect(longTpl.success).toBe(true);
    if (!longTpl.success) throw new Error('Expected long template create');

    const longDup = await duplicateEmailTemplateAction({ id: longTpl.data.id }, dbClient);
    expect(longDup.success).toBe(true);
    if (!longDup.success) throw new Error('Expected long duplicate');
    expect(longDup.data.name.length).toBeLessThanOrEqual(150);
    expect(longDup.data.slug.length).toBeLessThanOrEqual(100);

    const customDup = await duplicateEmailTemplateAction(
      { id: longTpl.data.id, name: 'Custom Copy Name', slug: 'custom-copy-slug' },
      dbClient,
    );
    expect(customDup.success).toBe(true);
    if (!customDup.success) throw new Error('Expected custom duplicate');
    expect(customDup.data.name).toBe('Custom Copy Name');
    expect(customDup.data.slug).toBe('custom-copy-slug');

    // 5. List unfiltered and filtered by category
    const listAllRes = await listEmailTemplatesAction(undefined, dbClient);
    expect(listAllRes.success).toBe(true);
    if (!listAllRes.success) throw new Error('Expected list success');
    expect(listAllRes.data.length).toBe(6);

    const listMarketingRes = await listEmailTemplatesAction(
      { category: 'marketing', activeOnly: true },
      dbClient,
    );
    expect(listMarketingRes.success).toBe(true);
    if (!listMarketingRes.success) throw new Error('Expected filtered list success');
    expect(listMarketingRes.data.some((t) => t.id === createdId)).toBe(true);

    // 6. Preview saved template by templateId
    const savedPreview = await previewEmailTemplateAction({ templateId: createdId }, dbClient);
    expect(savedPreview.success).toBe(true);
    if (!savedPreview.success) throw new Error('Expected saved preview success');
    expect(savedPreview.data.includeHtmlPart).toBe(false);
    expect(savedPreview.data.en.html).toBeUndefined();

    // 7. Archive -> sets is_active = false
    const archiveRes = await archiveEmailTemplateAction({ id: createdId }, dbClient);
    expect(archiveRes.success).toBe(true);
    if (!archiveRes.success) throw new Error('Expected archive success');
    expect(archiveRes.data.isActive).toBe(false);

    const [archivedRow] = await dbClient
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.id, createdId));
    expect(archivedRow?.isActive).toBe(false);

    // Missing IDs return NOT_FOUND cleanly
    const notFoundUpdate = await updateEmailTemplateAction(
      { id: '01920000-0000-7000-8000-999999999999', name: 'Missing' },
      dbClient,
    );
    expect(notFoundUpdate.success).toBe(false);
    if (!notFoundUpdate.success) expect(notFoundUpdate.code).toBe('NOT_FOUND');

    const notFoundArchive = await archiveEmailTemplateAction(
      { id: '01920000-0000-7000-8000-999999999999' },
      dbClient,
    );
    expect(notFoundArchive.success).toBe(false);
    if (!notFoundArchive.success) expect(notFoundArchive.code).toBe('NOT_FOUND');

    const notFoundDup = await duplicateEmailTemplateAction(
      { id: '01920000-0000-7000-8000-999999999999' },
      dbClient,
    );
    expect(notFoundDup.success).toBe(false);
    if (!notFoundDup.success) expect(notFoundDup.code).toBe('NOT_FOUND');

    const notFoundPreview = await previewEmailTemplateAction(
      { templateId: '01920000-0000-7000-8000-999999999999' },
      dbClient,
    );
    expect(notFoundPreview.success).toBe(false);
    if (!notFoundPreview.success) expect(notFoundPreview.code).toBe('NOT_FOUND');

    // 8. Verify audit events recorded
    const events = await dbClient.select().from(auditEvents).orderBy(desc(auditEvents.occurredAt));

    const actions = events.map((e) => e.action);
    expect(actions).toContain('email_template.created');
    expect(actions).toContain('email_template.updated');
    expect(actions).toContain('email_template.archived');
  });

  it('AC-4: seedEmailTemplates(db) and seedAll(db) are idempotent and seed 5 transactional + 1 marketing EN/DE starter templates', async () => {
    const first = await seedEmailTemplates(dbClient);
    expect(first.seededTemplates).toBe(6);
    expect(first.totalTemplates).toBe(6);

    const second = await seedEmailTemplates(dbClient);
    expect(second.seededTemplates).toBe(0);
    expect(second.totalTemplates).toBe(6);

    const allSeed = await seedAll(dbClient);
    expect(allSeed.emailTemplatesResult.totalTemplates).toBe(6);

    const rows = await dbClient.select().from(emailTemplates);
    expect(rows).toHaveLength(6);

    const transactional = rows.filter((r) => r.category === 'transactional');
    const marketing = rows.filter((r) => r.category === 'marketing');
    expect(transactional).toHaveLength(5);
    expect(marketing).toHaveLength(1);

    for (const row of rows) {
      expect(row.isSystem).toBe(true);
      expect(row.isActive).toBe(true);
      expect(row.subjectEn.length).toBeGreaterThan(0);
      expect(row.subjectDe.length).toBeGreaterThan(0);
      expect(row.bodyEn.length).toBeGreaterThan(0);
      expect(row.bodyDe.length).toBeGreaterThan(0);
    }

    const slugs = rows.map((r) => r.slug).sort();
    expect(slugs).toEqual(STARTER_EMAIL_TEMPLATES.map((t) => t.slug).sort());
  });

  it('AC-5: unauthenticated and non-owner callers fail closed on all actions', async () => {
    mockCookiesStore.clear();

    const unauthResults = await Promise.all([
      listEmailTemplatesAction({}, dbClient),
      createEmailTemplateAction(
        {
          slug: 'unauth-test',
          name: 'Unauth',
          category: 'transactional',
          subjectEn: 'Sub',
          subjectDe: 'Sub',
          bodyEn: 'Body',
          bodyDe: 'Body',
        },
        dbClient,
      ),
      updateEmailTemplateAction(
        { id: '01920000-0000-7000-8000-000000000601', name: 'Hack' },
        dbClient,
      ),
      duplicateEmailTemplateAction({ id: '01920000-0000-7000-8000-000000000601' }, dbClient),
      archiveEmailTemplateAction({ id: '01920000-0000-7000-8000-000000000601' }, dbClient),
      previewEmailTemplateAction(
        {
          subjectEn: 'Sub',
          subjectDe: 'Sub',
          bodyEn: 'Body',
          bodyDe: 'Body',
        },
        dbClient,
      ),
    ]);

    for (const res of unauthResults) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('UNAUTHENTICATED');
      }
    }

    // Non-owner session -> FORBIDDEN
    const [memberUser] = await dbClient
      .insert(user)
      .values({
        name: 'Assistant User',
        email: 'assistant@example.org',
        emailVerified: true,
        role: 'member',
      })
      .returning();
    if (!memberUser) throw new Error('Failed to create member user');
    const memberSession = await createSession(memberUser.id, dbClient);
    mockCookiesStore.set(SESSION_COOKIE_NAME, memberSession.token);

    const forbiddenResults = await Promise.all([
      listEmailTemplatesAction({}, dbClient),
      createEmailTemplateAction(
        {
          slug: 'forbid-test',
          name: 'Forbid',
          category: 'transactional',
          subjectEn: 'Sub',
          subjectDe: 'Sub',
          bodyEn: 'Body',
          bodyDe: 'Body',
        },
        dbClient,
      ),
      updateEmailTemplateAction(
        { id: '01920000-0000-7000-8000-999999999601', name: 'Hack' },
        dbClient,
      ),
      duplicateEmailTemplateAction({ id: '01920000-0000-7000-8000-999999999601' }, dbClient),
      archiveEmailTemplateAction({ id: '01920000-0000-7000-8000-999999999601' }, dbClient),
      previewEmailTemplateAction(
        {
          subjectEn: 'Sub',
          subjectDe: 'Sub',
          bodyEn: 'Body',
          bodyDe: 'Body',
        },
        dbClient,
      ),
    ]);
    for (const res of forbiddenResults) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.code).toBe('FORBIDDEN');
      }
    }
  });

  it('AC-6: previewEmailTemplateAction omits html when includeHtmlPart is false and all actions reject invalid payloads cleanly', async () => {
    const badList = await listEmailTemplatesAction({ category: 'bad' }, dbClient);
    expect(badList.success).toBe(false);
    if (!badList.success) expect(badList.code).toBe('VALIDATION_FAILED');

    const badCreate = await createEmailTemplateAction(
      {
        slug: 'INVALID_SLUG',
        name: 'Bad',
        category: 'invalid_category',
        subjectEn: 'Sub',
        subjectDe: 'Sub',
        bodyEn: 'x'.repeat(20001),
        bodyDe: 'Body',
      },
      dbClient,
    );
    expect(badCreate.success).toBe(false);
    if (!badCreate.success) expect(badCreate.code).toBe('VALIDATION_FAILED');

    const badUpdate = await updateEmailTemplateAction({ id: 'bad-uuid' }, dbClient);
    expect(badUpdate.success).toBe(false);
    if (!badUpdate.success) expect(badUpdate.code).toBe('VALIDATION_FAILED');

    const badDup = await duplicateEmailTemplateAction({ id: 'bad-uuid' }, dbClient);
    expect(badDup.success).toBe(false);
    if (!badDup.success) expect(badDup.code).toBe('VALIDATION_FAILED');

    const badArchive = await archiveEmailTemplateAction({ id: 'bad-uuid' }, dbClient);
    expect(badArchive.success).toBe(false);
    if (!badArchive.success) expect(badArchive.code).toBe('VALIDATION_FAILED');

    const badPreview = await previewEmailTemplateAction({}, dbClient);
    expect(badPreview.success).toBe(false);
    if (!badPreview.success) expect(badPreview.code).toBe('VALIDATION_FAILED');

    const previewPlainOnly = await previewEmailTemplateAction(
      {
        subjectEn: 'Hello {{client.name}}',
        subjectDe: 'Hallo {{client.name}}',
        bodyEn: '**Hi {{client.name}}**',
        bodyDe: '**Hallo {{client.name}}**',
        includeHtmlPart: false,
        sampleData: {
          client: { name: 'Emma & Liam' },
        },
      },
      dbClient,
    );
    expect(previewPlainOnly.success).toBe(true);
    if (!previewPlainOnly.success) throw new Error('Expected preview success');
    expect(previewPlainOnly.data.includeHtmlPart).toBe(false);
    expect(previewPlainOnly.data.en.subject).toBe('Hello Emma & Liam');
    expect(previewPlainOnly.data.en.text).toBe('**Hi Emma & Liam**');
    expect(previewPlainOnly.data.en.html).toBeUndefined();
    expect(previewPlainOnly.data.de.html).toBeUndefined();

    const previewWithHtml = await previewEmailTemplateAction(
      {
        subjectEn: 'Hello {{client.name}}',
        subjectDe: 'Hallo {{client.name}}',
        bodyEn: '**Hi {{client.name}}**',
        bodyDe: '**Hallo {{client.name}}**',
        includeHtmlPart: true,
        sampleData: {
          client: { name: 'Emma & Liam' },
        },
      },
      dbClient,
    );
    expect(previewWithHtml.success).toBe(true);
    if (!previewWithHtml.success) throw new Error('Expected preview success');
    expect(previewWithHtml.data.en.html).toContain('<strong>Hi Emma &amp; Liam</strong>');
    expect(previewWithHtml.data.de.html).toContain('<strong>Hallo Emma &amp; Liam</strong>');
  });
});
