import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  QUESTIONNAIRE_EMAIL_HEADERS,
  getQuestionnaireEmailHeaders,
  renderQuestionnaireSentEmail,
  renderQuestionnaireReminderEmail,
  renderQuestionnaireSubmittedClientEmail,
  renderQuestionnaireSubmittedOwnerEmail,
} from '@/server/questionnaires/email-templates';

describe('TASK-0080: Questionnaires Zero-PII Email Templates (AC-2)', () => {
  const sampleSecretToken = 'tok_test_256bit_secret_abc123XYZ';
  const sensitiveAnswersFixture = [
    'Vegan severe peanut allergy epi-pen',
    'Grandma uses wheelchair',
    'floorplan-secret-venue-upload.pdf',
    'secret_answer_value_999',
  ];

  it('AC-2: returns strict RFC 3834 auto-submitted headers', () => {
    const headers = getQuestionnaireEmailHeaders();
    expect(headers).toEqual({
      'Auto-Submitted': 'auto-generated',
      Precedence: 'bulk',
      'X-Auto-Response-Suppress': 'All',
    });
    expect(QUESTIONNAIRE_EMAIL_HEADERS).toEqual(headers);
  });

  it('AC-2: renders EN and DE questionnaire_sent emails with absolute /q/[token] link and zero raw answer PII', () => {
    const enEmail = renderQuestionnaireSentEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000501',
        title: 'Wedding Day Timeline',
        projectTitle: 'Emma & Liam Wedding',
        dueAt: new Date('2026-08-01T10:00:00Z'),
        validUntil: new Date('2026-08-15T10:00:00Z'),
        token: sampleSecretToken,
      },
      clientName: 'Emma Watson',
      studioName: 'Solstice Light Studio',
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });

    expect(enEmail.subject).toContain('Wedding Day Timeline');
    expect(enEmail.text).toContain('https://studio.example.org/q/' + sampleSecretToken);
    expect(enEmail.html).toContain('https://studio.example.org/q/' + sampleSecretToken);
    expect(enEmail.text).toContain('Emma Watson');
    expect(enEmail.text).toContain('Emma & Liam Wedding');

    const deEmail = renderQuestionnaireSentEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000501',
        title: 'Tagesablauf Hochzeit',
        projectTitle: 'Hochzeit Emma & Liam',
        dueAt: new Date('2026-08-01T10:00:00Z'),
        validUntil: new Date('2026-08-15T10:00:00Z'),
        tokenUrl: '/q/' + sampleSecretToken,
      },
      clientName: 'Emma Watson',
      studioName: 'Solstice Light Studio',
      locale: 'de',
      baseUrl: 'https://studio.example.org/',
    });

    expect(deEmail.subject).toContain('Tagesablauf Hochzeit');
    expect(deEmail.text).toContain('https://studio.example.org/q/' + sampleSecretToken);
    expect(deEmail.html).toContain('lang="de"');
    expect(deEmail.html).toContain('https://studio.example.org/q/' + sampleSecretToken);

    for (const secretAnswer of sensitiveAnswersFixture) {
      expect(enEmail.subject).not.toContain(secretAnswer);
      expect(enEmail.text).not.toContain(secretAnswer);
      expect(enEmail.html).not.toContain(secretAnswer);
      expect(deEmail.subject).not.toContain(secretAnswer);
      expect(deEmail.text).not.toContain(secretAnswer);
      expect(deEmail.html).not.toContain(secretAnswer);
    }
  });

  it('AC-2: escapes HTML/XSS payloads and strips CRLF header injection characters across all templates', () => {
    const crlfTitle = 'Timeline\r\nBcc: attacker@evil.example\nSubject: Hijacked';
    const xssStudio = '<script>alert("xss")</script> & Studio\r\nX-Injected: 1';
    const xssClient = '<img src=x onerror=alert(1)>';

    const sent = renderQuestionnaireSentEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000502',
        title: crlfTitle,
        projectTitle: '<b>Project</b>',
        token: sampleSecretToken,
      },
      clientName: xssClient,
      studioName: xssStudio,
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });

    expect(sent.subject).not.toMatch(/[\r\n\x00]/);
    expect(sent.html).not.toContain('<script>');
    expect(sent.html).not.toContain('<img src=x');
    expect(sent.html).toContain('&lt;script&gt;');
    expect(sent.html).toContain('&lt;b&gt;Project&lt;/b&gt;');

    const reminder = renderQuestionnaireReminderEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000502',
        title: crlfTitle,
        projectTitle: '<b>Project</b>',
        tokenUrl: 'javascript:alert(1)',
      },
      clientName: xssClient,
      studioName: xssStudio,
      locale: 'de',
      baseUrl: 'https://studio.example.org',
    });

    expect(reminder.subject).not.toMatch(/[\r\n\x00]/);
    expect(reminder.html).not.toContain('javascript:alert');
    expect(reminder.text).not.toContain('javascript:alert');
  });

  it('AC-2: renders EN and DE reminder, client receipt, and owner alert emails without answer or filename leakage', () => {
    const reminderDe = renderQuestionnaireReminderEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000503',
        title: 'Familienfotos Wunschliste',
        projectTitle: 'Familie Weber',
        dueAt: new Date('2026-09-01T12:00:00Z'),
        token: sampleSecretToken,
      },
      clientName: 'Anna Weber',
      studioName: 'Atelier Licht',
      locale: 'de',
      baseUrl: 'https://studio.example.org',
    });

    expect(reminderDe.subject).toContain('Erinnerung');
    expect(reminderDe.text).toContain('https://studio.example.org/q/' + sampleSecretToken);

    const submittedClientEn = renderQuestionnaireSubmittedClientEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000503',
        title: 'Family Shot List',
        projectTitle: 'Weber Family',
        submittedAt: new Date('2026-08-20T15:30:00Z'),
        token: sampleSecretToken,
      },
      clientName: 'Anna Weber',
      studioName: 'Atelier Licht',
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });

    expect(submittedClientEn.subject).toContain('Family Shot List');
    expect(submittedClientEn.text).toContain('https://studio.example.org/q/' + sampleSecretToken);
    expect(submittedClientEn.html).toContain('https://studio.example.org/q/' + sampleSecretToken);

    const submittedOwnerDe = renderQuestionnaireSubmittedOwnerEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000503',
        projectId: '01920000-0000-7000-8000-000000000777',
        title: 'Familienfotos Wunschliste',
        projectTitle: 'Familie Weber',
        submittedAt: new Date('2026-08-20T15:30:00Z'),
      },
      clientName: 'Anna Weber',
      studioName: 'Atelier Licht',
      locale: 'de',
      baseUrl: 'https://studio.example.org',
    });

    const expectedOwnerDeepLink =
      'https://studio.example.org/projects/01920000-0000-7000-8000-000000000777/questionnaires/01920000-0000-7000-8000-000000000503';
    expect(submittedOwnerDe.text).toContain(expectedOwnerDeepLink);
    expect(submittedOwnerDe.html).toContain(expectedOwnerDeepLink);
    expect(submittedOwnerDe.subject).toContain('Familienfotos Wunschliste');

    for (const secretAnswer of sensitiveAnswersFixture) {
      expect(submittedClientEn.text).not.toContain(secretAnswer);
      expect(submittedClientEn.html ?? '').not.toContain(secretAnswer);
      expect(submittedOwnerDe.text).not.toContain(secretAnswer);
      expect(submittedOwnerDe.html ?? '').not.toContain(secretAnswer);
    }
  });

  it('AC-2: handles missing optional fields, fallback links, invalid baseUrls, and default locales cleanly', () => {
    const sentMinimal = renderQuestionnaireSentEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000504',
        title: '',
      },
      clientName: null,
      studioName: null,
      locale: null,
      baseUrl: 'not-a-valid-url',
    });
    expect(sentMinimal.subject).toContain('Questionnaire');
    expect(sentMinimal.text).toContain('Hello Client');
    expect(sentMinimal.html).toContain('Photo Studio');

    const reminderNoTokenEn = renderQuestionnaireReminderEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000504',
        title: 'Minimal Reminder',
        dueAt: 'invalid-date',
        validUntil: new Date('2026-10-01T10:00:00Z'),
      },
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });
    expect(reminderNoTokenEn.text).toContain('https://studio.example.org');
    expect(reminderNoTokenEn.html).toContain('https://studio.example.org');

    const reminderFullEn = renderQuestionnaireReminderEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000504',
        title: 'Full Reminder',
        projectTitle: 'Summer Wedding',
        dueAt: new Date('2026-09-20T10:00:00Z'),
        validUntil: new Date('2026-10-01T10:00:00Z'),
        token: sampleSecretToken,
      },
      clientName: 'Liam',
      studioName: 'Studio',
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });
    expect(reminderFullEn.text).toContain('Summer Wedding');
    expect(reminderFullEn.text).toContain('https://studio.example.org/q/' + sampleSecretToken);

    const submittedClientNoTokenDe = renderQuestionnaireSubmittedClientEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000504',
        title: 'Abgeschlossener Fragebogen',
      },
      locale: 'de',
      baseUrl: 'https://studio.example.org',
    });
    expect(submittedClientNoTokenDe.text).toContain('https://studio.example.org');

    const submittedOwnerEnMinimal = renderQuestionnaireSubmittedOwnerEmail({
      questionnaire: {
        id: '01920000-0000-7000-8000-000000000504',
        projectId: '01920000-0000-7000-8000-000000000778',
        title: 'Minimal Owner Notice',
      },
      locale: 'en',
      baseUrl: 'https://studio.example.org',
    });
    expect(submittedOwnerEnMinimal.text).toContain(
      '/projects/01920000-0000-7000-8000-000000000778/questionnaires/01920000-0000-7000-8000-000000000504',
    );
  });
});
