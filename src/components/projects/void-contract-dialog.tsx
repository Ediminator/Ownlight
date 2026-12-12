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
import { createVoidDialogController } from './contracts-section-helpers';

export interface VoidContractDialogProps {
  contract: ProjectDetailContract | null;
  isOpen: boolean;
  isVoiding: boolean;
  voidReason: string;
  voidError: string | null;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onReasonChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

export function VoidContractDialog({
  contract,
  isOpen,
  isVoiding,
  voidReason,
  voidError,
  triggerRef,
  onReasonChange,
  onClose,
  onConfirm,
}: VoidContractDialogProps) {
  const t = useTranslations('projects.detail.contracts');
  const controller = createVoidDialogController(onClose, onConfirm, onReasonChange, triggerRef);

  return (
    <Dialog open={isOpen} onOpenChange={controller.handleOpenChange}>
      <DialogContent
        data-testid="void-contract-dialog"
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
              data-testid="void-contract-dialog-title"
              className="text-lg font-bold text-foreground [overflow-wrap:anywhere]"
            >
              {t('voidDialog.title')}
            </DialogTitle>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1">
          <DialogDescription
            data-testid="void-contract-dialog-description"
            className="text-sm text-muted-foreground leading-relaxed"
          >
            {t('voidDialog.description', {
              contractNumber: contract?.contractNumber ?? '',
              title: contract?.title ?? '',
            })}
          </DialogDescription>

          <div className="space-y-1.5 text-left">
            <label
              htmlFor="void-contract-reason"
              className="block text-xs font-semibold text-foreground"
            >
              {t('voidDialog.reasonLabel')}
            </label>
            <textarea
              id="void-contract-reason"
              data-testid="void-contract-reason-input"
              rows={2}
              maxLength={1000}
              disabled={isVoiding}
              value={voidReason}
              placeholder={t('voidDialog.reasonPlaceholder')}
              onChange={controller.handleReasonChange}
              aria-invalid={Boolean(voidError)}
              aria-describedby={voidError ? 'void-contract-error' : undefined}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {voidError && (
            <div
              id="void-contract-error"
              role="alert"
              data-testid="void-contract-dialog-error"
              className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-red-700 dark:text-red-300 font-medium"
            >
              {voidError}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-border">
          <Button
            type="button"
            variant="outline"
            data-testid="void-contract-cancel-btn"
            onClick={controller.handleCancelClick}
            disabled={isVoiding}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
          >
            {t('voidDialog.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="void-contract-confirm-btn"
            onClick={controller.handleConfirmClick}
            disabled={isVoiding}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px]"
          >
            {isVoiding ? (
              <>
                <Loader2
                  className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                {t('voidDialog.voiding')}
              </>
            ) : (
              t('voidDialog.confirm')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
