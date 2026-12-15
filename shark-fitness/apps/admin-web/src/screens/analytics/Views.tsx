import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  AnalyticsCohorts,
  AnalyticsDues,
  AnalyticsAgeingKey,
  AnalyticsLeads,
  AnalyticsMemberList,
  AnalyticsMembers,
  AnalyticsOverview,
  AnalyticsPeakHours,
  AnalyticsRevenue,
  AnalyticsStaff,
  AnalyticsStore,
  AnalyticsUtilisation,
  MemberListKind,
} from '@shark/contracts/analytics';
import { ApiError, api } from '../../lib/api';
import type { MessageKey } from '../../i18n/en';
import { useT, type T } from '../../lib/i18n';
import { usePermission } from '../../lib/store';
import { Button, EmptyState, ErrorState, Label, SelectField, Skeleton } from '../../ui/console';
import { ChildTable, Figures, MetaNotes, PlainTable, count, money, rate, scopeQuery, type Drill, type Scope } from './shared';

/* ============================================================================
   The analytics views, one per tab. Each takes what the server sent and draws
   it; nothing here adds up a figure the server did not, so a total on screen
   is the total in the export.
   ========================================================================= */

export function OverviewView({ data, onDrill }: { data: AnalyticsOverview; onDrill: Drill }) {
  const t = useT();
  const c = data.meta.currency;
  const f = data.figures;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          { label: t('analytics.figure.billed'), value: money(t, f.billedMinor, c) },
          { label: t('analytics.figure.collected'), value: money(t, f.collectedMinor, c) },
          { label: t('analytics.figure.newMembers'), value: count(f.newMembers) },
          { label: t('analytics.figure.renewals'), value: count(f.renewals) },
          { label: t('analytics.figure.wonBack'), value: count(f.wonBack) },
          { label: t('analytics.figure.churned'), value: count(f.churned) },
          { label: t('analytics.figure.visits'), value: count(f.visits) },
          { label: t('analytics.figure.leads'), value: count(f.leads) },
          { label: t('analytics.figure.leadsWon'), value: count(f.leadsWon) },
          { label: t('analytics.figure.overdue90'), value: money(t, f.overdue90Minor, c) },
          { label: t('analytics.figure.storeNet'), value: money(t, f.storeNetMinor, c) },
          { label: t('analytics.figure.tax'), value: money(t, f.taxMinor, c) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} />
      {data.meta.scope.level === 'branch' ? (
        <p className="text-[12px] text-foam-50">{t('analytics.noChildren')}</p>
      ) : (
        <ChildTable
          t={t}
          title={data.children[0]?.level === 'region' ? t('analytics.level.region') : t('analytics.level.branch')}
          rows={data.children}
          onDrill={onDrill}
          columns={[
            { label: t('analytics.figure.billed'), cell: (r) => money(t, r.figures.billedMinor, c) },
            { label: t('analytics.figure.collected'), cell: (r) => money(t, r.figures.collectedMinor, c) },
            { label: t('analytics.figure.newMembers'), cell: (r) => count(r.figures.newMembers) },
            { label: t('analytics.figure.churned'), cell: (r) => count(r.figures.churned) },
            { label: t('analytics.figure.visits'), cell: (r) => count(r.figures.visits) },
            { label: t('analytics.figure.leads'), cell: (r) => count(r.figures.leads) },
          ]}
        />
      )}
    </div>
  );
}

