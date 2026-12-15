import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useMutation } from '@tanstack/react-query';
import type {
  AttendanceReport,
  MembershipReport,
  ReportExport,
  ReportKind,
  RetentionReport,
  RevenueReport,
  TrainerReport,
} from '@shark/contracts';
import { formatDate, formatNumber } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../lib/api';
import { useBranchTimeZone, usePermission, useAdmin } from '../lib/store';
import { useOnline } from '../lib/realtime';
import { Page } from '../ui/shell';
import {
  Button,
  ErrorState,
  Label,
  PermissionState,
  SelectField,
  Skeleton,
  Tabs,
  Toolbar,
} from '../ui/console';
import { Modal } from '../ui/overlay';
import { ReportBoundary, reportShapeError } from './reports/shared';
import Revenue from './reports/Revenue';
import Membership from './reports/Membership';
import Attendance from './reports/Attendance';
import Trainer from './reports/Trainer';
import Retention from './reports/Retention';
import SalesReport from './reports/Sales';
import RoyaltyReportPanel from './reports/Royalty';
import SettlementReportPanel from './reports/Settlement';
import DownloadButtons from './reports/DownloadButtons';
import { useT } from '../lib/i18n';

/* ============================================================================
   Reports (PF-RPT-001…006).

   The shape of this screen is a deliberate refusal of the dashboard idiom. A
   wall of rounded KPI cards answers "how are we doing" — a question nobody
   actually opens a console to ask. The questions this module gets are
   "what did Koramangala take last month", "which coach has empty classes" and
   "who is about to leave", and every one of them is answered by a table with a
   period and a scope stated above it.

   So: one restrained strip of figures for orientation, a toolbar that makes
   the period and the branch obvious and changeable, a small trend where a
   direction matters, and the table as the evidence.

   Which report, which range and which branch all live in the URL, because a
   report is something people send each other.
   ========================================================================= */

/**
 * S06: 'sales' (lead funnel and sources) is read by its own component and
 * endpoints. S10: 'royalty' and 'settlement' too; both are monthly, so they
 * read the months the period's two days fall in.
 */
type Tab = ReportKind | 'sales' | 'royalty' | 'settlement';
const OWN_PANEL_TABS: ReadonlySet<Tab> = new Set(['sales', 'royalty', 'settlement']);

const TABS: Array<{ key: ReportKind; label: string }> = [
  { key: 'revenue', label: 'Revenue' },
  { key: 'membership', label: 'Membership' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'trainer', label: 'Coaches' },
  { key: 'retention', label: 'Retention' },
];

/** Presets, because almost every request is one of these four. */
const PRESETS = [
  { key: '7', label: 'Last 7 days', days: 7 },
  { key: '30', label: 'Last 30 days', days: 30 },
  { key: '90', label: 'Last 90 days', days: 90 },
  { key: '365', label: 'Last 12 months', days: 365 },
];

/**
 * The calendar day `atMs` falls on in `timeZone`, as YYYY-MM-DD. That day is
 * the UTC day or one either side of it, and three consecutive days never share
 * a day of the month, so the zone's day of the month (read through the one
 * formatting module) picks the right one.
 */
export const isoDayInZone = (atMs: number, timeZone: string): string => {
  const dayOfMonth = Number.parseInt(formatDate(atMs, timeZone, 'short'), 10);
  const utcDay = new Date(atMs).toISOString().slice(0, 10);
  return [0, -1, 1].map((days) => addCalendarDays(utcDay, days)).find((day) => Number(day.slice(8)) === dayOfMonth) ?? utcDay;
};

