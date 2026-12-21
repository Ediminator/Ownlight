import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { Ban, ShieldAlert } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { db } from '@/server/db/client';
import { routing } from '@/i18n/routing';
import { resolveClientIp } from '@/server/http/client-ip';
import {
  checkQuestionnaireRateLimit,
  consumeQuestionnaireRateLimit,
} from '@/server/auth/rate-limiter';
import { questionnaires, questionnaireResponses } from '@/server/db/schema/questionnaires';
import { getStudioSettings } from '@/server/settings/repo';
import { hashQuestionnaireToken } from '@/server/questionnaires/token';
import {
  QuestionnaireForbiddenError,
  resolveQuestionnaireServiceAuth,
} from '@/server/questionnaires/service-auth';
import { listQuestionnaireFiles } from '@/server/questionnaires/repo';
import { PublicQuestionnaireForm } from '@/components/questionnaires/public-questionnaire-form';
import type {
  PublicQuestionnaireDto,
  PublicQuestionnaireFileDto,
} from '@/components/questionnaires/public-form-helpers';

export const dynamic = 'force-dynamic';

interface QuestionnairePageProps {
  params: Promise<{ locale: string; token: string }>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export async function generateMetadata({ params }: QuestionnairePageProps): Promise<Metadata> {
  const { locale, token } = await params;
  const safeLocale = routing.locales.includes(locale as 'en' | 'de')
    ? locale
    : routing.defaultLocale;

  let studioName = 'Ownlight Studio';
  try {
    const settings = await getStudioSettings();
    if (settings.studio_name) {
      studioName = settings.studio_name;
    }
  } catch {
    studioName = 'Ownlight Studio';
  }

  let genericTitle = safeLocale === 'de' ? 'Fragebogen' : 'Questionnaire';
  try {
    const t = await getTranslations({ locale: safeLocale, namespace: 'publicQuestionnaire' });
    genericTitle = t('pageTitle');
  } catch {
    // Fallback when translation context is unavailable
  }

  let title = `${genericTitle} | ${studioName}`;

  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside request context
  }

  try {
    const trimmedToken = token.trim();
    if (trimmedToken && trimmedToken.length <= 256) {
      const rateCheck = await checkQuestionnaireRateLimit(clientIp, 'general');
      if (rateCheck.allowed) {
        const tokenHash = hashQuestionnaireToken(trimmedToken);
        const authResult = await resolveQuestionnaireServiceAuth({
          tokenSession: { tokenHash },
        });
        if (authResult.kind === 'token') {
          title = `${authResult.questionnaire.title} | ${studioName}`;
        }
      }
    }
  } catch {
    // Fail closed: keep generic localized metadata title
  }

  return {
    title,
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
  };
}

/**
 * Public Cookieless Client Questionnaire Completion Page at /[locale]/q/[token] (TASK-0084 / ADR-0020 §3–4).
 * Accessible via /q/[token] (locale-negotiated) and /[locale]/q/[token].
 */