export function RevenueView({ data, onDrill }: { data: AnalyticsRevenue; onDrill: Drill }) {
  const t = useT();
  const c = data.meta.currency;
  const b = data.billed;
  const p = data.collected;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Label>{t('analytics.revenue.billedTitle')}</Label>
      <Figures
        items={[
          { label: t('analytics.revenue.invoices'), value: count(b.invoices) },
          { label: t('analytics.revenue.taxable'), value: money(t, b.taxableMinor, c) },
          { label: t('analytics.revenue.cgst'), value: money(t, b.cgstMinor, c) },
          { label: t('analytics.revenue.sgst'), value: money(t, b.sgstMinor, c) },
          { label: t('analytics.revenue.igst'), value: money(t, b.igstMinor, c) },
          { label: t('analytics.revenue.total'), value: money(t, b.totalMinor, c) },
        ]}
      />
      <Label>{t('analytics.revenue.collectedTitle')}</Label>
      <Figures
        items={[
          { label: t('analytics.revenue.payments'), value: count(p.payments) },
          { label: t('analytics.revenue.gross'), value: money(t, p.grossMinor, c) },
          { label: t('analytics.revenue.refunded'), value: money(t, p.refundedMinor, c) },
          { label: t('analytics.revenue.net'), value: money(t, p.netMinor, c) },
          { label: t('analytics.revenue.unpaid'), value: money(t, data.unpaidOfBilledMinor, c) },
          { label: t('analytics.revenue.creditNotes'), value: money(t, data.creditNotes.totalMinor, c) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.revenue.definition')} />
      <ChildTable
        t={t}
        title={t('analytics.tabs.revenue')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.revenue.taxable'), cell: (r) => money(t, r.billed.taxableMinor, c) },
          { label: t('analytics.revenue.gst'), cell: (r) => money(t, r.billed.taxMinor, c) },
          { label: t('analytics.revenue.total'), cell: (r) => money(t, r.billed.totalMinor, c) },
          { label: t('analytics.revenue.net'), cell: (r) => money(t, r.collected.netMinor, c) },
        ]}
      />
      <PlainTable
        title={t('analytics.revenue.byMonth')}
        headers={[t('analytics.revenue.month'), t('analytics.revenue.total'), t('analytics.revenue.gst'), t('analytics.revenue.net')]}
        rows={data.byMonth.map((m) => ({ key: m.month, cells: [m.month, money(t, m.billedMinor, c), money(t, m.taxMinor, c), money(t, m.collectedMinor, c)] }))}
      />
      <PlainTable
        title={t('analytics.revenue.byMethod')}
        headers={[t('analytics.revenue.method'), t('analytics.revenue.payments'), t('analytics.revenue.gross')]}
        rows={data.byMethod.map((m) => ({ key: m.method, cells: [m.method, count(m.payments), money(t, m.amountMinor, c)] }))}
      />
    </div>
  );
}

export function MembersView({ data, onDrill, from, to, scope }: { data: AnalyticsMembers; onDrill: Drill; from: string; to: string; scope: Scope }) {
  const t = useT();
  const [list, setList] = useState<MemberListKind | null>(null);
  const f = data.totals;
  const flows: Array<{ kind: MemberListKind; label: string; value: number }> = [
    { kind: 'new', label: t('analytics.figure.newMembers'), value: f.newMembers },
    { kind: 'renewed', label: t('analytics.figure.renewals'), value: f.renewals },
    { kind: 'won_back', label: t('analytics.figure.wonBack'), value: f.wonBack },
    { kind: 'churned', label: t('analytics.figure.churned'), value: f.churned },
  ];
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          ...flows.map((flow) => ({ label: flow.label, value: count(flow.value) })),
          { label: t('analytics.members.activeStart'), value: count(f.activeAtStart) },
          { label: t('analytics.members.churnRate'), value: rate(t, f.churnRateBp) },
        ]}
      />
      <div role="group" aria-label={t('analytics.members.show')} className="flex flex-wrap items-center gap-2">
        <Label>{t('analytics.members.show')}</Label>
        {flows.map((flow) => (
          <Button key={flow.kind} variant={list === flow.kind ? 'outline' : 'ghost'} disabled={flow.value === 0} aria-pressed={list === flow.kind} onClick={() => setList(flow.kind)}>
            {flow.label}
          </Button>
        ))}
      </div>
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.members.definition')} />
      {list ? <MemberList kind={list} from={from} to={to} scope={scope} /> : null}
      <ChildTable
        t={t}
        title={t('analytics.members.flowTitle')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.figure.newMembers'), cell: (r) => count(r.newMembers) },
          { label: t('analytics.figure.renewals'), cell: (r) => count(r.renewals) },
          { label: t('analytics.figure.wonBack'), cell: (r) => count(r.wonBack) },
          { label: t('analytics.figure.churned'), cell: (r) => count(r.churned) },
          { label: t('analytics.members.churnRate'), cell: (r) => rate(t, r.churnRateBp) },
        ]}
      />
    </div>
  );
}

