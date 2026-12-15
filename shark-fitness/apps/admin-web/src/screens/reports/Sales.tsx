import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { formatBasisPoints, formatNumber } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import { Button, EmptyState, ErrorState, Label, PermissionState, Skeleton, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';
import { Modal } from '../../ui/overlay';

/* ============================================================================
   Reports → Sales (S06): the lead funnel and where leads come from.

   The cohort is the leads created in the period, followed to where they stand
   now (services/sales-reports.ts). Rates are basis points from the server and
   a dash where there is nothing to divide by: "0%" for a branch with no closed
   leads would be a claim, not a figure.
   ========================================================================= */

interface Totals {
  leads: number;
  open: number;
  trials: number;
  won: number;
  lost: number;
  winRateBp: number | null;
  conversionBp: number | null;
  medianDaysToWon: number | null;
}

interface Meta {
  scopeNote: string;
  canExport: boolean;
}

export interface FunnelReport {
  meta: Meta;
  totals: Totals;
  funnel: Array<{ stage: string; reached: number; conversionFromPreviousBp: number | null; conversionFromStartBp: number | null }>;
  byBranch: Array<{ branchId: string; branchName: string; reached: number[] } & Totals>;
}

interface SourceRow {
  leads: number;
  trials: number;
  won: number;
  conversionBp: number | null;
}

export interface SourcesReport {
  meta: Meta;
  totals: Totals;
  bySource: Array<{ source: string } & SourceRow>;
  byUtm: Array<{ utmSource: string | null; utmMedium: string | null; utmCampaign: string | null } & SourceRow>;
  byCampaign: Array<{ code: string; campaignId: string | null; campaignName: string | null } & SourceRow>;
}

interface SalesExport {
  filename: string;
  contentType: string;
  rows: number;
  csv: string;
}

// Funnel stages from the API (snake_case) to catalogue keys (camelCase).
const FUNNEL_STAGES = {
  new: 'salesReport.stage.new',
  contacted: 'salesReport.stage.contacted',
  qualified: 'salesReport.stage.qualified',
  trial_booked: 'salesReport.stage.trialBooked',
  trial_completed: 'salesReport.stage.trialCompleted',
  won: 'salesReport.stage.won',
} as const;

const rate = (t: T, bp: number | null): string => (bp === null ? t('salesReport.none') : formatBasisPoints(bp));
const stageLabel = (t: T, stage: string): string =>
  Object.hasOwn(FUNNEL_STAGES, stage) ? t(FUNNEL_STAGES[stage as keyof typeof FUNNEL_STAGES]) : stage;
const dash = (t: T, value: string | null): string => (value && value.length ? value : t('salesReport.none'));

export default function SalesReport({ from, to, branchId, online }: { from: string; to: string; branchId: string; online: boolean }) {
  const t = useT();
  const canView = usePermission('report.view');
  const canExport = usePermission('report.export');
  const [exported, setExported] = useState<SalesExport | null>(null);
  const query = `from=${from}&to=${to}${branchId ? `&branchId=${encodeURIComponent(branchId)}` : ''}`;
  const funnel = useQuery({
    queryKey: ['reports', 'sales', 'funnel', from, to, branchId],
    queryFn: () => api<FunnelReport>(`/admin/reports/leads/funnel?${query}`),
    enabled: canView,
    staleTime: 60_000,
  });
  const sources = useQuery({
    queryKey: ['reports', 'sales', 'sources', from, to, branchId],
    queryFn: () => api<SourcesReport>(`/admin/reports/leads/sources?${query}`),
    enabled: canView,
    staleTime: 60_000,
  });
  const runExport = useMutation({
    mutationFn: (kind: 'funnel' | 'sources') =>
      api<SalesExport>('/admin/reports/leads/export', { method: 'POST', body: { kind, from, to, ...(branchId ? { branchId } : {}) } }),
    onSuccess: setExported,
  });

  if (!canView) return <PermissionState what={t('salesReport.noPermission')} />;
  const error = funnel.error ?? sources.error;
  if (isNotLicensed(error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
      </div>
    );
  }
  if (funnel.isLoading || sources.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('salesReport.loading')} className="flex flex-col gap-px bg-line">
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (error || !funnel.data || !sources.data) {
    return (
      <ErrorState
        title={t('salesReport.error')}
        body={error instanceof OfflineError ? t('campaigns.offline') : error instanceof ApiError ? error.message : t('campaigns.errorBody')}
        onRetry={() => {
          void funnel.refetch();
          void sources.refetch();
        }}
        {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
        error={funnel.error}
      />
    );
  }

  const f = funnel.data;
  const s = sources.data;
  const totals = f.totals;
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[12px] text-foam-65">{t('salesReport.cohort', { from, to, scope: f.meta.scopeNote })}</p>
        <Button variant="outline" disabled={!canExport || !online} pending={runExport.isPending && runExport.variables === 'funnel'} pendingLabel={t('salesReport.exporting')} onClick={() => runExport.mutate('funnel')}>
          {canExport ? t('salesReport.exportFunnel') : t('salesReport.exportNotPermitted')}
        </Button>
        <Button variant="outline" disabled={!canExport || !online} pending={runExport.isPending && runExport.variables === 'sources'} pendingLabel={t('salesReport.exporting')} onClick={() => runExport.mutate('sources')}>
          {canExport ? t('salesReport.exportSources') : t('salesReport.exportNotPermitted')}
        </Button>
      </div>
      {runExport.error ? (
        <p role="alert" className="text-[12px] text-chum">
          {runExport.error instanceof ApiError ? runExport.error.message : t('salesReport.exportFailed')}
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-6">
        {[
          [t('salesReport.leads'), formatNumber(totals.leads)],
          [t('salesReport.trials'), formatNumber(totals.trials)],
          [t('salesReport.won'), formatNumber(totals.won)],
          [t('salesReport.winRate'), rate(t, totals.winRateBp)],
          [t('salesReport.conversion'), rate(t, totals.conversionBp)],
          [t('salesReport.medianDays'), totals.medianDaysToWon === null ? t('salesReport.none') : t('salesReport.days', { days: totals.medianDaysToWon })],
        ].map(([label, value]) => (
          <div key={label} className="bg-panel p-3">
            <dt className="text-[11px] text-foam-50">{label}</dt>
            <dd className="text-[18px]">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[11px] text-foam-45">{t('salesReport.winRateHint')}</p>

      {totals.leads === 0 ? (
        <EmptyState title={t('salesReport.empty.title')} body={t('salesReport.empty.body')} />
      ) : (
        <>
          <section aria-label={t('salesReport.funnel.title')}>
            <Label>{t('salesReport.funnel.title')}</Label>
            <TableScroll>
              <Table label={t('salesReport.funnel.title')}>
                <THead>
                  <TR>
                    <TH>{t('salesReport.funnel.stage')}</TH>
                    <TH numeric>{t('salesReport.funnel.reached')}</TH>
                    <TH numeric>{t('salesReport.funnel.fromPrevious')}</TH>
                    <TH numeric>{t('salesReport.funnel.fromStart')}</TH>
                  </TR>
                </THead>
                <tbody>
                  {f.funnel.map((row) => (
                    <TR key={row.stage}>
                      <TD>{stageLabel(t, row.stage)}</TD>
                      <TD numeric>{formatNumber(row.reached)}</TD>
                      <TD numeric>{rate(t, row.conversionFromPreviousBp)}</TD>
                      <TD numeric>{rate(t, row.conversionFromStartBp)}</TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </TableScroll>
          </section>

          {f.byBranch.length > 1 ? (
            <section aria-label={t('salesReport.branches.title')}>
              <Label>{t('salesReport.branches.title')}</Label>
              <TableScroll>
                <Table label={t('salesReport.branches.title')}>
                  <THead>
                    <TR>
                      <TH>{t('salesReport.branch')}</TH>
                      <TH numeric>{t('salesReport.leads')}</TH>
                      <TH numeric>{t('salesReport.trials')}</TH>
                      <TH numeric>{t('salesReport.won')}</TH>
                      <TH numeric>{t('salesReport.winRate')}</TH>
                      <TH numeric>{t('salesReport.medianDays')}</TH>
                    </TR>
                  </THead>
                  <tbody>
                    {f.byBranch.map((b) => (
                      <TR key={b.branchId}>
                        <TD>{b.branchName}</TD>
                        <TD numeric>{formatNumber(b.leads)}</TD>
                        <TD numeric>{formatNumber(b.trials)}</TD>
                        <TD numeric>{formatNumber(b.won)}</TD>
                        <TD numeric>{rate(t, b.winRateBp)}</TD>
                        <TD numeric>{b.medianDaysToWon === null ? t('salesReport.none') : t('salesReport.days', { days: b.medianDaysToWon })}</TD>
                      </TR>
                    ))}
                  </tbody>
                </Table>
              </TableScroll>
            </section>
          ) : null}

          <SourceTable
            title={t('salesReport.sources.title')}
            first={[t('salesReport.source')]}
            rows={s.bySource.map((r) => ({ key: r.source, cells: [r.source], ...r }))}
          />
          {s.byUtm.length ? (
            <SourceTable
              title={t('salesReport.utm.title')}
              first={[t('salesReport.utm.source'), t('salesReport.utm.medium'), t('salesReport.utm.campaign')]}
              rows={s.byUtm.map((r) => ({
                key: JSON.stringify([r.utmSource, r.utmMedium, r.utmCampaign]),
                cells: [dash(t, r.utmSource), dash(t, r.utmMedium), dash(t, r.utmCampaign)],
                ...r,
              }))}
            />
          ) : null}
          {s.byCampaign.length ? (
            <SourceTable
              title={t('salesReport.campaigns.title')}
              first={[t('salesReport.campaign.code'), t('salesReport.campaign.name')]}
              rows={s.byCampaign.map((r) => ({ key: r.code, cells: [r.code, r.campaignName ?? t('salesReport.campaign.noRecord')], ...r }))}
            />
          ) : null}
        </>
      )}

      {exported ? (
        <Modal
          open
          onClose={() => setExported(null)}
          title={t('salesReport.exportReady')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setExported(null)}>
                {t('salesReport.close')}
              </Button>
              <Button
                variant="cta"
                onClick={() => {
                  const url = URL.createObjectURL(new Blob([exported.csv], { type: exported.contentType }));
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = exported.filename;
                  link.click();
                  URL.revokeObjectURL(url);
                }}
              >
                {t('salesReport.save', { filename: exported.filename })}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 p-4">
            <p className="text-[13px] leading-relaxed text-foam-80">{t('salesReport.exportRows', { rows: exported.rows, from, to })}</p>
            <pre className="max-h-48 overflow-auto border border-line bg-hull p-2.5 font-utility text-[11px] leading-relaxed">
              {exported.csv.split('\n').slice(0, 8).join('\n')}
            </pre>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function SourceTable({ title, first, rows }: { title: string; first: string[]; rows: Array<{ key: string; cells: string[] } & SourceRow> }) {
  const t = useT();
  return (
    <section aria-label={title}>
      <Label>{title}</Label>
      <TableScroll>
        <Table label={title}>
          <THead>
            <TR>
              {first.map((h) => (
                <TH key={h}>{h}</TH>
              ))}
              <TH numeric>{t('salesReport.leads')}</TH>
              <TH numeric>{t('salesReport.trials')}</TH>
              <TH numeric>{t('salesReport.won')}</TH>
              <TH numeric>{t('salesReport.conversion')}</TH>
            </TR>
          </THead>
          <tbody>
            {rows.map((r) => (
              <TR key={r.key}>
                {r.cells.map((cell, i) => (
                  <TD key={i}>{cell}</TD>
                ))}
                <TD numeric>{formatNumber(r.leads)}</TD>
                <TD numeric>{formatNumber(r.trials)}</TD>
                <TD numeric>{formatNumber(r.won)}</TD>
                <TD numeric>{rate(t, r.conversionBp)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      </TableScroll>
    </section>
  );
}
