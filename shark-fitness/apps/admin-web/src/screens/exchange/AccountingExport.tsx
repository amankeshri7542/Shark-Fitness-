import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACCOUNTING_LAYOUTS,
  ACCOUNTING_LEDGERS,
  type AccountingExportResult,
  type AccountingLedger,
  type AccountingSettingsView,
} from '@shark/contracts/data-exchange';
import { addDays } from '@shark/domain';
import { formatMoney } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-errors';
import { isNotLicensed } from '../../lib/membership-changes';
import { useT, type T } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useBranchTimeZone, usePermission } from '../../lib/store';
import { Button, Field, Panel, Segmented, Skeleton } from '../../ui/console';
import { LoadError } from '../Trainer';
import { downloadCsv, todayIn, useDataBranch } from './shared';

/* ============================================================================
   Accounting export (S09): the GST sales register for a date range and a
   branch, for Tally or as plain CSV. Ledger names are the owner's settings
   and start empty; the export never invents one and says which are missing.
   The owner and the accountant may export; only someone who manages
   settings may change the ledger names.
   ========================================================================= */

type Layout = (typeof ACCOUNTING_LAYOUTS)[number];

export function AccountingExport() {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const errorText = useApiErrorText();
  const queryClient = useQueryClient();
  const canEditLedgers = usePermission('settings.manage');
  const { branchId, picker } = useDataBranch(true);
  const today = todayIn(timeZone);
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [layout, setLayout] = useState<Layout>('tally');
  const [ledgers, setLedgers] = useState<Record<AccountingLedger, string>>(() => emptyLedgers());

  const settings = useQuery({ queryKey: ['data', 'accounting', 'settings'], queryFn: () => api<AccountingSettingsView>('/admin/data/accounting/settings') });
  useEffect(() => {
    if (settings.data) setLedgers(Object.fromEntries(ACCOUNTING_LEDGERS.map((key) => [key, settings.data!.ledgers[key] ?? ''])) as Record<AccountingLedger, string>);
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () =>
      api<AccountingSettingsView>('/admin/data/accounting/settings', {
        method: 'PUT',
        body: { ledgers: Object.fromEntries(ACCOUNTING_LEDGERS.map((key) => [key, ledgers[key].trim() || null])) },
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['data', 'accounting', 'settings'] }),
  });
  const run = useMutation({
    mutationFn: () => api<AccountingExportResult>('/admin/data/accounting/export', { method: 'POST', body: { from, to, branchId, layout } }),
    onSuccess: (answer) => downloadCsv(answer.csv, answer.filename),
  });

  if (settings.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('data.accounting.ledgers.loading')}>
        <Skeleton className="h-11" />
        <Skeleton className="h-32" />
      </div>
    );
  }
  if (settings.error || !settings.data) {
    return <LoadError t={t} title={t('data.accounting.ledgers.error')} error={settings.error} onRetry={() => void settings.refetch()} />;
  }

  const result = run.data;
  const tooLong = from && to ? to < from || addDays(from, 365) < to : true;

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="text-[13px] leading-relaxed text-foam-65">{t('data.accounting.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {picker}
        <Segmented<Layout>
          label={t('data.accounting.layout')}
          size="md"
          value={layout}
          onChange={setLayout}
          options={ACCOUNTING_LAYOUTS.map((value) => ({ value, label: t(`data.accounting.layout.${value}`) }))}
        />
        <Field label={t('data.from')} hint={t('data.accounting.rangeHint')} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <Field label={t('data.to')} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
      </div>
      <div>
        <Button variant="cta" size="md" disabled={!online || tooLong} pending={run.isPending} pendingLabel={t('data.accounting.pending')} onClick={() => run.mutate()}>
          {t('data.accounting.submit')}
        </Button>
      </div>
      {result ? (
        <div role="status" className="flex flex-col gap-1 text-[13px]">
          <p>{t('data.accounting.done', { invoices: result.totals.invoices, creditNotes: result.totals.creditNotes, payments: result.totals.payments, refunds: result.totals.refunds })}</p>
          <p className="text-foam-65">
            {t('data.accounting.totals', {
              invoiced: formatMoney(result.totals.invoiceTotalMinor),
              tax: formatMoney(result.totals.cgstMinor + result.totals.sgstMinor + result.totals.igstMinor),
            })}
          </p>
          {result.totals.voidedExcluded > 0 ? <p className="text-foam-65">{t('data.accounting.voided', { count: result.totals.voidedExcluded })}</p> : null}
          {result.missingLedgers.length > 0 ? (
            <p className="text-flare">{t('data.accounting.missing', { ledgers: result.missingLedgers.map((key) => ledgerLabel(t, key)).join(', ') })}</p>
          ) : null}
        </div>
      ) : null}
      {run.error ? (
        isNotLicensed(run.error) ? (
          <LoadError t={t} title={t('data.failed')} error={run.error} onRetry={() => run.reset()} />
        ) : (
          <p role="alert" className="text-[12px] text-chum">{errorText(run.error, t('data.failed'))}</p>
        )
      ) : null}

      <Panel title={t('data.accounting.ledgers.title')}>
        <div className="flex flex-col gap-3 p-3.5">
          <p className="text-[12px] text-foam-65">{canEditLedgers ? t('data.accounting.ledgers.hint') : t('data.accounting.ledgers.readOnly')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {ACCOUNTING_LEDGERS.map((key) => (
              <Field
                key={key}
                label={ledgerLabel(t, key)}
                value={ledgers[key]}
                maxLength={100}
                readOnly={!canEditLedgers}
                onChange={(event) => setLedgers({ ...ledgers, [key]: event.target.value })}
              />
            ))}
          </div>
          {canEditLedgers ? (
            <div>
              <Button disabled={!online} pending={save.isPending} pendingLabel={t('data.accounting.ledgers.saving')} onClick={() => save.mutate()}>
                {t('data.accounting.ledgers.save')}
              </Button>
            </div>
          ) : null}
          {save.isSuccess ? <p role="status" className="text-[12px] text-kelp">{t('data.accounting.ledgers.saved')}</p> : null}
          {save.error ? <p role="alert" className="text-[12px] text-chum">{errorText(save.error, t('data.failed'))}</p> : null}
        </div>
      </Panel>
    </div>
  );
}

function emptyLedgers(): Record<AccountingLedger, string> {
  return Object.fromEntries(ACCOUNTING_LEDGERS.map((key) => [key, ''])) as Record<AccountingLedger, string>;
}

function ledgerLabel(t: T, key: AccountingLedger): string {
  return t(`data.accounting.ledger.${key}`);
}