/** The last level of the drill-down: the members behind a figure. */
function MemberList({ kind, from, to, scope }: { kind: MemberListKind; from: string; to: string; scope: Scope }) {
  const t = useT();
  const canView = usePermission('member.view');
  const query = useQuery({
    queryKey: ['analytics', 'members-list', kind, from, to, scope.regionId, scope.branchId],
    queryFn: () => api<AnalyticsMemberList>(`/admin/reports/analytics/members/list?${scopeQuery(from, to, scope)}&kind=${kind}`),
    enabled: canView,
  });
  if (!canView) return <p className="text-[12px] text-foam-50">{t('analytics.members.listNoPermission')}</p>;
  if (query.isLoading) return <Skeleton className="h-24" />;
  if (query.error || !query.data) {
    return <ErrorState title={t('analytics.error')} body={query.error instanceof ApiError ? query.error.message : t('analytics.errorBody')} onRetry={() => void query.refetch()} error={query.error} />;
  }
  const d = query.data;
  if (!d.items.length) return <p className="text-[12px] text-foam-50">{t('analytics.members.listEmpty')}</p>;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[11px] text-foam-45">{t('analytics.members.listCount', { shown: d.items.length, total: d.total })}</p>
      <PlainTable
        title={t('analytics.members.list')}
        first={5}
        headers={[t('analytics.members.memberNo'), t('analytics.name'), t('analytics.level.branch'), t('analytics.members.plan'), t('analytics.members.on')]}
        rows={d.items.map((i) => ({ key: `${i.memberId}:${i.membershipId}`, cells: [i.memberNo, i.name, i.branchName, i.productName, i.on] }))}
      />
    </div>
  );
}

export function CohortsView({ data }: { data: AnalyticsCohorts }) {
  const t = useT();
  const width = Math.max(0, ...data.cohorts.map((c) => c.points.length));
  if (!data.cohorts.some((c) => c.joined > 0)) return <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;
  return (
    <div className="flex flex-col gap-4 p-4">
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.cohorts.definition')} />
      <PlainTable
        title={t('analytics.cohorts.title')}
        first={1}
        headers={[t('analytics.cohorts.cohort'), t('analytics.cohorts.joined'), ...Array.from({ length: width }, (_, i) => t('analytics.cohorts.month', { offset: i }))]}
        rows={data.cohorts.map((c) => ({
          key: c.cohort,
          cells: [
            c.cohort,
            count(c.joined),
            ...Array.from({ length: width }, (_, i) => {
              const point = c.points[i];
              return point ? t('analytics.cohorts.cell', { rate: rate(t, point.retainedBp), retained: point.retained, joined: c.joined }) : '';
            }),
          ],
        }))}
      />
    </div>
  );
}

const WEEKDAYS = ['analytics.weekday.mon', 'analytics.weekday.tue', 'analytics.weekday.wed', 'analytics.weekday.thu', 'analytics.weekday.fri', 'analytics.weekday.sat', 'analytics.weekday.sun'] as const;
const pad = (hour: number): string => String(hour).padStart(2, '0');

/**
 * Seven rows of 24 hours. The chart is a grid of shaded cells whose every
 * cell names itself to a screen reader; the same figures are one press away
 * as a plain table, which is also what a keyboard user reads fastest.
 */
