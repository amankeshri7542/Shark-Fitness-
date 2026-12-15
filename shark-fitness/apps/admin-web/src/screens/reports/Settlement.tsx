import { useQuery } from '@tanstack/react-query';
import type { SettlementNetReport, SettlementNetRowView } from '@shark/contracts';
import { formatMoney } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../../lib/api';
import { moduleLabel, useT } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import {
  Chip,
  EmptyState,
  ErrorState,
  Label,
  PermissionState,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TH,
  THead,
  TR,
  Toolbar,
} from '../../ui/console';
import DownloadButtons from './DownloadButtons';

/* ============================================================================
   Reports → Settlement (S10): what branches owe each other for members who
   trained away from home, netted for each pair of branches and month.

   A ledger, not a payment: nothing moves money. A pair where either branch is
   franchised is flagged, because that money crosses a company line and is the
   one someone will actually invoice. Netting is the server's
   (netSettlementPairs in the domain); this screen shows both directions and
   the net so the arithmetic can be checked by eye.
   ========================================================================= */

export default function SettlementReportPanel({ fromMonth, toMonth, branchId, online }: { fromMonth: string; toMonth: string; branchId: string; online: boolean }) {
  const t = useT();
  const canView = usePermission('report.view');
  const canSeeBilling = usePermission('billing.view');
  const allowed = canView && canSeeBilling;
  const query = `fromMonth=${fromMonth}&toMonth=${toMonth}${branchId ? `&branchId=${encodeURIComponent(branchId)}` : ''}`;
  const report = useQuery({
    queryKey: ['reports', 'settlement', fromMonth, toMonth, branchId],
    queryFn: () => api<SettlementNetReport>(`/admin/reports/settlement?${query}`),
    enabled: allowed,
    staleTime: 60_000,
  });

  if (!allowed) return <PermissionState what={t('settlementReport.noPermission')} />;
  if (isNotLicensed(report.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
      </div>
    );
  }
  if (report.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('settlementReport.loading')} className="flex flex-col gap-px bg-line">
        <Skeleton className="h-16" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (report.error || !report.data) {
    if (report.error instanceof ApiError && report.error.status === 403) return <PermissionState what={t('settlementReport.noPermission')} />;
    return (
      <ErrorState
        title={t('settlementReport.error')}
        body={
          report.error instanceof OfflineError || report.error instanceof ApiError ? report.error.message : t('franchise.error.body')
        }
        onRetry={() => void report.refetch()}
        {...(report.error instanceof ApiError ? { requestId: report.error.requestId } : {})}
        error={report.error}
      />
    );
  }

  const data = report.data;
  return (
    <>
      <Toolbar>
        <span className="text-[12px] text-foam-65">{t('settlementReport.period', { from: data.fromMonth, to: data.toMonth })}</span>
        <span className="ml-auto">
          <DownloadButtons
            request={{ kind: 'settlement', fromMonth, toMonth, ...(branchId ? { branchId } : {}) }}
            canExport={data.canExport}
            disabled={!online || data.rows.length === 0}
          />
        </span>
      </Toolbar>
      {data.mode === 'off' ? (
        <p role="note" className="border-b border-line px-3.5 py-2.5 text-[12px] text-foam-65">
          {t('settlementReport.off')}
        </p>
      ) : null}
      {data.rows.length === 0 ? (
        <EmptyState title={t('settlementReport.empty.title')} body={t('settlementReport.empty.body')} />
      ) : (
        <TableScroll>
          <Table label={t('settlementReport.table.label')}>
            <THead>
              <TH>{t('settlementReport.col.month')}</TH>
              <TH>{t('settlementReport.col.pair')}</TH>
              <TH numeric>{t('settlementReport.col.aOwesB')}</TH>
              <TH numeric>{t('settlementReport.col.bOwesA')}</TH>
              <TH>{t('settlementReport.col.net')}</TH>
            </THead>
            <tbody>
              {data.rows.map((row) => (
                <SettlementRow key={`${row.month}:${row.branchA.id}:${row.branchB.id}`} row={row} currency={data.currency} />
              ))}
            </tbody>
          </Table>
        </TableScroll>
      )}
    </>
  );
}

function SettlementRow({ row, currency }: { row: SettlementNetRowView; currency: string }) {
  const t = useT();
  const nameOf = (id: string | null): string => (id === row.branchA.id ? row.branchA.name : id === row.branchB.id ? row.branchB.name : '');
  return (
    <TR>
      <TD>{row.month}</TD>
      <TD>
        <span className="block">{t('settlementReport.pair', { a: row.branchA.name, b: row.branchB.name })}</span>
        {row.involvesFranchise ? <Chip tone="accent">{t('settlementReport.franchise')}</Chip> : null}
      </TD>
      <TD numeric>
        <span className="block">{formatMoney(row.aOwesBMinor, currency)}</span>
        <span className="block text-[11px] text-foam-45">{t('settlementReport.visits', { count: row.aVisitsAtB })}</span>
      </TD>
      <TD numeric>
        <span className="block">{formatMoney(row.bOwesAMinor, currency)}</span>
        <span className="block text-[11px] text-foam-45">{t('settlementReport.visits', { count: row.bVisitsAtA })}</span>
      </TD>
      <TD>
        {row.netPayerBranchId ? (
          <>
            <span className="block">{formatMoney(row.netMinor, currency)}</span>
            <span className="block text-[11px] text-foam-65">
              {t('settlementReport.netLine', { payer: nameOf(row.netPayerBranchId), payee: nameOf(row.netPayeeBranchId) })}
            </span>
          </>
        ) : (
          t('settlementReport.even')
        )}
      </TD>
    </TR>
  );
}