export default async function PublicQuestionnairePage({ params }: QuestionnairePageProps) {
  const { locale, token } = await params;

  if (!routing.locales.includes(locale as 'en' | 'de')) {
    notFound();
  }
  const safeLocale = locale as 'en' | 'de';

  let clientIp = 'unknown';
  try {
    const h = await headers();
    clientIp = resolveClientIp(h) ?? 'unknown';
  } catch {
    // Outside request context
  }

  let isRateLimited = false;
  let isRateLimitError = false;

  try {
    const rateCheck = await consumeQuestionnaireRateLimit(clientIp, 'general');
    if (!rateCheck.allowed) {
      isRateLimited = true;
    }
  } catch {
    isRateLimitError = true;
  }

  const t = await getTranslations({ locale: safeLocale, namespace: 'publicQuestionnaire' });

  if (isRateLimited) {
    return (
      <div
        className="mx-auto max-w-md px-4 py-16 text-center space-y-4"
        data-testid="rate-limit-exceeded"
      >
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold text-foreground">{t('rateLimit.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('rateLimit.message')}</p>
      </div>
    );
  }

  if (isRateLimitError) {
    return (
      <div
        className="mx-auto max-w-md px-4 py-16 text-center space-y-4"
        data-testid="service-unavailable"
      >
        <h1 className="text-xl font-bold text-foreground">{t('serviceUnavailable.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('serviceUnavailable.message')}</p>
      </div>
    );
  }

  let studioName = 'Ownlight Studio';
  let studioEmail: string | null = null;
  try {
    const settings = await getStudioSettings();
    if (settings.studio_name) {
      studioName = settings.studio_name;
    }
    studioEmail = settings.studio_email ?? null;
  } catch {
    studioName = 'Ownlight Studio';
  }

  const renderUnavailable = () => (
    <div data-testid="questionnaire-unavailable" className="mx-auto max-w-lg px-4 py-16 space-y-4">
      <div
        role="status"
        className="rounded-lg border border-border bg-card p-6 text-center space-y-3"
      >
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Ban className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold text-foreground">{t('unavailable.title')}</h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {t('unavailable.message', { studioName })}
        </p>
        {studioEmail && (
          <p className="text-xs text-muted-foreground pt-1">
            {t('unavailable.contactStudio', { studioName, email: studioEmail })}
          </p>
        )}
      </div>
    </div>
  );

  const trimmedToken = token.trim();
  if (!trimmedToken || trimmedToken.length > 256) {
    return renderUnavailable();
  }

  const tokenHash = hashQuestionnaireToken(trimmedToken);
  let authorizedQuestionnaire:
    | Extract<
        Awaited<ReturnType<typeof resolveQuestionnaireServiceAuth>>,
        { kind: 'token' }
      >['questionnaire']
    | null = null;

  try {
    const authResult = await resolveQuestionnaireServiceAuth({
      tokenSession: { tokenHash },
    });
    if (authResult.kind === 'token') {
      authorizedQuestionnaire = authResult.questionnaire;
    }
  } catch (err) {
    if (err instanceof QuestionnaireForbiddenError) {
      return renderUnavailable();
    }
    throw err;
  }

  if (
    !authorizedQuestionnaire ||
    (authorizedQuestionnaire.status !== 'sent' &&
      authorizedQuestionnaire.status !== 'in_progress' &&
      authorizedQuestionnaire.status !== 'completed')
  ) {
    return renderUnavailable();
  }

  const [responseRows, metaRows, rawFiles] = await Promise.all([
    db
      .select({
        draftAnswers: questionnaireResponses.draftAnswers,
        draftRevision: questionnaireResponses.draftRevision,
        draftSavedAt: questionnaireResponses.draftSavedAt,
        submittedAnswers: questionnaireResponses.submittedAnswers,
      })
      .from(questionnaireResponses)
      .where(eq(questionnaireResponses.questionnaireId, authorizedQuestionnaire.id))
      .limit(1),
    db
      .select({
        submittedAt: questionnaires.submittedAt,
      })
      .from(questionnaires)
      .where(eq(questionnaires.id, authorizedQuestionnaire.id))
      .limit(1),
    listQuestionnaireFiles(authorizedQuestionnaire.id, {
      tokenSession: { tokenHash, questionnaireId: authorizedQuestionnaire.id },
    }),
  ]);

  const responseRow = responseRows[0];
  const metaRow = metaRows[0];

  // Explicit safe DTO projection: omits internalNotes, tokenEncrypted, tokenHash, projectId, clientId, storageKey
  const publicDto: PublicQuestionnaireDto = {
    id: authorizedQuestionnaire.id,
    title: authorizedQuestionnaire.title,
    description: authorizedQuestionnaire.description,
    locale: authorizedQuestionnaire.locale,
    status: authorizedQuestionnaire.status,
    schemaSnapshot: authorizedQuestionnaire.schemaSnapshot,
    dueAt: authorizedQuestionnaire.dueAt ? authorizedQuestionnaire.dueAt.toISOString() : null,
    validUntil: authorizedQuestionnaire.validUntil
      ? authorizedQuestionnaire.validUntil.toISOString()
      : null,
    submittedAt: metaRow?.submittedAt ? metaRow.submittedAt.toISOString() : null,
    draftRevision: responseRow?.draftRevision ?? 0,
    draftSavedAt: responseRow?.draftSavedAt ? responseRow.draftSavedAt.toISOString() : null,
    draftAnswers: isPlainRecord(responseRow?.draftAnswers) ? responseRow.draftAnswers : {},
    submittedAnswers: isPlainRecord(responseRow?.submittedAnswers)
      ? responseRow.submittedAnswers
      : null,
  };

  const fileDtos: PublicQuestionnaireFileDto[] = rawFiles.map((f) => ({
    id: f.id,
    fieldId: f.fieldId,
    originalFilename: f.originalFilename,
    mimeType: f.mimeType,
    byteSize: f.byteSize,
    exifStripped: f.exifStripped,
    createdAt: f.createdAt.toISOString(),
  }));

  return (
    <PublicQuestionnaireForm
      questionnaire={publicDto}
      initialFiles={fileDtos}
      token={trimmedToken}
      locale={safeLocale}
      studioName={studioName}
      studioEmail={studioEmail}
    />
  );
}
