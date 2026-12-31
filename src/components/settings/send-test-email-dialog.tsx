'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AlertTriangle, CheckCircle2, Send } from 'lucide-react';
import { sendTestEmailAction, type SmtpActionResult } from '@/server/email/smtp-actions';
import type { TestSmtpConnectionResult } from '@/server/email/smtp-config';
import { createSendTestEmailController, type SendTestEmailFeedback } from './smtp-settings-helpers';

export interface SendTestEmailDialogProps {
  defaultRecipientEmail: string;
  locale: 'en' | 'de';
  initialOpen?: boolean;
  initialRecipientError?: string | null;
  initialFeedback?: SendTestEmailFeedback | null;
  onTestCompleted?: () => void;
  sendAction?: (input: {
    recipientEmail: string;
    locale: 'en' | 'de';
  }) => Promise<SmtpActionResult<TestSmtpConnectionResult>>;
}

export function SendTestEmailDialog({
  defaultRecipientEmail,
  locale,
  initialOpen = false,
  initialRecipientError = null,
  initialFeedback = null,
  onTestCompleted,
  sendAction = sendTestEmailAction,
}: SendTestEmailDialogProps) {
  const t = useTranslations('settings.emails');
  const router = useRouter();

  const [isOpen, setIsOpen] = React.useState(initialOpen);
  const [recipientEmail, setRecipientEmail] = React.useState(defaultRecipientEmail);
  const [recipientError, setRecipientError] = React.useState<string | null>(initialRecipientError);
  const [isSending, setIsSending] = React.useState(false);
  const [feedback, setFeedback] = React.useState<SendTestEmailFeedback | null>(initialFeedback);

  const controller = createSendTestEmailController({
    recipientEmail,
    locale,
    setIsOpen,
    setRecipientEmail,
    setRecipientError,
    setIsSending,
    setFeedback,
    sendAction,
    router,
    onTestCompleted,
    t,
  });

  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-testid="open-send-test-email-btn"
        onClick={controller.handleOpenDialog}
        className="w-full sm:w-auto min-h-[40px] gap-2 shrink-0"
      >
        <Send className="h-4 w-4" aria-hidden="true" />
        <span>{t('testDialog.triggerButton')}</span>
      </Button>

      <Dialog open={isOpen} onOpenChange={controller.handleOpenChange}>
        <DialogContent
          data-testid="send-test-email-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          className="w-[calc(100vw-2rem)] max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={controller.handleCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle>{t('testDialog.title')}</DialogTitle>
            <DialogDescription className="mt-2">{t('testDialog.description')}</DialogDescription>
          </DialogHeader>

          <form onSubmit={controller.handleSubmit} noValidate className="space-y-4 mt-2">
            <div>
              <label
                htmlFor="test-email-recipient"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t('testDialog.recipientLabel')}
              </label>
              <input
                id="test-email-recipient"
                type="email"
                data-testid="test-email-recipient-input"
                value={recipientEmail}
                onChange={controller.handleRecipientChange}
                placeholder={t('testDialog.recipientPlaceholder')}
                aria-invalid={Boolean(recipientError)}
                aria-describedby={
                  recipientError ? 'test-email-recipient-error' : 'test-email-recipient-help'
                }
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[40px]"
              />
              {recipientError ? (
                <p
                  id="test-email-recipient-error"
                  role="alert"
                  className="text-xs text-red-600 dark:text-red-400 mt-1"
                >
                  {recipientError}
                </p>
              ) : (
                <p id="test-email-recipient-help" className="text-xs text-muted-foreground mt-1">
                  {t('testDialog.recipientHelp')}
                </p>
              )}
            </div>

            {feedback && (
              <div
                role={feedback.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                data-testid="send-test-email-feedback"
                className={
                  feedback.kind === 'success'
                    ? 'flex items-start gap-2.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-300'
                    : 'flex items-start gap-2.5 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300'
                }
              >
                {feedback.kind === 'success' ? (
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span className="break-words">{feedback.message}</span>
              </div>
            )}

            <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-4 border-t">
              <Button
                type="button"
                variant="outline"
                data-testid="cancel-send-test-email-btn"
                onClick={controller.handleCloseDialog}
                disabled={isSending}
                className="w-full sm:w-auto min-h-[40px]"
              >
                {t('testDialog.cancelButton')}
              </Button>
              <Button
                type="submit"
                data-testid="submit-send-test-email-btn"
                disabled={isSending}
                className="w-full sm:w-auto min-h-[40px] bg-primary text-primary-foreground shadow-sm"
              >
                {isSending ? t('testDialog.sendingButton') : t('testDialog.sendButton')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
