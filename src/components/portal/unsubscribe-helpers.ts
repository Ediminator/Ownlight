import type * as React from 'react';
import type { PublicPortalActionOutcome } from '@/server/portal/service';

export type UnsubscribeCardStatus = 'pending' | 'confirmed' | 'already_withdrawn' | 'invalid';

export type UnsubscribeTranslateFn = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export type ConfirmUnsubscribeActionFn = (input: { token: string }) => Promise<
  PublicPortalActionOutcome<{
    withdrawn: true;
    alreadyWithdrawn: boolean;
    studioName: string;
  }>
>;

export function buildUnsubscribeLocaleHref(targetLocale: 'en' | 'de', token: string): string {
  return `/${targetLocale}/u/${encodeURIComponent(token.trim())}`;
}

export function mapUnsubscribeErrorCode(
  code: string | undefined,
  t: UnsubscribeTranslateFn,
): string {
  switch (code) {
    case 'RATE_LIMITED':
      return t('errors.RATE_LIMITED');
    case 'SERVICE_UNAVAILABLE':
      return t('errors.SERVICE_UNAVAILABLE');
    case 'NOT_FOUND':
      return t('errors.NOT_FOUND');
    default:
      return t('errors.GENERIC');
  }
}

export interface UnsubscribeControllerDeps {
  token: string;
  setStatus: (status: UnsubscribeCardStatus) => void;
  setServerError: (err: string | null) => void;
  setIsSubmitting: (submitting: boolean) => void;
  confirmAction: ConfirmUnsubscribeActionFn;
  t: UnsubscribeTranslateFn;
}

export function createUnsubscribeController(deps: UnsubscribeControllerDeps) {
  const handleConfirm = async () => {
    deps.setIsSubmitting(true);
    deps.setServerError(null);
    try {
      const outcome = await deps.confirmAction({ token: deps.token });
      if (!outcome.success) {
        if (outcome.code === 'NOT_FOUND') {
          deps.setStatus('invalid');
          return;
        }
        deps.setServerError(mapUnsubscribeErrorCode(outcome.code, deps.t));
        return;
      }

      deps.setStatus(outcome.data.alreadyWithdrawn ? 'already_withdrawn' : 'confirmed');
    } catch {
      deps.setServerError(deps.t('errors.GENERIC'));
    } finally {
      deps.setIsSubmitting(false);
    }
  };

  const handleFormSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    await handleConfirm();
  };

  const handleFormSubmitSync = (e: React.SyntheticEvent<HTMLFormElement>): void => {
    void handleFormSubmit(e);
  };

  return {
    handleConfirm,
    handleFormSubmit,
    handleFormSubmitSync,
  };
}
