'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { ProjectDetailContract } from '@/server/projects/service';
import { createConfirmDialogController } from './contracts-section-helpers';

export interface RevokeContractDialogProps {
  contract: ProjectDetailContract | null;
  isOpen: boolean;
  isRevoking: boolean;
  revokeError: string | null;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

export function RevokeContractDialog({
  contract,
  isOpen,
  isRevoking,
  revokeError,
  triggerRef,
  onClose,
  onConfirm,
}: RevokeContractDialogProps) {
  const t = useTranslations('projects.detail.contracts');
  const controller = createConfirmDialogController(onClose, onConfirm, triggerRef);

  return (
    <Dialog open={isOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="revoke-contract-dialog"
        closeAriaLabel={t('closeDialogAriaLabel')}
        onCloseAutoFocus={controller.handleCloseAutoFocus}
        className="flex flex-col sm:max-w-md max-h-[90vh] overflow-hidden"
      >
        <DialogHeader className="shrink-0 space-y-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <DialogTitle
              data-testid="revoke-contract-dialog-title"
              className="text-lg font-bold text-foreground [overflow-wrap:anywhere]"
            >
              {t('revokeDialog.title')}
            </DialogTitle>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1">
          <DialogDescription
            data-testid="revoke-contract-dialog-description"
            className="text-sm text-muted-foreground leading-relaxed"
          >
            {t('revokeDialog.description', {
              contractNumber: contract?.contractNumber ?? '',
            })}
          </DialogDescription>

          {revokeError && (
            <div
              role="alert"
              data-testid="revoke-contract-dialog-error"
              className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-red-700 dark:text-red-300 font-medium"
            >
              {revokeError}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-border">
          <Button
            type="button"
            variant="outline"
            data-testid="revoke-contract-cancel-btn"
            onClick={controller.handleCancelClick}
            disabled={isRevoking}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
          >
            {t('revokeDialog.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="revoke-contract-confirm-btn"
            onClick={controller.handleConfirmClick}
            disabled={isRevoking}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
          >
            {isRevoking ? (
              <>
                <Loader2
                  className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                {t('revokeDialog.revoking')}
              </>
            ) : (
              t('revokeDialog.confirm')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
