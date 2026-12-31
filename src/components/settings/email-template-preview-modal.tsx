'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Eye, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EmailTemplate } from '@/server/db/schema/automations';
import {
  previewEmailTemplateAction,
  type EmailTemplateActionResult,
} from '@/server/email/templates-actions';
import type { PreviewEmailTemplateInput } from '@/server/email/templates-schema';
import type { EmailTemplatePreviewResult } from '@/server/email/templates-service';
import { renderEmailTemplate } from '@/lib/email/template-renderer';
import {
  DEFAULT_EMAIL_PREVIEW_DATA,
  createEmailDialogHandlers,
  createEmailTemplatePreviewController,
  fetchEmailTemplatePreview,
  type EmailTemplateLocale,
} from './email-templates-helpers';

export interface EmailTemplatePreviewModalProps {
  template: EmailTemplate | null;
  isOpen: boolean;
  triggerTestId?: string | null;
  initialPreviewLocale?: EmailTemplateLocale;
  onClose: () => void;
  previewAction?: (
    input: PreviewEmailTemplateInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplatePreviewResult>>;
}

function buildLocalPreview(
  template: EmailTemplate,
  includeHtmlPart: boolean,
): EmailTemplatePreviewResult {
  const studioName =
    typeof DEFAULT_EMAIL_PREVIEW_DATA.studio?.name === 'string'
      ? DEFAULT_EMAIL_PREVIEW_DATA.studio.name
      : 'Photo Studio';

  const enRendered = renderEmailTemplate({
    subjectTemplate: template.subjectEn,
    bodyTemplate: template.bodyEn,
    data: DEFAULT_EMAIL_PREVIEW_DATA,
    includeHtmlPart,
    locale: 'en',
    studioName,
    keepUnmappedTokens: true,
  });

  const deRendered = renderEmailTemplate({
    subjectTemplate: template.subjectDe,
    bodyTemplate: template.bodyDe,
    data: DEFAULT_EMAIL_PREVIEW_DATA,
    includeHtmlPart,
    locale: 'de',
    studioName,
    keepUnmappedTokens: true,
  });

  return {
    includeHtmlPart,
    category: template.category,
    en: {
      subject: enRendered.subject,
      text: enRendered.text,
      ...(enRendered.html !== undefined ? { html: enRendered.html } : {}),
      unmappedTokens: enRendered.unmappedTokens,
    },
    de: {
      subject: deRendered.subject,
      text: deRendered.text,
      ...(deRendered.html !== undefined ? { html: deRendered.html } : {}),
      unmappedTokens: deRendered.unmappedTokens,
    },
  };
}

interface PreviewBodyProps {
  template: EmailTemplate;
  initialPreviewLocale: EmailTemplateLocale;
  onClose: () => void;
  previewAction: (
    input: PreviewEmailTemplateInput,
  ) => Promise<EmailTemplateActionResult<EmailTemplatePreviewResult>>;
}

function EmailPreviewBody({
  template,
  initialPreviewLocale,
  onClose,
  previewAction,
}: PreviewBodyProps) {
  const t = useTranslations('settings.emails');
  const [previewLocale, setPreviewLocale] =
    React.useState<EmailTemplateLocale>(initialPreviewLocale);
  const [includeHtmlOverride, setIncludeHtmlOverride] = React.useState<boolean>(
    template.includeHtmlPart,
  );
  const [serverPreview, setServerPreview] = React.useState<{
    key: string;
    data: EmailTemplatePreviewResult;
  } | null>(null);
  const fetchKey = `${template.id}:${String(template.version)}:${String(includeHtmlOverride)}`;

  const controller = createEmailTemplatePreviewController({
    previewLocale,
    setPreviewLocale,
    setIncludeHtmlOverride,
  });

  React.useEffect(() => {
    let cancelled = false;
    void fetchEmailTemplatePreview({
      template,
      includeHtmlPart: includeHtmlOverride,
      previewAction,
    }).then((result) => {
      if (!cancelled && result) {
        setServerPreview({ key: fetchKey, data: result });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [template, includeHtmlOverride, previewAction, fetchKey]);

  const localFallback = buildLocalPreview(template, includeHtmlOverride);
  const activePreviewData = serverPreview?.key === fetchKey ? serverPreview.data : localFallback;
  const localized = previewLocale === 'de' ? activePreviewData.de : activePreviewData.en;

  return (
    <>
      <DialogHeader className="pr-10 text-left">
        <DialogTitle className="flex items-center gap-2 text-xl font-bold text-foreground">
          <Eye className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <span>{t('templates.preview.title')}</span>
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {t('templates.preview.description')}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 mt-2 min-w-0">
        {/* Controls Row: Locale Switcher + Include HTML Toggle */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-border bg-muted/30 p-3">
          <div
            role="tablist"
            aria-label={t('templates.preview.localeSwitchAria')}
            className="inline-flex rounded-md border border-border bg-background p-0.5 self-start sm:self-auto"
          >
            <button
              type="button"
              id="email-preview-tab-en"
              role="tab"
              aria-selected={previewLocale === 'en'}
              aria-controls="email-preview-tabpanel"
              tabIndex={previewLocale === 'en' ? 0 : -1}
              data-testid="email-preview-locale-en"
              data-locale="en"
              onClick={controller.handleSelectLocaleClick}
              onKeyDown={controller.handleLocaleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                previewLocale === 'en'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('templates.preview.tabEnglish')}
            </button>
            <button
              type="button"
              id="email-preview-tab-de"
              role="tab"
              aria-selected={previewLocale === 'de'}
              aria-controls="email-preview-tabpanel"
              tabIndex={previewLocale === 'de' ? 0 : -1}
              data-testid="email-preview-locale-de"
              data-locale="de"
              onClick={controller.handleSelectLocaleClick}
              onKeyDown={controller.handleLocaleTabKeyDown}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                previewLocale === 'de'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('templates.preview.tabGerman')}
            </button>
          </div>

          <label
            htmlFor="email-preview-include-html-toggle"
            className="inline-flex items-center gap-2.5 text-xs font-medium text-foreground cursor-pointer min-h-[44px] px-2 rounded hover:bg-muted/40"
          >
            <input
              id="email-preview-include-html-toggle"
              type="checkbox"
              data-testid="email-preview-include-html-toggle"
              checked={includeHtmlOverride}
              onChange={controller.handleToggleHtmlChange}
              className="h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span>{t('templates.preview.includeHtmlToggleLabel')}</span>
          </label>
        </div>

        {/* Marketing Consent Notice */}
        {template.category === 'marketing' && (
          <div
            data-testid="email-preview-marketing-note"
            className="flex items-start gap-2 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{t('templates.preview.marketingFooterNote')}</span>
          </div>
        )}

        {/* Unmapped Tokens Warning */}
        {localized.unmappedTokens.length > 0 && (
          <div
            role="status"
            data-testid="email-preview-unmapped-warning"
            className="flex items-start gap-2 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words">
              {t('templates.preview.unmappedWarning', {
                tokens: localized.unmappedTokens.map((tok) => `{{${tok}}}`).join(', '),
              })}
            </span>
          </div>
        )}

        {/* Preview Panel */}
        <div
          id="email-preview-tabpanel"
          role="tabpanel"
          aria-labelledby={`email-preview-tab-${previewLocale}`}
          className="space-y-4 min-w-0"
        >
          {/* Subject */}
          <div className="rounded-md border border-border bg-card p-3 space-y-1">
            <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t('templates.preview.subjectLabel')}
            </span>
            <p
              data-testid="email-preview-subject"
              className="text-sm font-medium text-foreground break-words"
            >
              {localized.subject}
            </p>
          </div>

          {/* Plain-Text Part */}
          <div className="rounded-md border border-border bg-card p-3 space-y-1.5">
            <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t('templates.preview.plainTextLabel')}
            </span>
            <pre
              data-testid="email-preview-text"
              className="text-sm font-mono text-foreground whitespace-pre-wrap break-words bg-muted/30 rounded p-3 border border-border"
            >
              {localized.text}
            </pre>
          </div>

          {/* Tracking-Free HTML Part inside Sandboxed Iframe */}
          {includeHtmlOverride && localized.html !== undefined ? (
            <div className="rounded-md border border-border bg-card p-3 space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('templates.preview.htmlLabel')}
              </span>
              <iframe
                sandbox=""
                srcDoc={localized.html}
                title={t('templates.preview.iframeTitle')}
                data-testid="email-preview-html-iframe"
                className="w-full min-h-[260px] rounded-md border border-border bg-white"
              />
            </div>
          ) : (
            <div
              data-testid="email-preview-plain-only-notice"
              className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
            >
              {t('templates.preview.plainOnlyNotice')}
            </div>
          )}
        </div>
      </div>

      <DialogFooter className="pt-4 border-t mt-4">
        <Button
          type="button"
          variant="outline"
          data-testid="close-email-preview-btn"
          onClick={onClose}
          className="w-full sm:w-auto min-h-[40px]"
        >
          {t('templates.preview.closeButton')}
        </Button>
      </DialogFooter>
    </>
  );
}

export function EmailTemplatePreviewModal({
  template,
  isOpen,
  triggerTestId,
  initialPreviewLocale = 'en',
  onClose,
  previewAction = previewEmailTemplateAction,
}: EmailTemplatePreviewModalProps) {
  const t = useTranslations('settings.emails');
  const dialogHandlers = createEmailDialogHandlers(onClose, triggerTestId);

  return (
    <Dialog open={isOpen && Boolean(template)} onOpenChange={dialogHandlers.onOpenChange}>
      <DialogContent
        data-testid="email-template-preview-modal"
        closeAriaLabel={t('closeDialogAriaLabel')}
        className="w-[calc(100vw-1rem)] sm:w-full max-w-3xl max-h-[92vh] overflow-y-auto overflow-x-hidden min-w-0 p-4 sm:p-6"
        onCloseAutoFocus={dialogHandlers.onCloseAutoFocus}
      >
        {isOpen && template && (
          <EmailPreviewBody
            key={`${template.id}-${String(template.version)}-${initialPreviewLocale}`}
            template={template}
            initialPreviewLocale={initialPreviewLocale}
            onClose={onClose}
            previewAction={previewAction}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
