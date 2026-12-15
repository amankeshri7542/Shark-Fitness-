import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { api } from '../lib/api';
import { navFor } from '@shark/domain';
import { formatTime } from '@shark/domain/format';
import { Button, Chip, LiveDot, cx } from './console';
import { useAdmin, useBranchTimeZone, usePermission, useViewer } from '../lib/store';
import { useConnection, useOnline } from '../lib/realtime';
import { navLabel, useT } from '../lib/i18n';
import { licensedNav } from '../lib/modules';

/* Each module gets a mark rather than an icon font — a clip-path shape in the
   same vocabulary as the member app's nav, so the two products read as one. */
const MARKS: Record<string, string> = {
  home: 'polygon(50% 0,100% 100%,50% 74%,0 100%)',
  leads: 'polygon(0 0,100% 22%,100% 78%,0 100%,22% 50%)',
  members: 'polygon(0 30%,50% 0,100% 30%,100% 100%,0 100%)',
  memberships: 'polygon(0 0,100% 0,100% 62%,50% 100%,0 62%)',
  billing: 'polygon(0 12%,100% 0,100% 88%,0 100%)',
  attendance: 'polygon(0 62%,26% 20%,52% 62%,78% 8%,100% 40%,100% 100%,0 100%)',
  schedule: 'polygon(0 0,100% 0,100% 100%,0 100%,0 34%,100% 34%)',
  training: 'polygon(0 34%,18% 34%,18% 0,34% 0,34% 100%,18% 100%,18% 66%,0 66%)',
  staff: 'polygon(20% 0,80% 0,100% 100%,0 100%)',
  store: 'polygon(0 26%,20% 0,80% 0,100% 26%,100% 100%,0 100%)',
  equipment: 'polygon(0 40%,40% 40%,40% 0,60% 0,60% 40%,100% 40%,100% 60%,60% 60%,60% 100%,40% 100%,40% 60%,0 60%)',
  automations: 'polygon(0 0,60% 0,60% 40%,100% 40%,100% 100%,40% 100%,40% 60%,0 60%)',
  reports: 'polygon(0 100%,22% 44%,44% 62%,66% 16%,88% 32%,100% 0,100% 100%)',
  support: 'polygon(0 0,100% 0,100% 70%,60% 70%,36% 100%,36% 70%,0 70%)',
  settings: 'polygon(38% 0,62% 0,62% 24%,100% 38%,100% 62%,62% 76%,62% 100%,38% 100%,38% 76%,0 62%,0 38%,38% 24%)',
  platform: 'polygon(50% 0,100% 50%,50% 100%,0 50%)',
  tasks: 'polygon(0 0,100% 0,100% 100%,0 100%,0 80%,80% 80%,80% 20%,0 20%)',
  inbox: 'polygon(0 0,100% 0,100% 100%,0 100%,0 55%,32% 55%,50% 72%,68% 55%,100% 55%,100% 45%,0 45%)',
  coaching: 'polygon(50% 0,100% 38%,82% 100%,18% 100%,0 38%)',
  community: 'polygon(0 20%,40% 20%,40% 0,100% 0,100% 60%,60% 60%,60% 100%,0 100%)',
  marketing: 'polygon(0 30%,60% 0,60% 100%,0 70%)',
  pt: 'polygon(50% 0,100% 50%,50% 100%,50% 60%,0 60%,0 40%,50% 40%)',
};

/** The id of the console's content pane, the target of the skip link. */
export const CONSOLE_MAIN_ID = 'console-main';

/**
 * "Skip to content" (S12, WCAG 2.4.1). A plain in-page link would put
 * `#console-main` into the router's location, so it moves focus itself; the
 * href stays so the link still reads, and works, as a link.
 */
export function SkipLink() {
  const t = useT();
  return (
    <a
      href={`#${CONSOLE_MAIN_ID}`}
      className="sf-skip-link"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(CONSOLE_MAIN_ID)?.focus();
      }}
    >
      {t('shell.skip')}
    </a>
  );
}

