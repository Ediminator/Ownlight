'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2, Loader2, MessageSquare, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  markPortalMessagesReadByClientAction,
  sendClientPortalMessageAction,
} from '@/server/portal/public-actions';
import type { PortalMessageView, PublicPortalActionOutcome } from '@/server/portal/service';
import {
  PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
  countUnreadOwnerMessages,
  createPortalMessagesViewController,
  formatPortalEventDateTime,
  validateClientMessageDraft,
  type PortalMessageDto,
} from './portal-shell-helpers';

export interface PortalMessagesActionsOverride {
  sendMessage: (input: unknown) => Promise<PublicPortalActionOutcome<PortalMessageView>>;
  markRead: (input: unknown) => Promise<PublicPortalActionOutcome<{ updatedCount: number }>>;
}

export interface PortalMessagesViewProps {
  accessMode: 'token' | 'session';
  portalToken?: string;
  locale: 'en' | 'de';
  studioName?: string;
  timeZone?: string;
  initialMessages: PortalMessageDto[];
  initialDraftBody?: string;
  initialErrorMessage?: string | null;
  initialStatusMessage?: string | null;
  onUnreadCountChange?: (count: number) => void;
  actionsOverride?: PortalMessagesActionsOverride;
}

const DEFAULT_ACTIONS: PortalMessagesActionsOverride = {
  sendMessage: sendClientPortalMessageAction,
  markRead: markPortalMessagesReadByClientAction,
};

