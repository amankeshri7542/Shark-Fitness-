import { Link, useRouterState } from '@tanstack/react-router';
import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { QK } from '../lib/query-keys';
import { LiveDot, Scanlines, cx } from './primitives';
import { useCopy, useViewer } from '../lib/store';
import { useConnection } from '../lib/realtime';
import { useOutboxCount } from '../lib/outbox';
import { appPath } from '../lib/paths';
import { useT, type MessageKey } from '../lib/i18n';
import { useRouteLicensed } from '../lib/modules';

/* The five nav marks from the prototype, kept as clip-paths so they stay
   crisp at any density and tint with a single colour. */
const NAV = [
  { to: '/', key: 'navHome' as const, clip: 'polygon(50% 0,100% 100%,50% 74%,0 100%)' },
  {
    to: '/pass',
    key: null,
    label: 'shell.nav.pass' satisfies MessageKey,
    clip:
      'polygon(0 0,12% 0,12% 100%,0 100%,0 0,24% 0,36% 0,36% 100%,24% 100%,24% 0,48% 0,60% 0,60% 100%,48% 100%,48% 0,72% 0,88% 0,88% 100%,72% 100%,72% 0,100% 0,100% 100%,94% 100%,94% 0)',
  },
  { to: '/train', key: 'navTrain' as const, clip: 'polygon(0 0,52% 0,100% 50%,52% 100%,0 100%,48% 50%)' },
  { to: '/progress', key: 'navProgress' as const, clip: 'polygon(0 100%,100% 100%,100% 0,66% 0,66% 38%,33% 38%,33% 70%,0 70%)' },
  { to: '/pack', key: 'navPack' as const, dots: true },
] as const;

export function BottomNav() {
  const copy = useCopy('shell');
  const t = useT();
  const pathname = appPath(useRouterState({ select: (s) => s.location.pathname }));
  // Tabs for areas the gym has not bought are not offered (S03).
  const licensed = useRouteLicensed();

  return (
    <nav
      aria-label={t('shell.nav.label')}
      className="sf-safe-bottom sf-inset-x relative flex-none border-t border-line bg-hull"
    >
      <div className="sf-column flex">
      {NAV.filter((item) => licensed(item.to)).map((item) => {
        const active = item.to === '/' ? pathname === '/' : pathname.startsWith(item.to);
        const colour = active ? 'var(--sf-sonar)' : 'var(--sf-foam-45)';
        const label = 'key' in item && item.key ? copy(item.key) : t((item as { label: MessageKey }).label);

        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={active ? 'page' : undefined}
            className="relative flex min-h-[58px] min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 px-1 pb-3 pt-3"
          >
            <span
              aria-hidden="true"
              className={cx('absolute inset-x-0 top-0 h-0.5', active ? 'bg-sonar' : 'bg-transparent')}
            />
            <span
              aria-hidden="true"
              className="h-[15px] w-[17px] transition-[background] duration-150"
              style={
                'dots' in item && item.dots
                  ? {
                      background: [
                        `radial-gradient(circle 3px at 3.5px 9px, ${colour} 98%, transparent 100%)`,
                        `radial-gradient(circle 4px at 8.5px 5px, ${colour} 98%, transparent 100%)`,
                        `radial-gradient(circle 3px at 13.5px 9px, ${colour} 98%, transparent 100%)`,
                      ].join(','),
                      backgroundRepeat: 'no-repeat',
                    }
                  : { background: colour, clipPath: (item as { clip: string }).clip }
              }
            />
            <span
              className="max-w-full break-words text-center font-utility text-[10px] font-semibold uppercase leading-tight tracking-[0.1em]"
              style={{ color: colour }}
            >
              {label}
            </span>
          </Link>
        );
      })}
      </div>
    </nav>
  );
}

export function AppHeader({ branchName }: { branchName: string }) {
  const viewer = useViewer();
  const connection = useConnection();
  const queued = useOutboxCount();
  const t = useT();

  const status =
    queued > 0
      ? { tone: 'warn' as const, label: t('shell.status.queued', { count: queued }) }
      : connection === 'open'
        ? { tone: 'accent' as const, label: t('shell.status.live') }
        : connection === 'connecting'
          ? { tone: 'neutral' as const, label: t('shell.status.syncing') }
          : { tone: 'warn' as const, label: t('shell.status.offline') };

  return (
    <header className="sf-safe-top sf-safe-x relative flex-none border-b border-line">
      <div className="sf-column flex items-center gap-2.5 pb-2 pt-2.5">
      {/* The branch sits under the wordmark and may wrap, so a long name is
          never cut at 360 px or under a text-spacing override (S12,
          UX-MEM-011 and UX-MEM-017): it is the branch the member checks in to. */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2.5">
          <span className="font-display text-[22px] uppercase leading-none tracking-[0.06em]">{t('shell.brand')}</span>
          <span
            aria-hidden="true"
            className="h-1.5 w-[22px] flex-none"
            style={{
              background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)',
            }}
          />
        </div>
        <span className="break-words font-utility text-[11px] font-semibold uppercase leading-tight tracking-[0.08em] text-foam-45">
          {branchName}
        </span>
      </div>
      {/* Under 390 px a calm state (live, syncing) is the dot alone, its words
          kept for a screen reader; offline and queued keep their words. */}
      <span className="flex flex-none items-center gap-1.5 font-utility text-[10px] font-semibold uppercase tracking-[0.12em] text-foam-50">
        <LiveDot tone={status.tone} />
        <span className={status.tone === 'warn' ? undefined : 'max-[389px]:sr-only'}>{status.label}</span>
      </span>
      <NotificationBell />
      <Link
        to="/profile"
        aria-label={t('shell.profile.link')}
        className="grid h-11 w-11 flex-none place-items-center border border-line-strong font-utility text-[12px] font-semibold tracking-[0.04em] hover:border-sonar hover:text-sonar"
      >
        {viewer?.initials ?? '··'}
      </Link>
      </div>
    </header>
  );
}