export function PeakHoursView({ data, onDrill }: { data: AnalyticsPeakHours; onDrill: Drill }) {
  const t = useT();
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(0, ...data.heatmap.flat());
  if (data.visits === 0) return <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          { label: t('analytics.figure.visits'), value: count(data.visits) },
          { label: t('analytics.peak.unique'), value: count(data.uniqueMembers) },
        ]}
      />
      {data.busiest ? (
        <p className="text-[13px]">{t('analytics.peak.busiest', { day: t(WEEKDAYS[data.busiest.weekday]!), hour: pad(data.busiest.hour), visits: data.busiest.visits })}</p>
      ) : null}
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.peak.definition')} />
      <div>
        <Button variant="ghost" onClick={() => setAsTable(!asTable)}>
          {asTable ? t('analytics.peak.showChart') : t('analytics.peak.showTable')}
        </Button>
      </div>
      {asTable ? (
        <PlainTable
          title={t('analytics.peak.title')}
          headers={[t('analytics.peak.day'), ...Array.from({ length: 24 }, (_, h) => pad(h))]}
          rows={data.heatmap.map((row, d) => ({ key: String(d), cells: [t(WEEKDAYS[d]!), ...row.map((n) => count(n))] }))}
        />
      ) : (
        <figure aria-label={t('analytics.peak.title')} className="overflow-x-auto">
          <figcaption className="mb-1 font-utility text-[10px] uppercase tracking-[0.12em] text-foam-50">{t('analytics.peak.title')}</figcaption>
          <div role="list" className="grid min-w-[560px] gap-px" style={{ gridTemplateColumns: '5.5rem repeat(24, minmax(0, 1fr))' }}>
            {data.heatmap.map((row, d) => [
              <span key={`d${d}`} className="text-[11px] text-foam-65">
                {t(WEEKDAYS[d]!)}
              </span>,
              ...row.map((visits, h) => (
                <span
                  key={`${d}-${h}`}
                  role="listitem"
                  aria-label={t('analytics.peak.cell', { day: t(WEEKDAYS[d]!), hour: pad(h), visits })}
                  title={t('analytics.peak.cell', { day: t(WEEKDAYS[d]!), hour: pad(h), visits })}
                  className="h-5 bg-sonar"
                  style={{ opacity: max ? 0.08 + (0.92 * visits) / max : 0.08 }}
                />
              )),
            ])}
          </div>
        </figure>
      )}
      <ChildTable
        t={t}
        title={t('analytics.figure.visits')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.figure.visits'), cell: (r) => count(r.visits) },
          { label: t('analytics.peak.unique'), cell: (r) => count(r.uniqueMembers) },
        ]}
      />
    </div>
  );
}

