import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RoyaltyBranchStatement, RoyaltyLine, RoyaltyLinesPage, RoyaltyMonthView, RoyaltyReport } from '@shark/contracts';
import { formatMoney } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import {
  Button,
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
import { Modal } from '../../ui/overlay';
import DownloadButtons from './DownloadButtons';

/* ============================================================================
   Reports → Royalty (S10): what each franchised branch owes, month by month.

   Worked out by the server from the rules in force on each day
   (services/royalty.ts); this screen only shows it. A branch that has never
   had a rule says "No royalty rule set", and a month no rule covered says so,
   never a zero: a zero would read as "owes nothing", which is a claim nobody
   has made. Each month opens onto the documents behind it.

   The owner and accountant see every branch in scope and may download; a
   franchise branch's own manager sees that branch's statement, read-only.
   ========================================================================= */

const LINE_KIND = {
  payment: 'royalty.lines.kind.payment',
  refund: 'royalty.lines.kind.refund',
  invoice: 'royalty.lines.kind.invoice',
  credit_note: 'royalty.lines.kind.creditNote',
  pos_sale: 'royalty.lines.kind.posSale',
  pos_return: 'royalty.lines.kind.posReturn',
} as const;

const CATEGORY = {
  membership: 'revenueCategory.membership',
  credit_packs: 'revenueCategory.creditPacks',
  class_fees: 'revenueCategory.classFees',
  store: 'revenueCategory.store',
  other: 'revenueCategory.other',
} as const;

export const categoryLabel = (t: T, category: string): string =>
  Object.hasOwn(CATEGORY, category) ? t(CATEGORY[category as keyof typeof CATEGORY]) : category;
export const basisLabel = (t: T, basis: string): string =>
  basis === 'collected' ? t('royaltyBasis.collected') : basis === 'billed' ? t('royaltyBasis.billed') : basis;

const money = (t: T, minor: number | null, currency: string): string =>
  minor === null ? t('royalty.none') : formatMoney(minor, currency);

export default function RoyaltyReportPanel({ fromMonth, toMonth, branchId, online }: { fromMonth: string; toMonth: string; branchId: string; online: boolean }) {
  const t = useT();
  const canView = usePermission('report.view');
  const canRead = usePermission('royalty.view');
  const canReadOwn = usePermission('royalty.statement.own');
  const allowed = canView && (canRead || canReadOwn);
  const [opened, setOpened] = useState<{ branch: RoyaltyBranchStatement; month: string } | null>(null);

  const query = `fromMonth=${fromMonth}&toMonth=${toMonth}${branchId ? `&branchId=${encodeURIComponent(branchId)}` : ''}`;
  const report = useQuery({
    queryKey: ['reports', 'royalty', fromMonth, toMonth, branchId],
    queryFn: () => api<RoyaltyReport>(`/admin/reports/royalty?${query}`),
    enabled: allowed,
    staleTime: 60_000,
  });

  if (!allowed) return <PermissionState what={t('royalty.noPermission')} />;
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
      <div aria-busy="true" aria-label={t('royalty.loading')} className="flex flex-col gap-px bg-line">
        <Skeleton className="h-16" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (report.error || !report.data) {
    if (report.error instanceof ApiError && report.error.status === 403) return <PermissionState what={t('royalty.noPermission')} />;
    return (
      <ErrorState
        title={t('royalty.error')}
        body={
          report.error instanceof OfflineError
            ? report.error.message
            : report.error instanceof ApiError
              ? report.error.message
              : t('franchise.error.body')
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
        <span className="text-[12px] text-foam-65">{t('royalty.period', { from: data.fromMonth, to: data.toMonth })}</span>
        {data.ownStatementOnly ? <Chip tone="neutral">{t('royalty.readOnly')}</Chip> : null}
        <span className="ml-auto">
          {data.ownStatementOnly ? null : (
            <DownloadButtons
              request={{ kind: 'royalty', fromMonth, toMonth, ...(branchId ? { branchId } : {}) }}
              canExport={data.canExport}
              disabled={!online || data.branches.length === 0}
            />
          )}
        </span>
      </Toolbar>

      {data.branches.length === 0 ? (
        <EmptyState title={t('royalty.empty.title')} body={t('royalty.empty.body')} />
      ) : (
        data.branches.map((branch) => (
          <BranchStatement key={branch.branchId} branch={branch} currency={data.currency} onOpen={(month) => setOpened({ branch, month })} />
        ))
      )}

      {opened ? (
        <LinesModal branch={opened.branch} month={opened.month} currency={data.currency} onClose={() => setOpened(null)} />
      ) : null}
    </>
  );
}

function BranchStatement({ branch, currency, onOpen }: { branch: RoyaltyBranchStatement; currency: string; onOpen: (month: string) => void }) {
  const t = useT();
  return (
    <section aria-label={branch.branchName} className="border-b border-line">
      <Toolbar>
        <Label>{branch.branchName}</Label>
        {branch.franchiseeName ? <span className="text-[12px] text-foam-65">{t('royalty.franchisee', { name: branch.franchiseeName })}</span> : null}
        {branch.noRuleSet ? <Chip tone="warn">{t('royalty.noRuleSet')}</Chip> : null}
      </Toolbar>
      {branch.noRuleSet ? null : (
        <TableScroll>
          <Table label={t('royalty.table.label', { branch: branch.branchName })}>
            <THead>
              <TH>{t('royalty.col.month')}</TH>
              <TH numeric>{t('royalty.col.basis')}</TH>
              <TH numeric>{t('royalty.col.royalty')}</TH>
              <TH numeric>{t('royalty.col.gst')}</TH>
              <TH numeric>{t('royalty.col.total')}</TH>
              <TH>{t('royalty.col.notes')}</TH>
              <TH align="right">{t('royalty.documents')}</TH>
            </THead>
            <tbody>
              {branch.months.map((month) => (
                <MonthRow key={month.month} month={month} currency={currency} onOpen={() => onOpen(month.month)} />
              ))}
            </tbody>
          </Table>
        </TableScroll>
      )}
    </section>
  );
}

function MonthRow({ month, currency, onOpen }: { month: RoyaltyMonthView; currency: string; onOpen: () => void }) {
  const t = useT();
  const counted = month.segments.reduce((sum, segment) => sum + segment.countedBasisMinor, 0);
  const notes: string[] = [];
  if (month.status === 'no_rule') notes.push(t('royalty.monthNoRule'));
  else {
    if (month.segments.length > 1) notes.push(t('royalty.ruleChanged'));
    if (month.segments.some((segment) => segment.minimumApplied)) notes.push(t('royalty.minimumApplied'));
    if (month.uncoveredDays > 0) notes.push(t('royalty.uncovered', { days: month.uncoveredDays }));
  }
  if (month.unattributedPaymentsMinor !== 0) {
    notes.push(t('royalty.unattributed', { amount: formatMoney(month.unattributedPaymentsMinor, currency) }));
  }
  return (
    <TR>
      <TD>{month.month}</TD>
      <TD numeric>{month.status === 'no_rule' ? t('royalty.none') : formatMoney(counted, currency)}</TD>
      <TD numeric>{money(t, month.royaltyMinor, currency)}</TD>
      <TD numeric>{money(t, month.gstMinor, currency)}</TD>
      <TD numeric>{money(t, month.totalDueMinor, currency)}</TD>
      <TD>
        <span className="text-[12px] text-foam-65">{notes.join(' · ')}</span>
      </TD>
      <TD align="right">
        <Button variant="ghost" aria-label={t('royalty.lines.title', { month: month.month })} onClick={onOpen}>
          {t('royalty.documents')}
        </Button>
      </TD>
    </TR>
  );
}

function LinesModal({ branch, month, currency, onClose }: { branch: RoyaltyBranchStatement; month: string; currency: string; onClose: () => void }) {
  const t = useT();
  const lines = useQuery({
    queryKey: ['reports', 'royalty', 'lines', branch.branchId, month],
    queryFn: () => api<RoyaltyLinesPage>(`/admin/reports/royalty/${encodeURIComponent(branch.branchId)}/${month}/lines?limit=200`),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('royalty.lines.title', { month })}
      kicker={branch.branchName}
      width="w-[min(880px,100%)]"
      footer={
        <Button variant="ghost" onClick={onClose}>
          {t('royalty.lines.close')}
        </Button>
      }
    >
      {lines.isLoading ? (
        <div aria-busy="true" aria-label={t('royalty.lines.loading')}>
          <Skeleton className="h-40" />
        </div>
      ) : lines.error || !lines.data ? (
        <p role="alert" className="p-4 text-[12px] text-foam-80">
          {lines.error instanceof ApiError ? lines.error.message : t('royalty.lines.error')}
        </p>
      ) : lines.data.items.length === 0 ? (
        <p className="p-4 text-[12px] text-foam-65">{t('royalty.lines.empty')}</p>
      ) : (
        <>
          <TableScroll>
            <Table label={t('royalty.lines.label', { month })}>
              <THead>
                <TH>{t('royalty.lines.day')}</TH>
                <TH>{t('royalty.lines.document')}</TH>
                <TH>{t('royalty.lines.reference')}</TH>
                <TH>{t('royalty.lines.basis')}</TH>
                <TH>{t('royalty.lines.category')}</TH>
                <TH numeric>{t('royalty.lines.gross')}</TH>
                <TH numeric>{t('royalty.lines.net')}</TH>
              </THead>
              <tbody>
                {lines.data.items.map((line: RoyaltyLine) => (
                  <TR key={`${line.kind}:${line.id}:${line.basis}`}>
                    <TD>{line.day}</TD>
                    <TD>{t(LINE_KIND[line.kind])}</TD>
                    <TD>{line.reference}</TD>
                    <TD>{basisLabel(t, line.basis)}</TD>
                    <TD>{categoryLabel(t, line.category)}</TD>
                    <TD numeric>{formatMoney(line.grossMinor, currency)}</TD>
                    <TD numeric>{formatMoney(line.netMinor, currency)}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
          {lines.data.total > lines.data.items.length ? (
            <p className="px-3.5 py-2 text-[11px] text-foam-45">
              {t('royalty.lines.more', { shown: lines.data.items.length, total: lines.data.total })}
            </p>
          ) : null}
        </>
      )}
    </Modal>
  );
}
