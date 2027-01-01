'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Link2,
  Loader2,
  Mail,
  RefreshCw,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProjectDetailPortalLink } from '@/server/projects/service';
import {
  getOrCreatePortalLinkAction,
  revokePortalLinkAction,
  rotatePortalLinkAction,
  sendPortalInviteAction,
  updatePortalLinkSettingsAction,
} from '@/server/portal/actions';
import {
  classifyPortalLinkStatus,
  createConfirmDialogController,
  createPortalLinkManagerController,
  deriveExpiryPreset,
  emptyOriginSubscribe,
  formatPortalDate,
  formatPortalDateTime,
  getClientOrigin,
  getPortalStatusBadgeClasses,
  getServerOrigin,
  PORTAL_EXPIRY_PRESETS,
  resolvePortalFullUrl,
  type PortalExpiryPreset,
  type PortalLinkActions,
} from './portal-tab-helpers';

export interface PortalLinkManagerCardProps {
  projectId: string;
  initialLink: ProjectDetailPortalLink | null;
  locale: string;
  studioTimezone?: string;
  actionsOverride?: PortalLinkActions;
  initialRotateDialogOpen?: boolean;
  initialRevokeDialogOpen?: boolean;
}

const DEFAULT_ACTIONS: PortalLinkActions = {
  createLink: getOrCreatePortalLinkAction,
  rotateLink: rotatePortalLinkAction,
  revokeLink: revokePortalLinkAction,
  updateSettings: updatePortalLinkSettingsAction,
  sendInvite: sendPortalInviteAction,
};