export function UtilisationView({ data, onDrill }: { data: AnalyticsUtilisation; onDrill: Drill }) {
  const t = useT();
  const c = data.classes;
  const p = data.pt;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Label>{t('analytics.util.classes')}</Label>
      <Figures
        items={[
          { label: t('analytics.util.sessions'), value: count(c.sessions) },
          { label: t('analytics.util.capacity'), value: count(c.capacity) },
          { label: t('analytics.util.booked'), value: count(c.booked) },
          { label: t('analytics.util.utilisation'), value: rate(t, c.utilisationBp) },
          { label: t('analytics.util.attendance'), value: rate(t, c.attendanceBp) },
          { label: t('analytics.util.noShows'), value: count(c.noShows) },
        ]}
      />
      <Label>{t('analytics.util.pt')}</Label>
      <Figures
        items={[
          { label: t('analytics.util.offered'), value: count(p.offeredSlots) },
          { label: t('analytics.util.booked'), value: count(p.booked) },
          { label: t('analytics.util.attended'), value: count(p.attended) },
          { label: t('analytics.util.utilisation'), value: rate(t, p.utilisationBp) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.util.definition')} />
      <ChildTable
        t={t}
        title={t('analytics.tabs.utilisation')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.util.classUtilisation'), cell: (r) => rate(t, r.classes.utilisationBp) },
          { label: t('analytics.util.ptUtilisation'), cell: (r) => rate(t, r.pt.utilisationBp) },
        ]}
      />
      <PlainTable
        title={t('analytics.util.classType')}
        headers={[t('analytics.util.classType'), t('analytics.util.sessions'), t('analytics.util.capacity'), t('analytics.util.booked'), t('analytics.util.utilisation')]}
        rows={data.byClassType.map((r) => ({ key: r.classTypeId, cells: [r.name, count(r.sessions), count(r.capacity), count(r.booked), rate(t, r.utilisationBp)] }))}
      />
      <PlainTable
        title={t('analytics.util.trainer')}
        headers={[t('analytics.util.trainer'), t('analytics.util.offered'), t('analytics.util.booked'), t('analytics.util.attended'), t('analytics.util.utilisation')]}
        rows={data.byTrainer.map((r) => ({ key: r.trainerId, cells: [r.name, count(r.offeredSlots), count(r.booked), count(r.attended), rate(t, r.utilisationBp)] }))}
      />
    </div>
  );
}

const STAGE_KEYS: Record<string, 'salesReport.stage.new' | 'salesReport.stage.contacted' | 'salesReport.stage.qualified' | 'salesReport.stage.trialBooked' | 'salesReport.stage.trialCompleted' | 'salesReport.stage.won'> = {
  new: 'salesReport.stage.new',
  contacted: 'salesReport.stage.contacted',
  qualified: 'salesReport.stage.qualified',
  trial_booked: 'salesReport.stage.trialBooked',
  trial_completed: 'salesReport.stage.trialCompleted',
  won: 'salesReport.stage.won',
};
const stageLabel = (t: T, stage: string): string => (Object.hasOwn(STAGE_KEYS, stage) ? t(STAGE_KEYS[stage]!) : stage);

export function LeadsView({ data, onDrill }: { data: AnalyticsLeads; onDrill: Drill }) {
  const t = useT();
  const f = data.totals;
  if (f.leads === 0) return <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          { label: t('analytics.figure.leads'), value: count(f.leads) },
          { label: t('analytics.leads.won'), value: count(f.won) },
          { label: t('analytics.leads.lost'), value: count(f.lost) },
          { label: t('analytics.leads.conversion'), value: rate(t, f.conversionBp) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.leads.definition')} />
      <PlainTable
        title={t('analytics.leads.title')}
        headers={[t('analytics.leads.stage'), t('analytics.leads.reached'), t('analytics.leads.step')]}
        rows={data.stages.map((stage, i) => ({ key: stage, cells: [stageLabel(t, stage), count(f.reached[i] ?? 0), rate(t, f.stepConversionBp[i] ?? null)] }))}
      />
      <PlainTable
        title={t('analytics.leads.source')}
        headers={[t('analytics.leads.source'), t('analytics.figure.leads'), t('analytics.leads.won'), t('analytics.leads.lost'), t('analytics.leads.conversion')]}
        rows={data.bySource.map((s) => ({ key: s.source, cells: [s.source, count(s.leads), count(s.won), count(s.lost), rate(t, s.conversionBp)] }))}
      />
      <ChildTable
        t={t}
        title={t('analytics.tabs.leads')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.figure.leads'), cell: (r) => count(r.leads) },
          { label: t('analytics.leads.won'), cell: (r) => count(r.won) },
          { label: t('analytics.leads.conversion'), cell: (r) => rate(t, r.conversionBp) },
        ]}
      />
    </div>
  );
}

export const STAFF_SORTS = ['sales', 'renewals', 'collected', 'store', 'leads_won', 'classes', 'pt', 'overrides', 'name'] as const;
export type StaffSort = (typeof STAFF_SORTS)[number];
const SORT_LABELS: Record<StaffSort, MessageKey> = {
  sales: 'analytics.staff.sales',
  renewals: 'analytics.staff.renewals',
  collected: 'analytics.staff.collected',
  store: 'analytics.staff.store',
  leads_won: 'analytics.staff.leadsWon',
  classes: 'analytics.staff.classes',
  pt: 'analytics.staff.pt',
  overrides: 'analytics.staff.overrides',
  name: 'analytics.name',
};