export function PortalMessagesView({
  accessMode,
  portalToken,
  locale,
  studioName = 'Studio',
  timeZone = 'UTC',
  initialMessages,
  initialDraftBody = '',
  initialErrorMessage = null,
  initialStatusMessage = null,
  onUnreadCountChange,
  actionsOverride = DEFAULT_ACTIONS,
}: PortalMessagesViewProps) {
  const t = useTranslations('portal');
  const router = useRouter();

  const [messages, setMessages] = React.useState<PortalMessageDto[]>(initialMessages);
  const [draftBody, setDraftBody] = React.useState<string>(initialDraftBody);
  const [honeypotValue, setHoneypotValue] = React.useState<string>('');
  const initialValidation = validateClientMessageDraft(
    initialDraftBody,
    t,
    PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
    locale,
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(
    initialErrorMessage ?? initialValidation.error,
  );
  const [statusMessage, setStatusMessage] = React.useState<string | null>(initialStatusMessage);
  const [isSending, setIsSending] = React.useState<boolean>(false);

  const markedBatchRef = React.useRef<number>(0);
  const unreadOwnerCount = countUnreadOwnerMessages(messages);
  const validation = validateClientMessageDraft(
    draftBody,
    t,
    PORTAL_CLIENT_MESSAGE_MAX_LENGTH,
    locale,
  );
  const numberFmt = new Intl.NumberFormat(locale);

  const controller = createPortalMessagesViewController({
    accessMode,
    portalToken,
    locale,
    draftBody,
    honeypotValue,
    setMessages,
    setDraftBody,
    setHoneypotValue,
    setErrorMessage,
    setStatusMessage,
    setIsSending,
    onUnreadCountChange,
    sendAction: actionsOverride.sendMessage,
    markReadAction: actionsOverride.markRead,
    router,
    t,
  });

  React.useEffect(() => {
    if (unreadOwnerCount > 0 && markedBatchRef.current !== unreadOwnerCount) {
      markedBatchRef.current = unreadOwnerCount;
      void controller.markOwnerMessagesRead();
    }
  });

  const isSubmitDisabled = isSending || validation.isEmpty || validation.isTooLong;

  return (
    <section
      data-testid="portal-messages-view"
      aria-labelledby="portal-client-messages-heading"
      className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-5 max-w-full min-w-0"
    >
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="h-5 w-5 shrink-0 portal-accent-text" aria-hidden="true" />
          <h2
            id="portal-client-messages-heading"
            className="text-base sm:text-lg font-bold tracking-tight text-foreground"
          >
            {t('messages.title')}
          </h2>
        </div>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {t('messages.description', { studioName })}
        </p>
      </div>

      {messages.length === 0 ? (
        <div
          data-testid="portal-client-messages-empty"
          className="rounded-lg border border-dashed border-border bg-muted/20 p-5 text-center text-sm text-muted-foreground"
        >
          {t('messages.empty')}
        </div>
      ) : (
        <ol
          data-testid="portal-client-messages-list"
          aria-labelledby="portal-client-messages-heading"
          className="space-y-3"
        >
          {messages.map((msg) => {
            const isOwner = msg.authorRole === 'owner';
            const isUnread = isOwner && msg.readByClientAt === null;

            return (
              <li
                key={msg.id}
                data-testid={`portal-client-message-${msg.id}`}
                data-author-role={msg.authorRole}
                className={cn(
                  'rounded-lg border p-3.5 space-y-1.5 min-w-0',
                  isOwner ? 'border-border bg-muted/30' : 'border-blue-500/25 bg-blue-500/5',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full px-2 py-0.5 font-semibold',
                        isOwner ? 'bg-secondary text-secondary-foreground' : 'portal-accent-badge',
                      )}
                    >
                      {isOwner
                        ? t('messages.roleStudio', { studioName })
                        : t('messages.roleClient')}
                    </span>
                    {isUnread && (
                      <span className="inline-flex items-center rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground">
                        {t('messages.unreadBadge')}
                      </span>
                    )}
                  </div>
                  <time
                    dateTime={new Date(msg.createdAt).toISOString()}
                    className="text-muted-foreground"
                  >
                    {formatPortalEventDateTime(msg.createdAt, locale, timeZone)}
                  </time>
                </div>

                {/* Strictly React text node — zero HTML/Markdown execution */}
                <p
                  data-testid={`portal-client-message-body-${msg.id}`}
                  className="whitespace-pre-wrap break-words text-sm text-foreground leading-relaxed"
                >
                  {msg.body}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      <form
        onSubmit={controller.handleFormSubmit}
        noValidate
        className="relative space-y-3 pt-2 border-t border-border"
        data-testid="portal-client-message-form"
      >
        {/* Off-screen honeypot field hidden from assistive tech and keyboard tab order */}
        <input
          type="text"
          name="website"
          data-testid="portal-client-message-honeypot"
          value={honeypotValue}
          onChange={controller.handleHoneypotChange}
          aria-hidden="true"
          tabIndex={-1}
          autoComplete="off"
          className="pointer-events-none absolute -left-[9999px] h-px w-px overflow-hidden opacity-0"
        />

        <div className="space-y-1.5">
          <label
            htmlFor="portal-client-message-input"
            className="block text-sm font-medium text-foreground"
          >
            {t('messages.composerLabel')}
          </label>
          <textarea
            id="portal-client-message-input"
            data-testid="portal-client-message-input"
            rows={4}
            value={draftBody}
            onChange={controller.handleDraftChange}
            placeholder={t('messages.composerPlaceholder')}
            aria-invalid={Boolean(errorMessage)}
            aria-describedby={
              errorMessage
                ? 'portal-client-message-error portal-client-message-counter'
                : 'portal-client-message-counter'
            }
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y min-h-[96px]"
          />
        </div>

        {statusMessage && (
          <div
            role="status"
            aria-live="polite"
            data-testid="portal-client-message-status"
            className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="[overflow-wrap:anywhere]">{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div
            id="portal-client-message-error"
            role="alert"
            data-testid="portal-client-message-error"
            className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="[overflow-wrap:anywhere]">{errorMessage}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <span
            id="portal-client-message-counter"
            data-testid="portal-client-message-counter"
            aria-live="polite"
            className={cn(
              'text-xs font-medium',
              validation.isTooLong ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground',
            )}
          >
            {t('messages.counter', {
              count: numberFmt.format(validation.rawLength),
              max: numberFmt.format(PORTAL_CLIENT_MESSAGE_MAX_LENGTH),
            })}
          </span>

          <Button
            type="submit"
            data-testid="portal-client-message-submit-btn"
            disabled={isSubmitDisabled}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] portal-accent-btn gap-1.5"
          >
            {isSending ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('messages.sending')}</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>{t('messages.send')}</span>
              </>
            )}
          </Button>
        </div>
      </form>
    </section>
  );
}
