'use client';

import { useTranslations } from 'next-intl';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  FileSignature,
  FileText,
  FolderOpen,
  MapPin,
  MessageSquare,
  Receipt,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  buildPortalNextStepCues,
  filterActivePortalExtensions,
  formatPortalEventRange,
  formatShootLocationText,
  getAppointmentLocationTypeKey,
  type PortalNextStepCue,
  type PortalTabId,
  type PortalWorkspaceDto,
} from './portal-shell-helpers';

export interface PortalOverviewSectionProps {
  workspace: PortalWorkspaceDto;
  onSelectTab?: (tabId: PortalTabId) => void;
}

function getCueLabel(
  cue: PortalNextStepCue,
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string {
  switch (cue.kind) {
    case 'proposal':
      return t('overview.cues.pendingProposal', { title: cue.title });
    case 'contract':
      return t('overview.cues.pendingContract', { title: cue.title });
    case 'questionnaire':
      return t('overview.cues.pendingQuestionnaire', { title: cue.title });
    case 'messages':
      return t('overview.cues.unreadMessages', { count: cue.count ?? 1 });
  }
}

function renderCueIcon(kind: PortalNextStepCue['kind']) {
  switch (kind) {
    case 'proposal':
      return <FileText className="h-4 w-4 shrink-0 portal-accent-text" aria-hidden="true" />;
    case 'contract':
      return <FileSignature className="h-4 w-4 shrink-0 portal-accent-text" aria-hidden="true" />;
    case 'questionnaire':
      return <CheckCircle2 className="h-4 w-4 shrink-0 portal-accent-text" aria-hidden="true" />;
    case 'messages':
      return <MessageSquare className="h-4 w-4 shrink-0 portal-accent-text" aria-hidden="true" />;
  }
}

export function PortalOverviewSection({ workspace, onSelectTab }: PortalOverviewSectionProps) {
  const t = useTranslations('portal');
  const activeLocale = workspace.locale;
  const cues = buildPortalNextStepCues(workspace);
  const activeExtensions = filterActivePortalExtensions(workspace.extensions);
  const trimmedWelcome = workspace.branding.welcomeText?.trim() ?? '';
  const welcomeCopy =
    trimmedWelcome.length > 0
      ? trimmedWelcome
      : t('overview.defaultWelcome', {
          projectTitle: workspace.project.title,
          studioName: workspace.branding.studioName,
        });

  const handleOpenTab = (tabId: PortalTabId) => () => {
    onSelectTab?.(tabId);
  };

  const hasKeyDates =
    workspace.keyDates.shoots.length > 0 || workspace.keyDates.appointments.length > 0;

  return (
    <div data-testid="portal-overview-section" className="space-y-6 min-w-0 max-w-full">
      {/* Studio Welcome & Current Stage */}
      <section
        data-testid="portal-overview-welcome"
        aria-labelledby="portal-welcome-heading"
        className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-3 min-w-0"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-5 w-5 shrink-0 portal-accent-text" aria-hidden="true" />
            <h2
              id="portal-welcome-heading"
              className="text-lg font-bold tracking-tight text-foreground"
            >
              {t('overview.welcomeTitle')}
            </h2>
          </div>

          <span
            data-testid="portal-overview-stage-badge"
            className="inline-flex items-center self-start sm:self-center rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground"
          >
            {t('overview.currentStageLabel')}: {workspace.project.stageName}
          </span>
        </div>

        <p className="whitespace-pre-wrap break-words text-sm sm:text-base text-foreground/90 leading-relaxed">
          {welcomeCopy}
        </p>
      </section>

      {/* Next Steps & Action Cues */}
      <section
        data-testid="portal-overview-next-steps"
        aria-labelledby="portal-next-steps-heading"
        className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-4 min-w-0"
      >
        <h2
          id="portal-next-steps-heading"
          className="text-base sm:text-lg font-bold tracking-tight text-foreground"
        >
          {t('overview.nextStepsTitle')}
        </h2>

        {cues.length === 0 ? (
          <div
            data-testid="portal-next-steps-empty"
            className="rounded-lg border border-border bg-muted/30 p-4 space-y-1"
          >
            <p className="text-sm font-semibold text-foreground">
              {t('overview.allCaughtUpTitle')}
            </p>
            <p className="text-sm text-muted-foreground">{t('overview.allCaughtUpDescription')}</p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {cues.map((cue) => (
              <li
                key={cue.id}
                data-testid={`portal-cue-${cue.kind}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-border bg-muted/20 px-4 py-3 min-w-0"
              >
                <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                  {renderCueIcon(cue.kind)}
                  <span className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                    {getCueLabel(cue, t)}
                  </span>
                </div>

                {cue.kind === 'messages' && onSelectTab && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="portal-cue-open-messages-btn"
                    onClick={handleOpenTab('messages')}
                    className="w-full sm:w-auto min-h-[44px] sm:min-h-[36px] gap-1.5 shrink-0"
                  >
                    <span>{t('overview.cues.openMessages')}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Key Dates: Shoots & Appointments formatted in shoot.timezone */}
      <section
        data-testid="portal-overview-key-dates"
        aria-labelledby="portal-key-dates-heading"
        className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-5 min-w-0"
      >
        <div className="flex items-center gap-2">
          <Calendar className="h-5 w-5 shrink-0 portal-accent-text" aria-hidden="true" />
          <h2
            id="portal-key-dates-heading"
            className="text-base sm:text-lg font-bold tracking-tight text-foreground"
          >
            {t('overview.keyDatesTitle')}
          </h2>
        </div>

        {!hasKeyDates ? (
          <p
            data-testid="portal-key-dates-empty"
            className="rounded-lg border border-dashed border-border bg-muted/20 p-4 text-sm text-muted-foreground"
          >
            {t('overview.noKeyDates')}
          </p>
        ) : (
          <div className="space-y-5">
            {workspace.keyDates.shoots.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-foreground">
                  {t('overview.shootsHeading')}
                </h3>
                <ul className="space-y-3" data-testid="portal-shoots-list">
                  {workspace.keyDates.shoots.map((shoot) => {
                    const range = formatPortalEventRange(
                      shoot.startsAt,
                      shoot.endsAt,
                      activeLocale,
                      shoot.timezone,
                    );
                    return (
                      <li
                        key={shoot.id}
                        data-testid={`portal-shoot-${shoot.id}`}
                        className="rounded-lg border border-border bg-background p-4 space-y-2 min-w-0"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 min-w-0">
                          <span className="text-sm sm:text-base font-semibold text-foreground [overflow-wrap:anywhere]">
                            {shoot.title}
                          </span>
                          <span
                            data-testid={`portal-shoot-tz-${shoot.id}`}
                            className="inline-flex items-center self-start sm:self-center rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground shrink-0"
                          >
                            {t('overview.timezoneBadge', { timeZone: range.timeZoneLabel })}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-sm text-foreground">
                          <Clock
                            className="h-4 w-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span data-testid={`portal-shoot-time-${shoot.id}`}>
                            {range.dateTimeText}
                          </span>
                        </div>

                        {shoot.locations.length > 0 && (
                          <ul className="space-y-1 pt-1">
                            {shoot.locations.map((loc) => (
                              <li
                                key={loc.id}
                                className="flex items-start gap-2 text-xs sm:text-sm text-muted-foreground"
                              >
                                <MapPin className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                                <span className="[overflow-wrap:anywhere]">
                                  {formatShootLocationText(loc)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {workspace.keyDates.appointments.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-foreground">
                  {t('overview.appointmentsHeading')}
                </h3>
                <ul className="space-y-3" data-testid="portal-appointments-list">
                  {workspace.keyDates.appointments.map((appt) => {
                    const range = formatPortalEventRange(
                      appt.startsAt,
                      appt.endsAt,
                      activeLocale,
                      appt.timezone,
                    );
                    const locTypeLabel = t(getAppointmentLocationTypeKey(appt.locationType));
                    return (
                      <li
                        key={appt.id}
                        data-testid={`portal-appointment-${appt.id}`}
                        className="rounded-lg border border-border bg-background p-4 space-y-2 min-w-0"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 min-w-0">
                          <span className="text-sm sm:text-base font-semibold text-foreground [overflow-wrap:anywhere]">
                            {appt.title}
                          </span>
                          <span
                            data-testid={`portal-appointment-tz-${appt.id}`}
                            className="inline-flex items-center self-start sm:self-center rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground shrink-0"
                          >
                            {t('overview.timezoneBadge', { timeZone: range.timeZoneLabel })}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-sm text-foreground">
                          <Clock
                            className="h-4 w-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span data-testid={`portal-appointment-time-${appt.id}`}>
                            {range.dateTimeText}
                          </span>
                        </div>

                        <div className="flex items-start gap-2 text-xs sm:text-sm text-muted-foreground">
                          <MapPin className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                          <span className="[overflow-wrap:anywhere]">
                            {appt.locationDetails
                              ? `${locTypeLabel} · ${appt.locationDetails}`
                              : locTypeLabel}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Conditional E10/E12 Extensions (hasContent === true only) */}
      {activeExtensions.length > 0 && (
        <section
          data-testid="portal-overview-extensions"
          aria-labelledby="portal-extensions-heading"
          className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-4 min-w-0"
        >
          <h2
            id="portal-extensions-heading"
            className="text-base sm:text-lg font-bold tracking-tight text-foreground"
          >
            {t('overview.extensionsTitle')}
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {activeExtensions.map((ext) => {
              const title = ext.id === 'gallery' ? t('tabs.gallery') : t('tabs.invoices');
              const description =
                ext.id === 'gallery'
                  ? t('extensions.galleryDescription')
                  : t('extensions.invoicesDescription');
              return (
                <div
                  key={ext.id}
                  data-testid={`portal-extension-card-${ext.id}`}
                  className="rounded-lg border border-border bg-background p-4 flex flex-col justify-between gap-3 min-w-0"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {ext.id === 'gallery' ? (
                          <FolderOpen
                            className="h-4 w-4 shrink-0 portal-accent-text"
                            aria-hidden="true"
                          />
                        ) : (
                          <Receipt
                            className="h-4 w-4 shrink-0 portal-accent-text"
                            aria-hidden="true"
                          />
                        )}
                        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
                      </div>

                      <span className="inline-flex items-center rounded-full portal-accent-badge px-2.5 py-0.5 text-xs font-semibold shrink-0">
                        {typeof ext.badgeCount === 'number' && ext.badgeCount > 0
                          ? t('overview.extensionItemsCount', { count: ext.badgeCount })
                          : t('overview.extensionAvailable')}
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-muted-foreground">{description}</p>
                  </div>

                  {onSelectTab && (
                    <Button
                      type="button"
                      variant="outline"
                      data-testid={`portal-extension-open-${ext.id}`}
                      onClick={handleOpenTab(ext.id)}
                      className="w-full sm:w-auto self-start min-h-[44px] sm:min-h-[36px] gap-1.5"
                    >
                      <span>{t('overview.openExtension')}</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