export function PortalLinkManagerCard({
  projectId,
  initialLink,
  locale,
  studioTimezone = 'Europe/Berlin',
  actionsOverride = DEFAULT_ACTIONS,
  initialRotateDialogOpen = false,
  initialRevokeDialogOpen = false,
}: PortalLinkManagerCardProps) {
  const t = useTranslations('projects.portal');
  const router = useRouter();

  const [link, setLink] = React.useState<ProjectDetailPortalLink | null>(initialLink);
  const origin = React.useSyncExternalStore(emptyOriginSubscribe, getClientOrigin, getServerOrigin);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [busyAction, setBusyAction] = React.useState<
    'create' | 'copy' | 'invite' | 'rotate' | 'revoke' | 'settings' | null
  >(null);
  const [isRotateOpen, setIsRotateOpen] = React.useState<boolean>(initialRotateDialogOpen);
  const [isRevokeOpen, setIsRevokeOpen] = React.useState<boolean>(initialRevokeDialogOpen);

  const initialExpiry = deriveExpiryPreset(initialLink?.expiresAt);
  const [expiryPreset, setExpiryPreset] = React.useState<PortalExpiryPreset>(initialExpiry.preset);
  const [customExpiryDate, setCustomExpiryDate] = React.useState<string>(
    initialExpiry.dateInputValue,
  );

  const rotateTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const revokeTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  const handleRotateCloseAutoFocus = React.useCallback((e: Event) => {
    e.preventDefault();
    rotateTriggerRef.current?.focus();
  }, []);

  const handleRevokeCloseAutoFocus = React.useCallback((e: Event) => {
    e.preventDefault();
    if (revokeTriggerRef.current?.isConnected) {
      revokeTriggerRef.current.focus();
    } else {
      rotateTriggerRef.current?.focus();
    }
  }, []);

  const status = classifyPortalLinkStatus(link);
  const isActive = status === 'active';
  const fullPortalUrl = isActive ? resolvePortalFullUrl(link?.portalUrl, origin) : null;
  const isBusy = busyAction !== null;

  const controller = createPortalLinkManagerController({
    projectId,
    link,
    fullPortalUrl,
    expiryPreset,
    customExpiryDate,
    setLink,
    setStatusMessage,
    setErrorMessage,
    setBusyAction,
    setIsRotateOpen,
    setIsRevokeOpen,
    setExpiryPreset,
    setCustomExpiryDate,
    actions: actionsOverride,
    router,
    t,
  });

  const rotateDialogCtrl = createConfirmDialogController(
    setIsRotateOpen,
    controller.handleConfirmRotate,
  );
  const revokeDialogCtrl = createConfirmDialogController(
    setIsRevokeOpen,
    controller.handleConfirmRevoke,
  );

  const statusLabel = t(`statuses.${status}`);
  const copiedNow = statusMessage === t('linkManager.linkCopiedStatus');

  return (
    <section
      data-testid="portal-link-manager-card"
      aria-labelledby="portal-link-manager-heading"
      className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-5 max-w-full min-w-0"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between min-w-0">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Link2 className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
            <h2
              id="portal-link-manager-heading"
              className="text-lg font-bold tracking-tight text-foreground sm:text-xl [overflow-wrap:anywhere]"
            >
              {t('linkManager.title')}
            </h2>
            <span
              data-testid="portal-link-status-badge"
              data-status={status}
              className={cn(
                'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                getPortalStatusBadgeClasses(status),
              )}
            >
              {statusLabel}
            </span>
          </div>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('linkManager.description')}
          </p>
        </div>
      </div>

      {/* Live Feedback Regions */}
      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="portal-link-status-message"
          className="rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          data-testid="portal-link-error-message"
          className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="[overflow-wrap:anywhere]">{errorMessage}</span>
        </div>
      )}

      {/* Uncreated state */}
      {status === 'not_created' || !link ? (
        <div className="rounded-lg border border-dashed border-border bg-muted/20 p-4 sm:p-5 space-y-4">
          <p
            data-testid="portal-link-empty-hint"
            className="text-sm text-muted-foreground [overflow-wrap:anywhere]"
          >
            {t('linkManager.emptyHint')}
          </p>
          <Button
            type="button"
            data-testid="portal-create-link-btn"
            disabled={isBusy}
            onClick={controller.handleCreateLinkClick}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] bg-primary text-primary-foreground hover:bg-primary/90 gap-2"
          >
            {busyAction === 'create' ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{t('linkManager.creatingLink')}</span>
              </>
            ) : (
              <>
                <Link2 className="h-4 w-4" aria-hidden="true" />
                <span>{t('linkManager.createLink')}</span>
              </>
            )}
          </Button>
        </div>
      ) : (
        <div className="space-y-5 min-w-0">
          {/* Active Copyable Link OR Revoked/Disabled/Expired Notice */}
          {isActive && fullPortalUrl ? (
            <div className="space-y-2 min-w-0">
              <label
                htmlFor="portal-link-url-input"
                className="block text-xs font-semibold text-foreground"
              >
                {t('linkManager.portalUrlLabel')}
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 min-w-0">
                <input
                  id="portal-link-url-input"
                  type="text"
                  readOnly
                  value={fullPortalUrl}
                  data-testid="portal-link-url-input"
                  className="w-full min-w-0 flex-1 rounded-md border border-input bg-muted/40 px-3 py-2 text-xs sm:text-sm font-mono text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[36px]"
                />
                <Button
                  type="button"
                  variant="outline"
                  data-testid="portal-copy-link-btn"
                  disabled={isBusy}
                  onClick={controller.handleCopyLinkClick}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] gap-1.5 shrink-0"
                >
                  {copiedNow ? (
                    <>
                      <Check
                        className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                      <span>{t('linkManager.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>{t('linkManager.copyLink')}</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          ) : (
            <div
              data-testid="portal-link-unavailable-notice"
              className="rounded-lg border border-border bg-muted/30 p-3.5 text-sm text-muted-foreground [overflow-wrap:anywhere]"
            >
              {status === 'revoked'
                ? t('linkManager.revokedNotice')
                : status === 'disabled'
                  ? t('linkManager.disabledNotice')
                  : status === 'expired'
                    ? t('linkManager.expiredNotice')
                    : t('linkManager.unavailableNotice')}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
            <Button
              type="button"
              data-testid="portal-send-invite-btn"
              disabled={isBusy || !isActive}
              onClick={controller.handleSendInviteClick}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] bg-primary text-primary-foreground hover:bg-primary/90 gap-1.5"
            >
              {busyAction === 'invite' ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{t('linkManager.sendingInvite')}</span>
                </>
              ) : (
                <>
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  <span>{t('linkManager.sendInvite')}</span>
                </>
              )}
            </Button>

            <Button
              ref={rotateTriggerRef}
              type="button"
              variant="outline"
              data-testid="portal-rotate-link-btn"
              disabled={isBusy}
              onClick={controller.handleOpenRotate}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] gap-1.5"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{t('linkManager.rotateLink')}</span>
            </Button>

            {status !== 'revoked' && (
              <Button
                ref={revokeTriggerRef}
                type="button"
                variant="outline"
                data-testid="portal-revoke-link-btn"
                disabled={isBusy}
                onClick={controller.handleOpenRevoke}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] gap-1.5 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800 hover:bg-red-500/10"
              >
                <Ban className="h-4 w-4" aria-hidden="true" />
                <span>{t('linkManager.revokeLink')}</span>
              </Button>
            )}
          </div>

          {/* Settings: Magic-Link Toggle & Expiry Selector */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-border">
            <label
              htmlFor="portal-magic-link-toggle"
              data-testid="portal-magic-link-label"
              className="flex items-start gap-3 rounded-lg border border-input p-3 min-h-[44px] min-w-[44px] cursor-pointer select-none hover:bg-muted/30 transition-colors"
            >
              <input
                id="portal-magic-link-toggle"
                type="checkbox"
                data-testid="portal-magic-link-checkbox"
                checked={link.magicLinkEnabled}
                disabled={isBusy}
                onChange={controller.handleMagicLinkToggle}
                className="mt-1 h-4 w-4 rounded border-input text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring shrink-0"
              />
              <span className="text-sm font-medium text-foreground block min-w-0">
                {t('linkManager.magicLinkLabel')}
                <span className="block text-xs font-normal text-muted-foreground mt-0.5 [overflow-wrap:anywhere]">
                  {t('linkManager.magicLinkHelp')}
                </span>
              </span>
            </label>

            <div className="space-y-2 min-w-0">
              <label
                htmlFor="portal-expiry-select"
                className="block text-sm font-medium text-foreground"
              >
                {t('linkManager.expiryLabel')}
              </label>
              <select
                id="portal-expiry-select"
                data-testid="portal-expiry-select"
                value={expiryPreset}
                disabled={isBusy}
                onChange={controller.handleExpiryPresetChange}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[36px]"
              >
                {PORTAL_EXPIRY_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {t(`linkManager.expiryPresets.${preset}`)}
                  </option>
                ))}
              </select>

              {expiryPreset === 'custom' && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                  <label htmlFor="portal-expiry-date-input" className="sr-only">
                    {t('linkManager.customExpiryDateLabel')}
                  </label>
                  <input
                    id="portal-expiry-date-input"
                    type="date"
                    data-testid="portal-expiry-date-input"
                    value={customExpiryDate}
                    disabled={isBusy}
                    onChange={controller.handleCustomDateChange}
                    className="w-full sm:flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-h-[44px] sm:min-h-[36px]"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="portal-expiry-apply-btn"
                    disabled={isBusy}
                    onClick={controller.handleApplyCustomExpiry}
                    className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] shrink-0"
                  >
                    {busyAction === 'settings'
                      ? t('linkManager.applyingExpiry')
                      : t('linkManager.applyExpiry')}
                  </Button>
                </div>
              )}

              <p className="text-xs text-muted-foreground">{t('linkManager.expiryHelp')}</p>
            </div>
          </div>

          {/* Metadata Timestamps */}
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-border text-xs">
            <div className="space-y-0.5 min-w-0">
              <dt className="text-muted-foreground font-medium">
                {t('linkManager.lastAccessedLabel')}
              </dt>
              <dd data-testid="portal-last-accessed-at" className="text-foreground font-semibold">
                {link.lastAccessedAt
                  ? formatPortalDateTime(link.lastAccessedAt, locale, studioTimezone)
                  : t('linkManager.never')}
              </dd>
            </div>

            <div className="space-y-0.5 min-w-0">
              <dt className="text-muted-foreground font-medium">
                {t('linkManager.lastInvitedLabel')}
              </dt>
              <dd data-testid="portal-last-invited-at" className="text-foreground font-semibold">
                {link.lastInvitedAt
                  ? formatPortalDateTime(link.lastInvitedAt, locale, studioTimezone)
                  : t('linkManager.never')}
              </dd>
            </div>

            <div className="space-y-0.5 min-w-0">
              <dt className="text-muted-foreground font-medium">
                {t('linkManager.expiresAtLabel')}
              </dt>
              <dd data-testid="portal-expires-at" className="text-foreground font-semibold">
                {link.expiresAt
                  ? formatPortalDate(link.expiresAt, locale)
                  : t('linkManager.noExpiration')}
              </dd>
            </div>

            {link.revokedAt && (
              <div className="space-y-0.5 min-w-0">
                <dt className="text-muted-foreground font-medium">
                  {t('linkManager.revokedAtLabel')}
                </dt>
                <dd data-testid="portal-revoked-at" className="text-foreground font-semibold">
                  {formatPortalDateTime(link.revokedAt, locale, studioTimezone)}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {/* Rotate Link Confirmation Dialog */}
      <Dialog open={isRotateOpen} onOpenChange={rotateDialogCtrl.handleOpenChange}>
        <DialogContent
          data-testid="portal-rotate-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          onCloseAutoFocus={handleRotateCloseAutoFocus}
          className="max-w-lg min-w-0 flex flex-col max-h-[90vh] overflow-hidden"
        >
          <DialogHeader className="pr-10 text-left min-w-0 shrink-0 space-y-2">
            <DialogTitle
              data-testid="portal-rotate-dialog-title"
              className="text-lg font-bold text-foreground [overflow-wrap:anywhere]"
            >
              {t('rotateDialog.title')}
            </DialogTitle>
            <DialogDescription
              data-testid="portal-rotate-dialog-description"
              className="text-sm text-muted-foreground leading-relaxed [overflow-wrap:anywhere]"
            >
              {t('rotateDialog.description')}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:flex-wrap sm:justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              data-testid="portal-rotate-cancel-btn"
              disabled={busyAction === 'rotate'}
              onClick={rotateDialogCtrl.handleCancelClick}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
            >
              {t('rotateDialog.cancel')}
            </Button>
            <Button
              type="button"
              data-testid="portal-rotate-confirm-btn"
              disabled={busyAction === 'rotate'}
              onClick={rotateDialogCtrl.handleConfirmClick}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {busyAction === 'rotate' ? (
                <>
                  <Loader2
                    className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{t('rotateDialog.confirming')}</span>
                </>
              ) : (
                t('rotateDialog.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke Link Confirmation Dialog */}
      <Dialog open={isRevokeOpen} onOpenChange={revokeDialogCtrl.handleOpenChange}>
        <DialogContent
          data-testid="portal-revoke-dialog"
          closeAriaLabel={t('closeDialogAriaLabel')}
          onCloseAutoFocus={handleRevokeCloseAutoFocus}
          className="max-w-lg min-w-0 flex flex-col max-h-[90vh] overflow-hidden"
        >
          <DialogHeader className="pr-10 text-left min-w-0 shrink-0 space-y-2">
            <DialogTitle
              data-testid="portal-revoke-dialog-title"
              className="text-lg font-bold text-foreground [overflow-wrap:anywhere]"
            >
              {t('revokeDialog.title')}
            </DialogTitle>
            <DialogDescription
              data-testid="portal-revoke-dialog-description"
              className="text-sm text-muted-foreground leading-relaxed [overflow-wrap:anywhere]"
            >
              {t('revokeDialog.description')}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:flex-wrap sm:justify-end gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              data-testid="portal-revoke-cancel-btn"
              disabled={busyAction === 'revoke'}
              onClick={revokeDialogCtrl.handleCancelClick}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
            >
              {t('revokeDialog.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="portal-revoke-confirm-btn"
              disabled={busyAction === 'revoke'}
              onClick={revokeDialogCtrl.handleConfirmClick}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
            >
              {busyAction === 'revoke' ? (
                <>
                  <Loader2
                    className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>{t('revokeDialog.confirming')}</span>
                </>
              ) : (
                t('revokeDialog.confirm')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
