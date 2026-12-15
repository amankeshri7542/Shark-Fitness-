import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import type {
  AnalyticsExport,
  AnalyticsExportKind,
  AnalyticsMeta,
  AnalyticsCrumb,
  AnalyticsScopes,
} from '@shark/contracts/analytics';
import type { ReportDownloadInput } from '@shark/contracts/franchise';
import { zonedDay } from '@shark/domain';
import { ApiError, OfflineError, api, apiDownload, saveBlob } from '../lib/api';
import { moduleLabel, useT, type T } from '../lib/i18n';
import { isNotLicensed } from '../lib/membership-changes';
import { useOnline } from '../lib/realtime';
import { useBranchTimeZone, usePermission } from '../lib/store';
import { Button, EmptyState, ErrorState, Label, PermissionState, SelectField, Skeleton, Tabs, Toolbar } from '../ui/console';
import { Modal } from '../ui/overlay';
import { Page } from '../ui/shell';
import type { AnalyticsSearch } from '../router';
import { presetRange, scopeQuery, type Scope } from './analytics/shared';
import {
  CohortsView,
  DuesView,
  LeadsView,
  MembersView,
  OverviewView,
  PeakHoursView,
  RevenueView,
  StaffView,
  StoreView,
  UtilisationView,
  type StaffSort,
} from './analytics/Views';

/* ============================================================================
   Analytics (S10): the owner's roll-up, from the whole gym to a region to a
   branch, and from a figure to the members behind it.

   Everything that decides what is on screen lives in the URL (view, period,
   scope, staff order), so "retention, Bengaluru, last quarter" survives a
   reload and can be sent to someone. A drill is a navigation, so Back climbs
   out of it. The server decides which branches a total covers; this screen
   only says so when the total is partial.
   ========================================================================= */

/** The same list as the route's (router.tsx), which checks the URL against it. */
const ANALYTICS_VIEWS = ['overview', 'revenue', 'members', 'cohorts', 'attendance', 'utilisation', 'leads', 'staff', 'dues', 'store'] as const;
type AnalyticsView = AnalyticsSearch['view'];

const ENDPOINT: Record<AnalyticsView, string> = {
  overview: 'overview',
  revenue: 'revenue',
  members: 'members',
  cohorts: 'cohorts',
  attendance: 'peak-hours',
  utilisation: 'utilisation',
  leads: 'leads',
  staff: 'staff',
  dues: 'dues',
  store: 'store',
};

const EXPORTS: Record<AnalyticsView, AnalyticsExportKind[]> = {
  overview: ['overview'],
  revenue: ['revenue'],
  members: ['members'],
  cohorts: ['cohorts'],
  attendance: ['peak_hours'],
  utilisation: ['class_utilisation', 'pt_utilisation'],
  leads: ['leads'],
  staff: ['staff'],
  dues: ['dues'],
  store: ['store'],
};

/** Views that read money: they need the financial reports permission. */
const FINANCIAL: readonly AnalyticsView[] = ['revenue', 'dues'];

const PRESETS = ['month', 'lastMonth', 'quarter', 'year'] as const;

const tabLabel = (t: T, view: AnalyticsView): string =>
  ({
    overview: t('analytics.tabs.overview'),
    revenue: t('analytics.tabs.revenue'),
    members: t('analytics.tabs.members'),
    cohorts: t('analytics.tabs.cohorts'),
    attendance: t('analytics.tabs.attendance'),
    utilisation: t('analytics.tabs.utilisation'),
    leads: t('analytics.tabs.leads'),
    staff: t('analytics.tabs.staff'),
    dues: t('analytics.tabs.dues'),
    store: t('analytics.tabs.store'),
  })[view];

const exportLabel = (t: T, kind: AnalyticsExportKind): string =>
  kind === 'class_utilisation'
    ? t('analytics.exportOf', { what: t('analytics.util.classes') })
    : kind === 'pt_utilisation'
      ? t('analytics.exportOf', { what: t('analytics.util.pt') })
      : t('analytics.export');

/** The same report as an Excel workbook (through the reports' file download, S10). */
const excelLabel = (t: T, kind: AnalyticsExportKind): string =>
  kind === 'class_utilisation'
    ? t('analytics.exportOfExcel', { what: t('analytics.util.classes') })
    : kind === 'pt_utilisation'
      ? t('analytics.exportOfExcel', { what: t('analytics.util.pt') })
      : t('analytics.exportExcel');

