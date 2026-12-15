import { useQuery } from '@tanstack/react-query';
import type { AgeingBucketKey, AgeingCell, DuesAgeingReport } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type MessageKey } from '../../lib/i18n';
import { EmptyState, ErrorState, Label, Panel, Skeleton, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';

/* ============================================================================
   Dues by age (S04).

   Every unpaid balance, by how many days it is past due: not yet due, 1–30,
   31–60, 61–90 and over 90. A branch counts the days from its own local date,
   so its row says which date that was. The server decides scope: a branch
   manager gets their branches, the owner every branch, and the total row is
   only shown when there is more than one branch to add up.

   The bucket edges are fixed in the product (`AGEING_BUCKETS`), not a setting;
   the labels here name the same edges the report states.
   ========================================================================= */

export const AGEING_KEY = ['billing-ageing'] as const;

const BUCKET_LABEL: Record<AgeingBucketKey, MessageKey> = {
  current: 'billing.ageing.bucket.current',
  d1_30: 'billing.ageing.bucket.days1To30',
  d31_60: 'billing.ageing.bucket.days31To60',
  d61_90: 'billing.ageing.bucket.days61To90',
  d90_plus: 'billing.ageing.bucket.over90',
};

function Amount({ cell, currency, strong = false }: { cell: AgeingCell | undefined; currency: string; strong?: boolean }) {
  const t = useT();
  const value = cell ?? { count: 0, amountMinor: 0 };
  return (
    <>
      <span className={strong ? 'block font-display text-[13px]' : 'block text-[13px]'}>
        {formatMoney(value.amountMinor, currency, { dropZeroDecimals: true })}
      </span>
      <span className="block text-[11px] text-foam-45">{t('billing.ageing.invoices', { count: value.count })}</span>
    </>
  );
}

export function AgeingPanel({ canView }: { canView: boolean }) {
  const t = useT();
  const query = useQuery({
    queryKey: AGEING_KEY,
    queryFn: () => api<DuesAgeingReport>('/admin/billing/ageing'),
    enabled: canView,
  });
  const title = t('billing.ageing.title');

  if (!canView) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col items-start gap-2 p-3.5">
          <Label>{t('billing.ageing.noPermission.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('billing.ageing.noPermission.body')}</p>
        </div>
      </Panel>
    );
  }
  if (query.isLoading) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col gap-2 p-3.5" aria-busy="true" aria-label={t('billing.ageing.loading')}>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      </Panel>
    );
  }
  if (query.error || !query.data) {
    const error = query.error;
    return (
      <Panel title={title} className="border-b border-line">
        <ErrorState
          title={t('billing.ageing.error.title')}
          body={error instanceof ApiError ? error.message : t('billing.ageing.error.body')}
          {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
          onRetry={() => void query.refetch()}
          error={query.error}
        />
      </Panel>
    );
  }

  const report = query.data;
  if (report.total.total.count === 0) {
    return (
      <Panel title={title} className="border-b border-line">
        <EmptyState title={t('billing.ageing.empty.title')} body={t('billing.ageing.empty.body')} />
      </Panel>
    );
  }

  const keys = report.buckets.map((bucket) => bucket.key);
  return (
    <Panel title={title} className="border-b border-line">
      <p className="px-3.5 py-2 text-[12px] leading-relaxed text-foam-65">{t('billing.ageing.intro')}</p>
      <TableScroll>
        <Table label={t('billing.ageing.table.label')}>
          <THead>
            <TH>{t('billing.ageing.table.branch')}</TH>
            {keys.map((key) => (
              <TH key={key} numeric>
                {t(BUCKET_LABEL[key])}
              </TH>
            ))}
            <TH numeric>{t('billing.ageing.table.total')}</TH>
          </THead>
          <tbody>
            {report.branches.map((row) => (
              <TR key={row.branchId}>
                <TD>
                  <span className="block text-[13px]">{row.branchName}</span>
                  <span className="block text-[11px] text-foam-45">{t('billing.ageing.asOf', { date: formatCalendarDate(row.asOf) })}</span>
                </TD>
                {keys.map((key) => (
                  <TD key={key} numeric>
                    <Amount cell={row.buckets[key]} currency={report.currency} />
                  </TD>
                ))}
                <TD numeric>
                  <Amount cell={row.total} currency={report.currency} strong />
                </TD>
              </TR>
            ))}
            {report.branches.length > 1 ? (
              <TR>
                <TD>
                  <span className="font-display text-[13px]">{t('billing.ageing.allBranches')}</span>
                </TD>
                {keys.map((key) => (
                  <TD key={key} numeric>
                    <Amount cell={report.total.buckets[key]} currency={report.currency} strong />
                  </TD>
                ))}
                <TD numeric>
                  <Amount cell={report.total.total} currency={report.currency} strong />
                </TD>
              </TR>
            ) : null}
          </tbody>
        </Table>
      </TableScroll>
    </Panel>
  );
}
