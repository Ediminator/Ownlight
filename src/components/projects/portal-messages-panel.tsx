'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  Loader2,
  MessageSquare,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProjectDetailPortalMessage } from '@/server/projects/service';
import {
  markPortalMessagesReadByOwnerAction,
  sendOwnerPortalMessageAction,
} from '@/server/portal/actions';
import {
  countUnreadClientMessages,
  createPortalMessagesController,
  formatPortalDateTime,
  PORTAL_MESSAGE_MAX_LENGTH,
  validatePortalMessageDraft,
  type PortalMessagesActions,
} from './portal-tab-helpers';

export interface PortalMessagesPanelProps {
  projectId: string;
  initialMessages: ProjectDetailPortalMessage[];
  locale: string;
  studioTimezone?: string;
  onUnreadCountChange?: (count: number) => void;
  actionsOverride?: PortalMessagesActions;
  initialDraftBody?: string;
}

const DEFAULT_ACTIONS: PortalMessagesActions = {
  sendMessage: sendOwnerPortalMessageAction,
  markRead: markPortalMessagesReadByOwnerAction,
};

export function PortalMessagesPanel({
  projectId,
  initialMessages,
  locale,
  studioTimezone = 'Europe/Berlin',
  onUnreadCountChange,
  actionsOverride = DEFAULT_ACTIONS,
  initialDraftBody = '',
}: PortalMessagesPanelProps) {
  const t = useTranslations('projects.portal');
  const router = useRouter();

  const [messages, setMessages] = React.useState<ProjectDetailPortalMessage[]>(initialMessages);
  const [draftBody, setDraftBody] = React.useState<string>(initialDraftBody);
  const initialValidation = validatePortalMessageDraft(initialDraftBody, t);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(initialValidation.error);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [isSending, setIsSending] = React.useState<boolean>(false);
  const [isMarkingRead, setIsMarkingRead] = React.useState<boolean>(false);

  const unreadCount = countUnreadClientMessages(messages);
  const validation = validatePortalMessageDraft(draftBody, t);
  const numberFmt = new Intl.NumberFormat(locale);

  const controller = createPortalMessagesController({
    projectId,
    messages,
    draftBody,
    setMessages,
    setDraftBody,
    setErrorMessage,
    setStatusMessage,
    setIsSending,
    setIsMarkingRead,
    onUnreadCountChange,
    actions: actionsOverride,
    router,
    t,
  });

  const isSubmitDisabled = isSending || validation.isEmpty || validation.isTooLong;

  return (
    <section
      data-testid="portal-messages-panel"
      aria-labelledby="portal-messages-heading"
      className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-5 max-w-full min-w-0"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <MessageSquare className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="portal-messages-heading"
              className="text-lg font-bold tracking-tight text-foreground sm:text-xl [overflow-wrap:anywhere]"
            >
              {t('messages.title')}
            </h2>
            {unreadCount > 0 && (
              <span
                data-testid="portal-messages-unread-badge"
                className="inline-flex items-center rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground"
              >
                {t('messages.unreadBadge', { count: unreadCount })}
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('messages.description')}
          </p>
        </div>

        {unreadCount > 0 && (
          <Button
            type="button"
            variant="outline"
            data-testid="portal-mark-read-btn"
            disabled={isMarkingRead}
            onClick={controller.handleMarkAsReadClick}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] gap-1.5 shrink-0"
          >
            {isMarkingRead ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('messages.markingAsRead')}</span>
              </>
            ) : (
              <>
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                <span>{t('messages.markAsRead')}</span>
              </>
            )}
          </Button>
        )}
      </div>

      {/* Feedback Live Regions */}
      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="portal-messages-status"
          className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          id="portal-message-error"
          role="alert"
          data-testid="portal-message-error"
          className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{errorMessage}</span>
        </div>
      )}

      {/* Chronological Plain-Text Thread */}
      {messages.length === 0 ? (
        <div
          data-testid="portal-messages-empty"
          className="rounded-lg border border-dashed border-border bg-muted/20 p-5 text-center text-sm text-muted-foreground"
        >
          {t('messages.empty')}
        </div>
      ) : (
        <ol
          data-testid="portal-messages-list"
          aria-labelledby="portal-messages-heading"
          className="space-y-3"
        >
          {messages.map((msg) => {
            const isClient = msg.authorRole === 'client';
            const isUnread = isClient && msg.readByOwnerAt === null;

            return (
              <li
                key={msg.id}
                data-testid={`portal-message-${msg.id}`}
                data-author-role={msg.authorRole}
                className={cn(
                  'rounded-lg border p-3.5 space-y-1.5 min-w-0',
                  isClient ? 'border-blue-500/25 bg-blue-500/5' : 'border-border bg-muted/30',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full px-2 py-0.5 font-semibold',
                        isClient
                          ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                          : 'bg-secondary text-secondary-foreground',
                      )}
                    >
                      {isClient ? t('messages.roleClient') : t('messages.roleOwner')}
                    </span>
                    {isUnread && (
                      <span
                        data-testid={`portal-message-unread-${msg.id}`}
                        className="inline-flex items-center rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground"
                      >
                        {t('messages.unreadBadge', { count: 1 })}
                      </span>
                    )}
                  </div>
                  <time
                    dateTime={new Date(msg.createdAt).toISOString()}
                    className="text-muted-foreground"
                  >
                    {formatPortalDateTime(msg.createdAt, locale, studioTimezone)}
                  </time>
                </div>

                {/* Strictly React text node — zero HTML or Markdown execution */}
                <p
                  data-testid={`portal-message-body-${msg.id}`}
                  className="whitespace-pre-wrap break-words text-sm text-foreground leading-relaxed"
                >
                  {msg.body}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      {/* Plain-Text Reply Composer */}
      <form
        onSubmit={controller.handleFormSubmit}
        noValidate
        className="space-y-3 pt-2 border-t border-border"
        data-testid="portal-message-composer-form"
      >
        <div className="space-y-1.5">
          <label
            htmlFor="portal-message-body"
            className="block text-sm font-medium text-foreground"
          >
            {t('messages.composerLabel')}
          </label>
          <textarea
            id="portal-message-body"
            data-testid="portal-message-textarea"
            rows={4}
            value={draftBody}
            onChange={controller.handleDraftChange}
            placeholder={t('messages.composerPlaceholder')}
            aria-invalid={Boolean(errorMessage)}
            aria-describedby={
              errorMessage
                ? 'portal-message-error portal-message-counter'
                : 'portal-message-counter'
            }
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y min-h-[96px]"
          />
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <span
            id="portal-message-counter"
            data-testid="portal-message-counter"
            aria-live="polite"
            className={cn(
              'text-xs font-medium',
              validation.isTooLong ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground',
            )}
          >
            {t('messages.counter', {
              count: numberFmt.format(validation.rawLength),
              max: numberFmt.format(PORTAL_MESSAGE_MAX_LENGTH),
            })}
          </span>

          <Button
            type="submit"
            data-testid="portal-message-submit-btn"
            disabled={isSubmitDisabled}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] bg-primary text-primary-foreground hover:bg-primary/90 gap-1.5"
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
