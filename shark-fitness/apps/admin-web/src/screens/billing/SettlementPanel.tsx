import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SettlementReport } from '@shark/contracts';
import { monthsBetween, settlementMonth } from '@shark/domain';
import { formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useAdmin, useBranchTimeZone, usePermission } from '../../lib/store';
import { EmptyState, ErrorState, Field, Label, Panel, SelectField, Skeleton, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';
import { NotLicensedLine } from '../members/MembershipActions';

/* ============================================================================
   Branch settlement (S04 round 2).

   When a member is let in at a branch other than their home branch under a
   plan rule that allows it, the home branch owes the visited branch the
   owner's per-visit rate. This is a ledger for the owner, not a payment: no
   money moves. It needs `report.view` as well as `billing.view`, so reception
   (billing without reports) does not see branch-to-branch money. The amount
   of each visit was fixed when it happened; the month is the visited
   branch's own month.
   ========================================================================= */

export const SETTLEMENT_KEY = ['billing-settlements'] as const;

/** The server's own bound on a report (SETTLEMENT_REPORT_MAX_MONTHS). */
export const SETTLEMENT_MAX_MONTHS = 24;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The first thing wrong with a range, in words, or null. */
export function rangeProblem(t: T, fromMonth: string, toMonth: string): string | null {
  if (!MONTH.test(fromMonth) || !MONTH.test(toMonth)) return t('billing.settlement.problem.month');
  const months = monthsBetween(fromMonth, toMonth).length;
  if (months === 0) return t('billing.settlement.problem.order');
  if (months > SETTLEMENT_MAX_MONTHS) return t('billing.settlement.problem.tooLong', { max: SETTLEMENT_MAX_MONTHS });
  return null;
}

export function SettlementPanel() {
  const t = useT();
  const canBilling = usePermission('billing.view');
  const canReports = usePermission('report.view');
  const modules = useAdmin((s) => s.viewer?.modules);
  const title = t('billing.settlement.title');

  if (modules && !modules.includes('billing')) {
    return (
      <Panel title={title} className="border-b border-line">
        <NotLicensedLine />
      </Panel>
    );
  }
  if (!canBilling || !canReports) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col items-start gap-2 p-3.5">
          <Label>{t('billing.settlement.noPermission.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('billing.settlement.noPermission.body')}</p>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title={title} className="border-b border-line">
      <SettlementReportView />
    </Panel>
  );
}

function SettlementReportView() {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const branches = useAdmin((s) => s.branches);
  const [thisMonth] = useState(() => settlementMonth(Date.now(), timeZone));
  const [fromMonth, setFromMonth] = useState(thisMonth);
  const [toMonth, setToMonth] = useState(thisMonth);
  const [branchId, setBranchId] = useState('');
  const problem = rangeProblem(t, fromMonth, toMonth);

  const query = useQuery({
    queryKey: [...SETTLEMENT_KEY, fromMonth, toMonth, branchId],
    queryFn: () => {
      const params = new URLSearchParams({ fromMonth, toMonth, ...(branchId ? { branchId } : {}) });
      return api<SettlementReport>(`/admin/billing/settlements?${params}`);
    },
    enabled: problem === null,
  });

  return (
    <div className="flex flex-col">
      <p className="max-w-[80ch] px-3.5 py-2 text-[12px] leading-relaxed text-foam-65">{t('billing.settlement.intro')}</p>
      <div className="grid grid-cols-1 gap-3 border-b border-line px-3.5 pb-3 sm:grid-cols-3">
        <Field label={t('billing.settlement.from')} type="month" value={fromMonth} onChange={(e) => setFromMonth(e.target.value)} />
        <Field label={t('billing.settlement.to')} type="month" value={toMonth} onChange={(e) => setToMonth(e.target.value)} />
        <SelectField
          label={t('billing.settlement.branch')}
          value={branchId}
          onChange={(e) => setBranchId(e.target.value)}
          options={[{ value: '', label: t('billing.settlement.allBranches') }, ...branches.map((branch) => ({ value: branch.id, label: branch.name }))]}
        />
      </div>
      {problem ? (
        <p role="alert" className="px-3.5 py-2.5 text-[12px] text-chum">
          {problem}
        </p>
      ) : query.isLoading ? (
        <div className="flex flex-col gap-2 p-3.5" aria-busy="true" aria-label={t('billing.settlement.loading')}>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      ) : query.error || !query.data ? (
        isNotLicensed(query.error) ? (
          <NotLicensedLine />
        ) : (
          <ErrorState
            title={t('billing.settlement.error.title')}
            body={query.error instanceof ApiError ? query.error.message : t('billing.settlement.error.body')}
            {...(query.error instanceof ApiError ? { requestId: query.error.requestId } : {})}
            onRetry={() => void query.refetch()}
            error={query.error}
          />
        )
      ) : (
        <ReportTables report={query.data} />
      )}
    </div>
  );
}

function ReportTables({ report }: { report: SettlementReport }) {
  const t = useT();
  const money = (minor: number): string => formatMoney(minor, report.currency, { dropZeroDecimals: true });
  const rateLine =
    report.settings.mode === 'per_visit'
      ? t('billing.settlement.rate', { amount: money(report.settings.perVisitMinor) })
      : t('billing.settlement.off');

  if (report.pairs.length === 0) {
    return (
      <>
        <p className="px-3.5 pt-2.5 text-[12px] text-foam-65">{rateLine}</p>
        <EmptyState
          title={t('billing.settlement.empty.title')}
          body={report.settings.mode === 'off' ? t('billing.settlement.empty.off') : t('billing.settlement.empty.body')}
        />
      </>
    );
  }
  return (
    <>
      <p className="px-3.5 py-2 text-[12px] text-foam-65">{rateLine}</p>
      <TableScroll>
        <Table label={t('billing.settlement.table.label')}>
          <THead>
            <TH>{t('billing.settlement.table.owing')}</TH>
            <TH>{t('billing.settlement.table.owed')}</TH>
            <TH numeric>{t('billing.settlement.table.visits')}</TH>
            <TH numeric>{t('billing.settlement.table.amount')}</TH>
          </THead>
          <tbody>
            {report.pairs.map((pair) => (
              <TR key={`${pair.owingBranchId}:${pair.owedBranchId}`}>
                <TD>{pair.owingBranchName}</TD>
                <TD>{pair.owedBranchName}</TD>
                <TD numeric>{pair.visits}</TD>
                <TD numeric>{money(pair.amountMinor)}</TD>
              </TR>
            ))}
            <TR>
              <TD>
                <span className="font-display text-[13px]">{t('billing.settlement.table.total')}</span>
              </TD>
              <TD>{null}</TD>
              <TD numeric>
                <span className="font-display text-[13px]">{report.total.visits}</span>
              </TD>
              <TD numeric>
                <span className="font-display text-[13px]">{money(report.total.amountMinor)}</span>
              </TD>
            </TR>
          </tbody>
        </Table>
      </TableScroll>
      {report.fromMonth !== report.toMonth ? (
        <TableScroll>
          <Table label={t('billing.settlement.byMonth.label')}>
            <THead>
              <TH>{t('billing.settlement.byMonth.month')}</TH>
              <TH>{t('billing.settlement.table.owing')}</TH>
              <TH>{t('billing.settlement.table.owed')}</TH>
              <TH numeric>{t('billing.settlement.table.visits')}</TH>
              <TH numeric>{t('billing.settlement.table.amount')}</TH>
            </THead>
            <tbody>
              {report.rows.map((row) => (
                <TR key={`${row.month}:${row.owingBranchId}:${row.owedBranchId}`}>
                  <TD>{row.month}</TD>
                  <TD>{row.owingBranchName}</TD>
                  <TD>{row.owedBranchName}</TD>
                  <TD numeric>{row.visits}</TD>
                  <TD numeric>{money(row.amountMinor)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </TableScroll>
      ) : null}
      <p className="px-3.5 py-2 text-[11px] text-foam-45">{t('billing.settlement.footnote')}</p>
    </>
  );
}