const addCalendarDays = (isoDay: string, days: number): string => {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export function reportRangeEndingAt(atMs: number, timeZone: string, days = 30): { from: string; to: string } {
  const to = isoDayInZone(atMs, timeZone);
  return { from: addCalendarDays(to, -(days - 1)), to };
}

export default function ReportsScreen() {
  const search = useSearch({ strict: false }) as {
    tab?: Tab;
    from?: string;
    to?: string;
    branchId?: string;
  };
  const navigate = useNavigate({ from: '/reports' });
  const canView = usePermission('report.view');
  const canExport = usePermission('report.export');
  const canSeeRoyalty = usePermission('royalty.view');
  const canSeeOwnRoyalty = usePermission('royalty.statement.own');
  const canSeeBilling = usePermission('billing.view');
  const timeZone = useBranchTimeZone();
  const online = useOnline();
  const branches = useAdmin((s) => s.branches);
  const [exported, setExported] = useState<ReportExport | null>(null);
  const [rangeClock] = useState(Date.now);

  const t = useT();
  const tab: Tab = search.tab ?? 'revenue';
  const branchId = search.branchId ?? '';
  const rangeTimeZone = branches.find((branch) => branch.id === branchId)?.timezone ?? timeZone;
  const fallback = reportRangeEndingAt(rangeClock, rangeTimeZone);
  const from = search.from ?? fallback.from;
  const to = search.to ?? fallback.to;

  const setSearch = (next: Partial<{ tab: Tab; from: string; to: string; branchId: string }>): void => {
    void navigate({
      search: (current: Record<string, unknown>) => {
        const merged = { ...current, tab, from, to, ...(branchId ? { branchId } : {}), ...next };
        // An empty branch means "everything I can see", which is the absence of
        // the parameter rather than a value.
        if (!merged.branchId) delete merged.branchId;
        return merged;
      },
      replace: true,
    });
  };

  const query = `from=${from}&to=${to}${branchId ? `&branchId=${encodeURIComponent(branchId)}` : ''}`;

  const report = useQuery({
    queryKey: ['reports', tab, from, to, branchId],
    queryFn: () => api<unknown>(`/admin/reports/${tab}?${query}`),
    enabled: canView && !OWN_PANEL_TABS.has(tab),
    // A report is a settled figure, not a ticker. Refetching it under the
    // reader while they are reading it is how two people end up quoting two
    // numbers from the same screen.
    staleTime: 60_000,
  });

  // Checked once, before anything dereferences it.
  const shapeError = report.data === undefined || OWN_PANEL_TABS.has(tab) ? null : reportShapeError(tab as ReportKind, report.data);
  const fromMonth = from.slice(0, 7);
  const toMonth = to.slice(0, 7);

  const runExport = useMutation({
    mutationFn: () =>
      api<ReportExport>('/admin/reports/export', {
        method: 'POST',
        body: { kind: tab, from, to, ...(branchId ? { branchId } : {}) },
      }),
    onSuccess: setExported,
  });

  if (!canView) {
    return (
      <Page title="Reports">
        <PermissionState what="Reports and analytics" />
      </Page>
    );
  }

  const applyPreset = (days: number): void => {
    setSearch(reportRangeEndingAt(rangeClock, rangeTimeZone, days));
  };

  return (
    <Page
      title="Reports"
      kicker={OWN_PANEL_TABS.has(tab) ? t(`reports.tabs.${tab as 'sales' | 'royalty' | 'settlement'}`) : TABS.find((t) => t.key === tab)?.label}
      actions={
        OWN_PANEL_TABS.has(tab) ? undefined : (
          <span className="inline-flex items-start gap-2">
            <Button
              variant="outline"
              disabled={!canExport || !online || !report.data}
              pending={runExport.isPending}
              pendingLabel="Preparing…"
              onClick={() => runExport.mutate()}
            >
              {canExport ? 'Export CSV' : 'Export not permitted'}
            </Button>
            {canExport ? (
              // S10: the same report as a workbook, from the same table model.
              <DownloadButtons
                request={{ kind: tab as ReportKind, from, to, ...(branchId ? { branchId } : {}) }}
                canExport
                disabled={!online || !report.data}
                formats={['xlsx']}
              />
            ) : null}
          </span>
        )
      }
    >
      <Tabs
        items={[
          ...TABS.map((t) => ({ key: t.key, label: t.label })),
          { key: 'sales', label: t('reports.tabs.sales') },
          ...(canSeeRoyalty || canSeeOwnRoyalty ? [{ key: 'royalty', label: t('reports.tabs.royalty') }] : []),
          ...(canSeeBilling ? [{ key: 'settlement', label: t('reports.tabs.settlement') }] : []),
        ]}
        active={tab}
        label="Reports"
        onChange={(key) => setSearch({ tab: key as Tab })}
      />

      <Toolbar>
        <Label>Period</Label>
        <input
          type="date"
          aria-label="From"
          className="sf-field !min-h-9 !w-auto !py-1.5 !text-[13px]"
          value={from}
          max={to}
          onChange={(e) => e.target.value && setSearch({ from: e.target.value })}
        />
        <span className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">to</span>
        <input
          type="date"
          aria-label="To"
          className="sf-field !min-h-9 !w-auto !py-1.5 !text-[13px]"
          value={to}
          min={from}
          onChange={(e) => e.target.value && setSearch({ to: e.target.value })}
        />
        {PRESETS.map((p) => (
          <Button key={p.key} variant="ghost" onClick={() => applyPreset(p.days)}>
            {p.label}
          </Button>
        ))}
        {/* No `flex-1` spacer before this: the toolbar wraps, and a growing
            spacer turns a wrap into a full-width break that reads as an
            accident rather than a second row of filters. */}
        <SelectField
          label="Branch"
          className="!flex-row !items-center !gap-2"
          value={branchId}
          onChange={(e) => setSearch({ branchId: e.target.value })}
          options={[
            { value: '', label: `All branches (${branches.length})` },
            ...branches.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
      </Toolbar>

      {tab === 'sales' ? (
        <SalesReport from={from} to={to} branchId={branchId} online={online} />
      ) : tab === 'royalty' ? (
        <RoyaltyReportPanel fromMonth={fromMonth} toMonth={toMonth} branchId={branchId} online={online} />
      ) : tab === 'settlement' ? (
        <SettlementReportPanel fromMonth={fromMonth} toMonth={toMonth} branchId={branchId} online={online} />
      ) : !online && !report.data ? (
        <ErrorState
          title="No connection"
          body="Reports are read from the server and nothing is cached on this machine."
          onRetry={() => void report.refetch()}
          error={report.error}
        />
      ) : report.isLoading && !report.data ? (
        <div className="flex flex-col gap-px bg-line">
          <Skeleton className="h-24" />
          <Skeleton className="h-32" />
          <Skeleton className="h-64" />
        </div>
      ) : report.error || !report.data ? (
        <ErrorState
          title="That report could not be read"
          // Never an empty report on a failed read: "no revenue this month" is
          // a far more damaging sentence than "this did not load".
          body={
            report.error instanceof OfflineError
              ? 'No connection. Nothing is shown rather than a report that might be wrong.'
              : report.error instanceof ApiError
                ? report.error.message
                : 'The server did not answer.'
          }
          onRetry={() => void report.refetch()}
          requestId={report.error instanceof ApiError ? report.error.requestId : undefined}
          error={report.error}
        />
      ) : shapeError ? (
        // The server answered, and what it sent is not this report. Say so
        // here rather than letting the body throw on a field it assumed: a
        // throw goes to the route boundary and takes the tabs, the period and
        // the branch with it, stranding the reader on a blank pane.
        <ErrorState
          title="That report did not arrive in a shape this console can read"
          body={`The server answered for ${TABS.find((t) => t.key === tab)?.label ?? tab}, but ${shapeError}. This usually means the console and the API are on different versions — reload to pick up the current one.`}
          onRetry={() => void report.refetch()}
          error={report.error}
        />
      ) : (
        <ReportBoundary
          // Keyed on what is being read, so changing tab or range clears a
          // failure instead of pinning the reader to it.
          key={`${tab}:${from}:${to}:${branchId}`}
          fallback={(message) => (
            <ErrorState
              title="That report could not be drawn"
              body={`The figures arrived but the console could not render them: ${message}. The other reports are unaffected.`}
              onRetry={() => void report.refetch()}
              error={report.error}
            />
          )}
        >
          {tab === 'revenue' ? (
            <Revenue data={report.data as RevenueReport} timeZone={timeZone} />
          ) : tab === 'membership' ? (
            <Membership data={report.data as MembershipReport} timeZone={timeZone} />
          ) : tab === 'attendance' ? (
            <Attendance data={report.data as AttendanceReport} timeZone={timeZone} />
          ) : tab === 'trainer' ? (
            <Trainer data={report.data as TrainerReport} timeZone={timeZone} />
          ) : (
            <Retention data={report.data as RetentionReport} timeZone={timeZone} />
          )}
        </ReportBoundary>
      )}

      {runExport.error ? (
        <p role="alert" className="border-t border-line bg-wash-chum px-3.5 py-2.5 text-[12px] text-foam-80">
          {runExport.error instanceof ApiError ? runExport.error.message : 'That export did not run.'}
        </p>
      ) : null}

      {exported ? (
        <Modal
          open
          onClose={() => setExported(null)}
          title="Export ready"
          kicker={`${formatNumber(exported.rows)} rows`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setExported(null)}>
                Close
              </Button>
              <Button
                variant="cta"
                onClick={() => {
                  // Built and revoked here rather than held on the page: the
                  // file is the whole filtered set and can be large.
                  const url = URL.createObjectURL(new Blob([exported.csv], { type: exported.contentType }));
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = exported.filename;
                  link.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Save {exported.filename}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 p-4">
            <p className="text-[13px] leading-relaxed text-foam-80">
              {formatNumber(exported.rows)} rows for {from} to {to}. This is the complete filtered set, not
              the page on screen.
            </p>
            <p className="text-[11px] leading-relaxed text-foam-45">
              This export is recorded in the audit log with the filters that produced it.
            </p>
            <pre className="max-h-48 overflow-auto border border-line bg-hull p-2.5 font-utility text-[11px] leading-relaxed">
              {exported.csv.split('\n').slice(0, 8).join('\n')}
              {exported.csv.split('\n').length > 8 ? '\n…' : ''}
            </pre>
          </div>
        </Modal>
      ) : null}
    </Page>
  );
}