export function StaffView({ data, sort, onSort }: { data: AnalyticsStaff; sort: StaffSort; onSort: (sort: StaffSort) => void }) {
  const t = useT();
  const c = data.meta.currency;
  return (
    <div className="flex flex-col gap-4 p-4">
      <SelectField
        label={t('analytics.staff.sort')}
        className="!flex-row !items-center !gap-2"
        value={sort}
        onChange={(e) => onSort(e.target.value as StaffSort)}
        options={STAFF_SORTS.map((key) => ({ value: key, label: t(SORT_LABELS[key]) }))}
      />
      <MetaNotes t={t} meta={data.meta} />
      {data.rows.length === 0 ? (
        <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />
      ) : (
        <PlainTable
          title={t('analytics.staff.title')}
          first={2}
          headers={[
            t('analytics.name'), t('analytics.staff.role'), t('analytics.staff.sales'), t('analytics.staff.renewals'), t('analytics.staff.payments'), t('analytics.staff.collected'),
            t('analytics.staff.store'), t('analytics.staff.leadsWon'), t('analytics.staff.classes'), t('analytics.staff.pt'), t('analytics.staff.overrides'),
          ]}
          rows={data.rows.map((r) => ({
            key: r.staffId,
            cells: [r.name, r.role, count(r.sales), count(r.renewals), count(r.paymentsRecorded), money(t, r.collectedMinor, c), money(t, r.storeSalesMinor, c), count(r.leadsWon), count(r.classesLed), count(r.ptSessionsAttended), count(r.checkInOverrides)],
          }))}
        />
      )}
      <section aria-label={t('analytics.staff.notRecorded')}>
        <Label>{t('analytics.staff.notRecorded')}</Label>
        <ul className="list-disc pl-5 text-[12px] text-foam-65">
          {data.notRecorded.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

const BUCKET_LABELS: Record<AnalyticsAgeingKey, MessageKey> = {
  current: 'analytics.dues.bucket.current',
  d1_30: 'analytics.dues.bucket.d1to30',
  d31_60: 'analytics.dues.bucket.d31to60',
  d61_90: 'analytics.dues.bucket.d61to90',
  d90_plus: 'analytics.dues.bucket.d90plus',
};

export function DuesView({ data, onDrill }: { data: AnalyticsDues; onDrill: Drill }) {
  const t = useT();
  const c = data.meta.currency;
  const keys = data.buckets.map((b) => b.key);
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          ...keys.map((key) => ({ label: t(BUCKET_LABELS[key]), value: money(t, data.total.buckets[key].amountMinor, c), hint: t('analytics.dues.count', { count: data.total.buckets[key].count }) })),
          { label: t('analytics.dues.total'), value: money(t, data.total.total.amountMinor, c), hint: t('analytics.dues.count', { count: data.total.total.count }) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.dues.definition')} />
      <ChildTable
        t={t}
        title={t('analytics.dues.title')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[...keys.map((key) => ({ label: t(BUCKET_LABELS[key]), cell: (r: (typeof data.byChild)[number]) => money(t, r.buckets[key].amountMinor, c) })), { label: t('analytics.dues.total'), cell: (r) => money(t, r.total.amountMinor, c) }]}
      />
    </div>
  );
}

export function StoreView({ data, onDrill }: { data: AnalyticsStore; onDrill: Drill }) {
  const t = useT();
  const c = data.meta.currency;
  const s = data.totals;
  if (s.orders === 0 && s.returns === 0) return <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Figures
        items={[
          { label: t('analytics.store.orders'), value: count(s.orders) },
          { label: t('analytics.store.units'), value: count(s.units) },
          { label: t('analytics.store.gross'), value: money(t, s.grossMinor, c) },
          { label: t('analytics.store.returned'), value: money(t, s.returnedMinor, c) },
          { label: t('analytics.store.net'), value: money(t, s.netMinor, c) },
          { label: t('analytics.store.margin'), value: s.marginBp === null && s.netMinor === null ? t('analytics.withheld') : rate(t, s.marginBp) },
        ]}
      />
      <MetaNotes t={t} meta={data.meta} definition={t('analytics.store.definition')} />
      <ChildTable
        t={t}
        title={t('analytics.store.title')}
        rows={data.byChild}
        onDrill={onDrill}
        columns={[
          { label: t('analytics.store.orders'), cell: (r) => count(r.orders) },
          { label: t('analytics.store.net'), cell: (r) => money(t, r.netMinor, c) },
        ]}
      />
      <PlainTable
        title={t('analytics.store.product')}
        headers={[t('analytics.store.product'), t('analytics.store.units'), t('analytics.store.gross'), t('analytics.store.returned'), t('analytics.store.cost'), t('analytics.store.margin')]}
        rows={data.byProduct.map((p) => ({ key: p.productId, cells: [p.name, count(p.units), money(t, p.grossMinor, c), money(t, p.returnedMinor, c), money(t, p.costMinor, c), rate(t, p.marginBp)] }))}
      />
    </div>
  );
}