/** A crumb's scope: the gym is no parameters, a region its id, a branch its id alone. */
const crumbScope = (crumb: AnalyticsCrumb): Scope =>
  crumb.level === 'branch' ? { branchId: crumb.branchId ?? undefined } : crumb.level === 'region' ? { regionId: crumb.regionId ?? 'none' } : {};

/** The scope picker's value: '' for the gym, `r:<id>` for a region, `b:<id>` for a branch. */
const scopeValue = (scope: Scope): string => (scope.branchId ? `b:${scope.branchId}` : scope.regionId ? `r:${scope.regionId}` : '');
const scopeFromValue = (value: string): Scope =>
  value.startsWith('b:') ? { branchId: value.slice(2) } : value.startsWith('r:') ? { regionId: value.slice(2) } : {};

export default function AnalyticsScreen() {
  const search = useSearch({ strict: false }) as Partial<AnalyticsSearch>;
  const navigate = useNavigate({ from: '/analytics' });
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const canView = usePermission('report.view');
  const canExport = usePermission('report.export');
  const canFinancial = usePermission('report.financial');
  const canStaff = usePermission('staff.view');
  const [exported, setExported] = useState<AnalyticsExport | null>(null);
  const [today] = useState(() => zonedDay(Date.now(), timeZone));

  const view: AnalyticsView = search.view ?? 'overview';
  const fallback = presetRange('month', today);
  const from = search.from ?? fallback.from;
  const to = search.to ?? fallback.to;
  const scope: Scope = { ...(search.regionId ? { regionId: search.regionId } : {}), ...(search.branchId ? { branchId: search.branchId } : {}) };
  const sort: StaffSort = search.sort ?? 'sales';

  const setSearch = (next: Partial<AnalyticsSearch>, replace = true): void => {
    const merged: AnalyticsSearch = { view, from, to, ...scope, ...(search.sort ? { sort: search.sort } : {}), ...next };
    // An absent scope means the whole gym, which is no parameter rather than an empty one.
    for (const key of ['regionId', 'branchId', 'sort'] as const) if (!merged[key]) delete merged[key];
    void navigate({ search: merged, replace });
  };
  // A drill is a step the reader may want to take back, so it is history.
  const drill = (next: Scope): void => setSearch({ regionId: undefined, branchId: undefined, ...next }, false);

  const query = `${scopeQuery(from, to, scope)}${view === 'staff' ? `&sort=${sort}` : ''}`;
  const report = useQuery({
    queryKey: ['analytics', view, query],
    queryFn: () => api<{ meta: AnalyticsMeta }>(`/admin/reports/analytics/${ENDPOINT[view]}?${query}`),
    enabled: canView && (!FINANCIAL.includes(view) || canFinancial) && (view !== 'staff' || canStaff),
    staleTime: 60_000,
  });
  const scopes = useQuery({
    queryKey: ['analytics', 'scopes'],
    queryFn: () => api<AnalyticsScopes>('/admin/reports/analytics/scopes'),
    enabled: canView,
    staleTime: 300_000,
  });

  const runExport = useMutation({
    mutationFn: (kind: AnalyticsExportKind) =>
      api<AnalyticsExport>('/admin/reports/analytics/export', { method: 'POST', body: { kind, from, to, ...scope } }),
    onSuccess: setExported,
  });
  // Excel goes through `POST /reports/download`: the same permissions, fresh
  // sign-in and audit row as the CSV, and the workbook is saved as the server names it.
  const [savedExcel, setSavedExcel] = useState<string | null>(null);
  const runExcel = useMutation({
    mutationFn: (kind: AnalyticsExportKind) => {
      const body: ReportDownloadInput = { format: 'xlsx', kind: 'analytics', report: kind, from, to, ...scope };
      return apiDownload('/admin/reports/download', { body, branchId: scope.branchId ?? null });
    },
    onMutate: () => setSavedExcel(null),
    onSuccess: ({ blob, filename }, kind) => {
      const name = filename ?? `shark-analytics-${kind}-${from}-to-${to}.xlsx`;
      saveBlob(blob, name);
      setSavedExcel(name);
    },
  });

  if (!canView) {
    return (
      <Page title={t('analytics.title')}>
        <PermissionState what={t('analytics.noPermission')} />
      </Page>
    );
  }

  const views = ANALYTICS_VIEWS.filter((v) => (!FINANCIAL.includes(v) || canFinancial) && (v !== 'staff' || canStaff));
  const viewAllowed = views.includes(view);
  const meta = report.data?.meta;
  const exportAllowed = canExport && (!FINANCIAL.includes(view) || canFinancial);

  return (
    <Page
      title={t('analytics.title')}
      kicker={t('analytics.kicker')}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/analytics/today" className="text-[12px] text-sonar underline-offset-2 hover:underline">
            {t('analytics.openMobile')}
          </Link>
          {EXPORTS[view].map((kind) => (
            <Button
              key={kind}
              variant="outline"
              disabled={!exportAllowed || !online || !meta || !viewAllowed}
              pending={runExport.isPending && runExport.variables === kind}
              pendingLabel={t('analytics.exporting')}
              onClick={() => runExport.mutate(kind)}
            >
              {exportAllowed ? exportLabel(t, kind) : t('analytics.exportNotPermitted')}
            </Button>
          ))}
          {exportAllowed
            ? EXPORTS[view].map((kind) => (
                <Button
                  key={`${kind}-xlsx`}
                  variant="outline"
                  disabled={!online || !meta || !viewAllowed || runExcel.isPending}
                  pending={runExcel.isPending && runExcel.variables === kind}
                  pendingLabel={t('analytics.exporting')}
                  onClick={() => runExcel.mutate(kind)}
                >
                  {excelLabel(t, kind)}
                </Button>
              ))
            : null}
        </div>
      }
    >
      <Tabs panelled items={views.map((v) => ({ key: v, label: tabLabel(t, v) }))} active={view} label={t('analytics.tabs.label')} onChange={(key) => setSearch({ view: key as AnalyticsView })} />

      <Toolbar>
        <Label>{t('analytics.period')}</Label>
        <input
          type="date"
          aria-label={t('analytics.from')}
          className="sf-field !min-h-9 !w-auto !py-1.5 !text-[13px]"
          value={from}
          max={to}
          onChange={(event) => event.target.value && setSearch({ from: event.target.value })}
        />
        <input
          type="date"
          aria-label={t('analytics.to')}
          className="sf-field !min-h-9 !w-auto !py-1.5 !text-[13px]"
          value={to}
          min={from}
          onChange={(event) => event.target.value && setSearch({ to: event.target.value })}
        />
        {PRESETS.map((preset) => (
          <Button key={preset} variant="ghost" onClick={() => setSearch(presetRange(preset, today))}>
            {t(`analytics.preset.${preset}`)}
          </Button>
        ))}
        {scopes.data ? (
          <SelectField
            label={t('analytics.scope')}
            className="sm:w-64"
            value={scopeValue(scope)}
            onChange={(event) => drill(scopeFromValue(event.target.value))}
            options={[
              { value: '', label: t('analytics.scope.gym') },
              ...scopes.data.regions.map((region) => ({ value: `r:${region.id}`, label: `${t('analytics.level.region')}: ${region.name}` })),
              ...(scopes.data.branches.some((branch) => branch.regionId === null)
                ? [{ value: 'r:none', label: `${t('analytics.level.region')}: ${t('analytics.scope.noRegion')}` }]
                : []),
              ...scopes.data.branches.map((branch) => ({ value: `b:${branch.id}`, label: `${t('analytics.level.branch')}: ${branch.name}` })),
            ]}
          />
        ) : null}
      </Toolbar>

      {meta ? <Breadcrumb t={t} crumbs={meta.scope.breadcrumb} onPick={(crumb) => drill(crumbScope(crumb))} /> : null}

      <div role="tabpanel" id={`panel-${view}`} aria-labelledby={`tab-${view}`}>
        <Body
          t={t}
          view={view}
          viewAllowed={viewAllowed}
          report={report}
          online={online}
          from={from}
          to={to}
          scope={scope}
          sort={sort}
          onSort={(next) => setSearch({ sort: next })}
          onDrill={drill}
        />
      </div>

      {runExport.error ? (
        <p role="alert" className="px-4 pb-3 text-[12px] text-chum">
          {runExport.error instanceof ApiError ? runExport.error.message : t('analytics.exportFailed')}
        </p>
      ) : null}
      {runExcel.error ? (
        <p role="alert" className="px-4 pb-3 text-[12px] text-chum">
          {isNotLicensed(runExcel.error)
            ? t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })
            : runExcel.error instanceof ApiError
              ? runExcel.error.message
              : t('analytics.exportFailed')}
        </p>
      ) : null}
      {savedExcel ? (
        <p role="status" className="px-4 pb-3 text-[12px] text-foam-80">
          {t('analytics.excelSaved', { filename: savedExcel })}
        </p>
      ) : null}

      {exported ? (
        <Modal
          open
          onClose={() => setExported(null)}
          title={t('analytics.exportReady')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setExported(null)}>
                {t('analytics.close')}
              </Button>
              <Button variant="cta" onClick={() => saveBlob(new Blob([exported.csv], { type: 'text/csv;charset=utf-8' }), exported.filename)}>
                {t('analytics.save', { filename: exported.filename })}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 p-4">
            <p className="text-[13px] leading-relaxed text-foam-80">{t('analytics.exportRows', { rows: exported.rows, from, to })}</p>
            <pre className="max-h-48 overflow-auto border border-line bg-hull p-2.5 font-utility text-[11px] leading-relaxed">
              {exported.csv.split('\n').slice(0, 8).join('\n')}
            </pre>
          </div>
        </Modal>
      ) : null}
    </Page>
  );
}

