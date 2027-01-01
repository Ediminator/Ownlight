'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Camera, Loader2, LogOut, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { signOutPortalSessionAction } from '@/server/portal/public-actions';
import type { PublicPortalActionOutcome } from '@/server/portal/service';
import { PortalMessagesView } from './portal-messages-view';
import { PortalOverviewSection } from './portal-overview-section';
import { PortalDocumentsTabs } from './portal-documents-tabs';
import type { PortalDocumentsDto } from './portal-documents-helpers';
import {
  buildPortalLocaleHref,
  buildPortalLogoUrl,
  buildPortalScopedCssVariables,
  buildPortalTabItems,
  createPortalShellController,
  toReactCssCustomProperties,
  type PortalTabId,
  type PortalWorkspaceDto,
} from './portal-shell-helpers';

export interface PortalShellProps {
  workspace: PortalWorkspaceDto;
  portalToken?: string;
  initialTab?: PortalTabId;
  enableDocumentTabs?: boolean;
  documents?: PortalDocumentsDto;
  renderDocumentTab?: (tabId: 'proposals' | 'contracts' | 'questionnaires') => React.ReactNode;
  renderExtensionTab?: (tabId: 'gallery' | 'invoices') => React.ReactNode;
  signOutActionOverride?: () => Promise<PublicPortalActionOutcome<{ signedOut: true }>>;
}