/**
 * The bell: one tap to Notifications from every tabbed screen, with the
 * unread count. The same count goes on the installed app's icon where the
 * platform supports badges (Android, desktop, iOS 16.4+ home-screen apps).
 */
function NotificationBell() {
  const { data } = useQuery({
    queryKey: QK.notifications,
    queryFn: () => api<{ unread: number }>('/me/notifications'),
    staleTime: 60_000,
  });
  const unread = data?.unread ?? 0;
  const t = useT();

  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (unread > 0) void nav.setAppBadge?.(unread).catch(() => undefined);
    else void nav.clearAppBadge?.().catch(() => undefined);
  }, [unread]);

  const label = unread > 0 ? t('shell.notifications.unread', { count: unread }) : t('shell.notifications.link');
  return (
    <Link
      to="/notifications"
      aria-label={label}
      className="relative grid h-11 w-11 flex-none place-items-center border border-line-strong text-foam hover:border-sonar hover:text-sonar"
    >
      <span
        aria-hidden="true"
        className="h-[15px] w-[14px] bg-current"
        style={{
          // A bell in the nav marks' clip-path idiom: dome, rim, clapper.
          clipPath:
            'polygon(50% 0, 62% 8%, 80% 22%, 86% 70%, 100% 82%, 100% 88%, 0 88%, 0 82%, 14% 70%, 20% 22%, 38% 8%, 50% 0, 50% 0, 40% 92%, 60% 92%, 56% 100%, 44% 100%, 40% 92%)',
        }}
      />
      {unread > 0 ? (
        <span
          data-testid="unread-badge"
          className="absolute -right-px -top-px min-w-[18px] bg-sonar px-1 text-center font-utility text-[10px] font-semibold leading-[18px] text-on-accent"
        >
          {unread > 99 ? t('shell.notifications.overflow') : unread}
        </span>
      ) : null}
    </Link>
  );
}

/** Where the skip link lands: every screen's main region carries this id. */
export const MAIN_ID = 'main';

/**
 * The first Tab stop on every screen (UX-MEM-007, -015, WCAG 2.4.1): hidden
 * until focused, it moves focus past the header and its bell and profile
 * links to the screen's main region. Focus is moved by hand rather than by
 * the #main fragment, which the router would treat as a navigation.
 */
export function SkipLink() {
  const t = useT();
  return (
    <a
      href={`#${MAIN_ID}`}
      onClick={(event) => {
        const target = document.getElementById(MAIN_ID);
        if (!target) return;
        event.preventDefault();
        target.focus();
      }}
      className="sf-skip-link"
    >
      {t('shell.skip')}
    </a>
  );
}

/**
 * The scrolling body of a screen, with the prototype's top vignette. It is the
 * skip link's target, so it takes focus by script (tabIndex -1). A screen whose
 * body holds nothing focusable (the workout summary, its buttons pinned below)
 * passes `scrollFocusable` so a keyboard can still scroll it (UX-MEM-004).
 */
export function ScreenBody({ children, className, scrollFocusable = false, title }: {
  children: ReactNode;
  className?: string;
  scrollFocusable?: boolean;
  /** For a screen with no visible title: its name as the h1 for assistive technology (UX-MEM-013). */
  title?: string;
}) {
  return (
    <main
      id={MAIN_ID}
      tabIndex={scrollFocusable ? 0 : -1}
      className={cx('sf-inset-x relative flex-1 overflow-y-auto overflow-x-hidden', className)}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-50"
        style={{
          background: 'radial-gradient(120% 60% at 50% -10%, var(--sf-shelf-top) 0%, transparent 62%)',
        }}
      />
      <div className="sf-column relative">
        {title ? <h1 className="sr-only">{title}</h1> : null}
        {children}
      </div>
    </main>
  );
}

/** The full-bleed hero used on Home and the top of the section screens. */
export function Hero({ kicker, children, stats }: {
  kicker: ReactNode;
  children: ReactNode;
  stats?: ReactNode;
}) {
  return (
    <div
      className="relative overflow-hidden border-b border-line px-4 pb-5 pt-6"
      style={{
        background: 'linear-gradient(180deg, var(--sf-shelf-top) 0%, var(--sf-shelf-mid) 55%, var(--sf-abyss) 100%)',
      }}
    >
      <Scanlines />
      <div className="relative">
        <div className="font-utility text-[11px] font-semibold uppercase tracking-[0.2em] text-sonar">{kicker}</div>
        {children}
        {stats}
      </div>
    </div>
  );
}

/** Standard padded stack. Matches the prototype's 16px / 14px rhythm. */
export function Stack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('flex flex-col gap-3.5 p-4 pb-6', className)}>{children}</div>;
}

/** Screen enter animation, reduced-motion aware via the token layer. */
export function Surface({ children }: { children: ReactNode }) {
  return <div className="animate-surface">{children}</div>;
}