function Breadcrumb({ t, crumbs, onPick }: { t: T; crumbs: AnalyticsCrumb[]; onPick: (crumb: AnalyticsCrumb) => void }) {
  return (
    <nav aria-label={t('analytics.breadcrumb')} className="border-b border-line px-4 py-2 text-[12px]">
      <ol className="flex flex-wrap items-center gap-1.5">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          const name = crumb.level === 'tenant' ? t('analytics.scope.gym') : crumb.name;
          return (
            <li key={`${crumb.level}:${crumb.regionId ?? ''}:${crumb.branchId ?? ''}`} className="flex items-center gap-1.5">
              {last ? (
                <span aria-current="page" className="text-foam-80">
                  {name}
                </span>
              ) : (
                <button type="button" className="cursor-pointer text-sonar underline-offset-2 hover:underline" onClick={() => onPick(crumb)}>
                  {name}
                </button>
              )}
              {last ? null : <span aria-hidden="true" className="text-foam-45">/</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Body({
  t,
  view,
  viewAllowed,
  report,
  online,
  from,
  to,
  scope,
  sort,
  onSort,
  onDrill,
}: {
  t: T;
  view: AnalyticsView;
  viewAllowed: boolean;
  report: { data?: { meta: AnalyticsMeta }; error: unknown; isLoading: boolean; refetch: () => unknown };
  online: boolean;
  from: string;
  to: string;
  scope: Scope;
  sort: StaffSort;
  onSort: (sort: StaffSort) => void;
  onDrill: (scope: Scope) => void;
}) {
  if (!viewAllowed) {
    return <PermissionState what={view === 'staff' ? t('analytics.staff.title') : tabLabel(t, view)} />;
  }
  const { error } = report;
  if (isNotLicensed(error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
      </div>
    );
  }
  if (error instanceof ApiError && error.status === 403) return <PermissionState what={tabLabel(t, view)} />;
  if (report.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('analytics.loading')} className="flex flex-col gap-px bg-line">
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (error || !report.data) {
    return (
      <ErrorState
        title={t('analytics.error')}
        body={error instanceof OfflineError || !online ? t('analytics.offline') : error instanceof ApiError ? error.message : t('analytics.errorBody')}
        onRetry={() => void report.refetch()}
        {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
        error={report.error}
      />
    );
  }
  const data = report.data;
  // A region with no branches in it (or none the reader may see) has nothing to count.
  if (data.meta.scope.branchIds.length === 0) return <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;

  /* Each view's data is the shape its endpoint promises (contracts/analytics). */
  const d = data as never;
  switch (view) {
    case 'overview':
      return <OverviewView data={d} onDrill={onDrill} />;
    case 'revenue':
      return <RevenueView data={d} onDrill={onDrill} />;
    case 'members':
      return <MembersView data={d} onDrill={onDrill} from={from} to={to} scope={scope} />;
    case 'cohorts':
      return <CohortsView data={d} />;
    case 'attendance':
      return <PeakHoursView data={d} onDrill={onDrill} />;
    case 'utilisation':
      return <UtilisationView data={d} onDrill={onDrill} />;
    case 'leads':
      return <LeadsView data={d} onDrill={onDrill} />;
    case 'staff':
      return <StaffView data={d} sort={sort} onSort={onSort} />;
    case 'dues':
      return <DuesView data={d} onDrill={onDrill} />;
    case 'store':
      return <StoreView data={d} onDrill={onDrill} />;
  }
}