export function PortalShell({
  workspace,
  portalToken,
  initialTab = 'overview',
  enableDocumentTabs = false,
  documents,
  renderDocumentTab,
  renderExtensionTab,
  signOutActionOverride = signOutPortalSessionAction,
}: PortalShellProps) {
  const t = useTranslations('portal');
  const router = useRouter();

  const [unreadCount, setUnreadCount] = React.useState<number>(workspace.unreadOwnerMessagesCount);
  const tabs = buildPortalTabItems(workspace, {
    enableDocumentTabs,
    unreadCountOverride: unreadCount,
  });

  const validInitialTab = tabs.some((item) => item.id === initialTab) ? initialTab : 'overview';
  const [activeTab, setActiveTab] = React.useState<PortalTabId>(validInitialTab);
  const [isSigningOut, setIsSigningOut] = React.useState<boolean>(false);
  const [shellError, setShellError] = React.useState<string | null>(null);

  const scopedVars = buildPortalScopedCssVariables(workspace.branding);
  const logoUrl = buildPortalLogoUrl(workspace.branding.hasLogo, workspace.branding.logoSha256);
  const studioName = workspace.branding.studioName;
  const activeLocale = workspace.locale;

  const controller = createPortalShellController({
    locale: activeLocale,
    tabs,
    activeTab,
    setActiveTab,
    setIsSigningOut,
    setShellError,
    signOutAction: signOutActionOverride,
    router,
    t,
  });

  const enHref = buildPortalLocaleHref('en', workspace.accessMode, portalToken);
  const deHref = buildPortalLocaleHref('de', workspace.accessMode, portalToken);

  return (
    <div
      data-testid="portal-shell"
      data-access-mode={workspace.accessMode}
      style={toReactCssCustomProperties(scopedVars)}
      className="w-full max-w-5xl mx-auto space-y-6 min-w-0 py-2 sm:py-4"
    >
      {/* Branded Studio Header */}
      <header className="rounded-xl border border-border bg-card p-4 sm:p-6 shadow-xs space-y-4 min-w-0">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between min-w-0">
          <div className="flex items-center gap-3.5 min-w-0">
            {logoUrl ? (
              <div className="h-12 max-w-[160px] rounded-md border border-border bg-background px-2 py-1 flex items-center justify-center shrink-0 overflow-hidden">
                {/* eslint-disable-next-line @next/next/no-img-element -- sandboxed dynamic studio raster logo */}
                <img
                  src={logoUrl}
                  alt={t('header.logoAlt', { studioName })}
                  data-testid="portal-studio-logo"
                  className="max-h-10 w-auto object-contain"
                />
              </div>
            ) : (
              <div
                data-testid="portal-studio-emblem"
                className="h-11 w-11 rounded-lg portal-accent-btn flex items-center justify-center shrink-0"
              >
                <Camera className="h-5 w-5" aria-hidden="true" />
              </div>
            )}

            <div className="min-w-0 space-y-0.5">
              <p
                data-testid="portal-studio-name"
                className="text-xs sm:text-sm font-semibold portal-accent-text [overflow-wrap:anywhere]"
              >
                {studioName}
              </p>
              <h1
                data-testid="portal-project-title"
                className="text-xl sm:text-2xl font-bold tracking-tight text-foreground [overflow-wrap:anywhere]"
              >
                {workspace.project.title}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {workspace.accessMode === 'session' && (
              <span
                data-testid="portal-session-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-foreground"
              >
                <ShieldCheck className="h-3.5 w-3.5 portal-accent-text" aria-hidden="true" />
                <span>{t('header.sessionBadge')}</span>
              </span>
            )}

            <nav
              aria-label={t('header.localeSwitcherLabel')}
              data-testid="portal-locale-switcher"
              className="inline-flex items-center rounded-md border border-border bg-background p-0.5"
            >
              <Link
                href={enHref}
                data-testid="portal-locale-link-en"
                aria-current={activeLocale === 'en' ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center justify-center rounded px-2.5 py-1 text-xs font-semibold min-h-[32px] min-w-[32px] transition-colors',
                  activeLocale === 'en' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
                )}
              >
                {t('header.localeEn')}
              </Link>
              <Link
                href={deHref}
                data-testid="portal-locale-link-de"
                aria-current={activeLocale === 'de' ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center justify-center rounded px-2.5 py-1 text-xs font-semibold min-h-[32px] min-w-[32px] transition-colors',
                  activeLocale === 'de' ? 'portal-accent-btn' : 'text-foreground hover:bg-muted',
                )}
              >
                {t('header.localeDe')}
              </Link>
            </nav>

            {workspace.accessMode === 'session' && (
              <Button
                type="button"
                variant="outline"
                data-testid="portal-sign-out-btn"
                disabled={isSigningOut}
                onClick={controller.handleSignOutClick}
                className="min-h-[40px] sm:min-h-[34px] gap-1.5"
              >
                {isSigningOut ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    <span>{t('header.signingOut')}</span>
                  </>
                ) : (
                  <>
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>{t('header.signOut')}</span>
                  </>
                )}
              </Button>
            )}
          </div>
        </div>

        {shellError && (
          <div
            role="alert"
            data-testid="portal-shell-error"
            className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{shellError}</span>
          </div>
        )}

        {/* Mobile-Safe Tab Bar */}
        <div
          role="tablist"
          aria-label={t('tabs.navLabel')}
          data-testid="portal-tab-bar"
          className="flex flex-wrap items-center gap-2 pt-2 border-t border-border"
        >
          {tabs.map((tab, index) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`portal-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`portal-tabpanel-${tab.id}`}
                tabIndex={isSelected ? 0 : -1}
                data-testid={`portal-tab-${tab.id}`}
                onClick={controller.getTabClickHandler(tab.id)}
                onKeyDown={controller.getTabKeyDownHandler(index)}
                className={cn(
                  'inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-sm font-medium min-h-[44px] sm:min-h-[38px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isSelected
                    ? 'portal-accent-tab-active'
                    : 'border-border bg-background text-foreground hover:bg-muted',
                )}
              >
                <span>{t(tab.label)}</span>
                {typeof tab.badgeCount === 'number' && tab.badgeCount > 0 && (
                  <span
                    data-testid={`portal-tab-badge-${tab.id}`}
                    className={cn(
                      'inline-flex items-center justify-center rounded-full px-2 py-0.5 text-xs font-bold',
                      isSelected ? 'bg-background text-foreground' : 'portal-accent-badge',
                    )}
                  >
                    {tab.badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      {/* Active Tab Panel */}
      <div
        id={`portal-tabpanel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`portal-tab-${activeTab}`}
        tabIndex={0}
        className="rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {activeTab === 'overview' && (
          <PortalOverviewSection workspace={workspace} onSelectTab={controller.handleSelectTab} />
        )}

        {activeTab === 'messages' && (
          <PortalMessagesView
            accessMode={workspace.accessMode}
            portalToken={portalToken}
            locale={activeLocale}
            studioName={studioName}
            timeZone={workspace.project.primaryShootTimezone ?? 'UTC'}
            initialMessages={workspace.messages}
            onUnreadCountChange={setUnreadCount}
          />
        )}

        {(activeTab === 'proposals' ||
          activeTab === 'contracts' ||
          activeTab === 'questionnaires') &&
          (renderDocumentTab ? (
            renderDocumentTab(activeTab)
          ) : (
            <PortalDocumentsTabs
              tab={activeTab}
              documents={documents}
              accessMode={workspace.accessMode}
              portalToken={portalToken}
              locale={activeLocale}
              studioName={studioName}
            />
          ))}

        {(activeTab === 'gallery' || activeTab === 'invoices') &&
          (renderExtensionTab ? (
            renderExtensionTab(activeTab)
          ) : (
            <section
              data-testid={`portal-extension-panel-${activeTab}`}
              className="rounded-xl border border-border bg-card p-6 shadow-xs space-y-2"
            >
              <h2 className="text-lg font-bold text-foreground">{t(`tabs.${activeTab}`)}</h2>
              <p className="text-sm text-muted-foreground">
                {activeTab === 'gallery'
                  ? t('extensions.galleryDescription')
                  : t('extensions.invoicesDescription')}
              </p>
            </section>
          ))}
      </div>

      {/* Minimal Privacy-Safe Footer */}
      <footer className="text-center text-xs text-muted-foreground py-2">
        <p>{t('footer.poweredBy', { studioName })}</p>
      </footer>
    </div>
  );
}