export function Rail() {
  const viewer = useViewer();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Permission decides what a role may open; the gym's plan (S03) decides
  // which of those areas exist at all.
  const modules = viewer ? licensedNav(navFor(viewer.role), viewer.modules) : [];
  const t = useT();

  return (
    <nav
      aria-label={t('shell.rail.label')}
      className="bridge-rail row-span-2 flex flex-col overflow-y-auto border-r border-line bg-hull"
    >
      {/* Below 1100px the rail is 60px of icons. The wordmark is wider than
          that and was being clipped mid-word — "SHAR" with the K under the
          border. Collapsed, the sonar dashes stand for the brand on their own,
          which is the mark the design doc names anyway; the name stays in the
          accessibility tree so the landmark is still called something. */}
      <div className="bridge-rail-brand flex flex-none items-center gap-2 border-b border-line px-3.5 py-3">
        <span className="bridge-rail-label font-display text-[18px] uppercase leading-none tracking-[0.06em]">
          {t('shell.brand')}
        </span>
        <span className="sr-only">{t('shell.brandFull')}</span>
        <span
          aria-hidden="true"
          className="h-1 w-4 flex-none"
          style={{ background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)' }}
        />
        <span className="bridge-rail-label font-utility text-[9px] uppercase tracking-[0.16em] text-foam-35">{t('shell.brandSuffix')}</span>
      </div>

      <div className="bridge-rail-modules flex flex-1 flex-col">
        {modules.map((module) => {
          const active = module.to === '/' ? pathname === '/' : pathname.startsWith(module.to);
          const colour = active ? 'var(--sf-sonar)' : 'var(--sf-foam-45)';
          return (
            <Link
              key={module.key}
              to={module.to}
              aria-label={navLabel(t, module)}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'bridge-rail-item relative flex min-h-11 flex-none items-center gap-2.5 border-b border-line-10 px-3.5 py-2.5 transition-colors',
                active ? 'bg-wash-sonar text-sonar' : 'text-foam-65 hover:bg-wash-sonar-soft hover:text-foam',
              )}
            >
              <span
                aria-hidden="true"
                className={cx('bridge-rail-mark absolute inset-y-0 left-0 w-0.5', active ? 'bg-sonar' : 'bg-transparent')}
              />
              <span
                aria-hidden="true"
                className="h-3 w-3 flex-none"
                style={{ background: colour, clipPath: MARKS[module.key] ?? MARKS.home }}
              />
              <span className="bridge-rail-label font-utility text-[11px] font-semibold uppercase tracking-[0.12em]">
                {navLabel(t, module)}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * The status strip. Branch scope, live signals and pending approvals stay
 * visible on every screen, because the PRD requires branch scope to be
 * permanently visible wherever it affects the data.
 */
/** My open tasks and the alert-born work in scope, for the strip (P07). */
export function useTaskSummary(): { mine: number; mineOverdue: number; toActOn: number } | null {
  const canView = usePermission('task.view');
  const branchId = useAdmin((s) => s.activeBranchId);
  const summary = useQuery({
    queryKey: ['tasks', 'summary', branchId],
    queryFn: () => api<{ mine: number; mineOverdue: number; toActOn: number }>('/admin/tasks/summary'),
    enabled: canView,
    refetchInterval: 60_000,
  });
  return summary.data ?? null;
}

export function StatusStrip({ alertCount = 0, myTasks = null }: {
  alertCount?: number;
  /** Null hides the chip (no task permission, or not loaded yet). */
  myTasks?: { open: number; overdue: number } | null;
}) {
  const viewer = useViewer();
  const branches = useAdmin((s) => s.branches);
  const activeBranchId = useAdmin((s) => s.activeBranchId);
  const setActiveBranch = useAdmin((s) => s.setActiveBranch);
  const togglePalette = useAdmin((s) => s.togglePalette);
  const theme = useAdmin((s) => s.theme);
  const setTheme = useAdmin((s) => s.setTheme);
  const density = useAdmin((s) => s.density);
  const setDensity = useAdmin((s) => s.setDensity);
  const signOut = useAdmin((s) => s.signOut);
  const navigate = useNavigate();
  const t = useT();

  return (
    <header className="bridge-strip col-start-2 flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-hull px-3.5 py-2">
      {/* One branch is not a choice. Offering "All branches (1)" beside the
          branch itself put two options with the same meaning in front of every
          single-site operator, and a control that cannot change anything reads
          as one that is broken. They get the name; the switcher is for people
          who have somewhere to switch to. */}
      {/* A platform operator has no gym, so "All branches (0)" is a control
          that cannot do anything and reads as broken. Say nothing instead. */}
      {branches.length === 0 ? null : branches.length === 1 ? (
        <span className="flex items-center gap-2">
          <span className="font-utility text-[9px] uppercase tracking-[0.16em] text-foam-35">{t('shell.branch.label')}</span>
          <span className="font-utility text-[11px] font-semibold uppercase tracking-[0.1em] text-foam">
            {branches[0]?.name}
          </span>
        </span>
      ) : (
        <label className="flex items-center gap-2">
          <span className="font-utility text-[9px] uppercase tracking-[0.16em] text-foam-35">{t('shell.branch.label')}</span>
          <select
            aria-label={t('shell.branch.select')}
            className="min-h-8 border border-line bg-panel px-2 py-1 font-utility text-[11px] font-semibold uppercase tracking-[0.1em] text-foam"
            value={activeBranchId ?? ''}
            onChange={(e) => setActiveBranch(e.target.value || null)}
          >
            <option value="">{t('shell.branch.all', { count: branches.length })}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* The select already shows the scope. Printing `branchName` beside it
          repeated "All branches (3)" twice in a row across every screen. */}
      <span className="flex-1" />

      <Button variant="outline" onClick={() => togglePalette(true)} aria-keyshortcuts="Meta+K">
        {t('shell.search.open')} <span className="ml-1 text-foam-35">{t('shell.search.shortcut')}</span>
      </Button>

      {myTasks ? (
        <Link to="/tasks" search={{ view: 'mine' }} aria-label={t('shell.tasks.link', { open: myTasks.open, overdue: myTasks.overdue })}>
          <Chip tone={myTasks.overdue > 0 ? 'bad' : myTasks.open > 0 ? 'accent' : 'neutral'}>
            {t('shell.tasks.chip', { open: myTasks.open, overdue: myTasks.overdue })}
          </Chip>
        </Link>
      ) : null}

      {alertCount > 0 ? (
        <Link to="/tasks" search={{ view: 'open' }}>
          <Chip tone="warn">{t('shell.alerts.toActOn', { count: alertCount })}</Chip>
        </Link>
      ) : null}
      <ConnectionBadge />

      <button
        type="button"
        onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
        className="min-h-8 border border-line-strong px-2 font-utility text-[10px] font-semibold uppercase tracking-[0.12em] text-foam-50 hover:border-sonar hover:text-sonar"
        aria-label={density === 'compact' ? t('shell.density.toComfortable') : t('shell.density.toCompact')}
      >
        {density === 'compact' ? t('shell.density.compact') : t('shell.density.comfortable')}
      </button>

      <button
        type="button"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        className="min-h-8 border border-line-strong px-2 font-utility text-[10px] font-semibold uppercase tracking-[0.12em] text-foam-50 hover:border-sonar hover:text-sonar"
        aria-label={theme === 'dark' ? t('shell.theme.toLight') : t('shell.theme.toDark')}
      >
        {theme === 'dark' ? t('shell.theme.dark') : t('shell.theme.light')}
      </button>

      {viewer?.userId && viewer.role !== 'owner' ? null : null}

      <div className="flex items-center gap-2 border-l border-line pl-3">
        {/* Your account: two-step sign-in and devices, for every role. */}
        {/* Named by its own words, not an aria-label, so the visible name and
            role are part of what a voice user can say (WCAG 2.5.3). */}
        <Link
          to="/account"
          className="flex min-h-8 items-center gap-2 hover:text-sonar"
        >
          <span aria-hidden="true" className="grid h-7 w-7 place-items-center border border-line-strong font-utility text-[10px] font-semibold">
            {viewer?.initials ?? '··'}
          </span>
          <span className="sr-only">{viewer?.name ? t('shell.account.linkNamed', { name: viewer.name }) : t('shell.account.link')}</span>
          <span aria-hidden="true" className="hidden leading-tight lg:block">
            <span className="block text-[12px]">{viewer?.name}</span>
            <span className="block font-utility text-[9px] uppercase tracking-[0.12em] text-foam-35">
              {viewer?.role.replace(/_/g, ' ')}
            </span>
          </span>
        </Link>
        <Button
          variant="ghost"
          onClick={() => {
            void signOut().then(() => navigate({ to: '/sign-in' }));
          }}
        >
          {t('shell.signOut')}
        </Button>
      </div>
    </header>
  );
}

/**
 * The live indicator states what the socket is actually doing. It used to be
 * hardcoded to "Live", which read the same whether events were flowing or the
 * connection had been down for an hour.
 */
function ConnectionBadge() {
  const connection = useConnection();
  const online = useOnline();
  const t = useT();

  if (!online) {
    return <Chip tone="bad">{t('shell.connection.offline')}</Chip>;
  }
  if (connection === 'open') {
    return (
      <span className="inline-flex items-center gap-1.5 font-utility text-[9px] uppercase tracking-[0.12em] text-foam-35">
        <LiveDot tone="accent" />
        {t('shell.connection.live')}
      </span>
    );
  }
  if (connection === 'connecting') {
    return (
      <span className="inline-flex items-center gap-1.5 font-utility text-[9px] uppercase tracking-[0.12em] text-foam-35">
        <LiveDot tone="neutral" />
        {t('shell.connection.reconnecting')}
      </span>
    );
  }
  return <Chip tone="warn">{t('shell.connection.notLive')}</Chip>;
}

/** Impersonation is never quiet — a support session says so, loudly (PF-PLAT-004). */
export function ImpersonationBanner({ actor, expiresAt }: { actor: string; expiresAt: string }) {
  const timeZone = useBranchTimeZone();
  const t = useT();
  return (
    <div className="col-span-2 flex items-center gap-3 border-b border-flare bg-wash-flare px-3.5 py-2">
      <span aria-hidden="true" className="text-flare">
        !
      </span>
      <span className="font-utility text-[11px] font-semibold uppercase tracking-[0.14em] text-flare">
        {t('shell.support.acting', { actor })}
      </span>
      <span className="text-[12px] text-foam-65">
        {t('shell.support.audited', { time: formatTime(expiresAt, timeZone) })}
      </span>
    </div>
  );
}

/** The page frame: a title bar, then a seamed console surface beneath. */
export function Page({ title, kicker, actions, children }: {
  title: string;
  kicker?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    // `h-full` is load-bearing, not decoration. This div is a *block* child of
    // the console's main pane, and a block box sizes to its content, not to its
    // parent — so without a height it grew to 4,576px on Billing inside an
    // 847px pane that clips. Its own `overflow-hidden` never fired (the box was
    // as tall as its content), the `overflow-auto` pane below never became a
    // scroller, and nothing on the screen scrolled at all: 96 of 107 invoices
    // were rendered, below the fold, with no way to reach them. Every one of
    // the twenty screens behind `Page` had this.
    // `relative` on both boxes: screen-reader-only text is absolutely
    // positioned, and with no positioned ancestor its containing block is the
    // page itself, so a hidden "Campaign:" in a board column scrolled 1,000 px
    // to the right widened the whole document (UX-ADM-007/008: Leads was
    // 1,072 px wide at 320 px with nothing visibly past the edge). A
    // positioned scroller keeps such text inside, and clipped by, its box.
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex flex-none flex-wrap items-end gap-3 border-b border-line px-4 py-3">
        <div>
          {kicker ? (
            <div className="font-utility text-[10px] font-semibold uppercase tracking-[0.18em] text-sonar">{kicker}</div>
          ) : null}
          <h1 className="mt-0.5 font-display text-[24px] uppercase leading-none">{title}</h1>
        </div>
        <span className="flex-1" />
        {actions}
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

export { CommandPalette } from './CommandPalette';
