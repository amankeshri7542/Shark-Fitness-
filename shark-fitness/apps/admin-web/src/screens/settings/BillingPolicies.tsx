import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutopaySettingsView, SettlementMode, SettlementSettingsView } from '@shark/contracts';
import { formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { NotLicensedLine } from '../members/MembershipActions';
import { Button, Checkbox, Chip, ErrorState, Field, Label, Panel, SelectField, Skeleton, Toolbar } from '../../ui/console';

/* ============================================================================
   Settings → Billing (S04 round 2): branch settlement and test-mode autopay.

   Both are the owner's business decisions (PRD-v3 §13), so only
   `settings.manage` changes them, and both start off: no settlement entries,
   no mandates, no debits. Settlement is a ledger between branches; it moves
   no money. Autopay is a test-mode mock (ADR 0007) that never touches a real
   account: it exists so the renewal flow can be built and shown, and the
   server refuses it in production. The server checks the same limits again.
   ========================================================================= */

export const SETTLEMENT_SETTINGS_KEY = ['settings', 'settlement'] as const;
export const AUTOPAY_SETTINGS_KEY = ['settings', 'autopay'] as const;

/** 1,00,000 rupees: the contracts' technical bound on input, not a suggested amount. */
const MAX_RUPEES = 100_000;

const rupeesOf = (minor: number): string => String(minor / 100);
const paiseOf = (value: string): number => Math.round(Number(value.trim()) * 100);

/** The first problem with an amount in rupees, or null. */
export function rupeesProblem(t: T, value: string): string | null {
  const trimmed = value.trim();
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(trimmed) || Number(trimmed) > MAX_RUPEES) {
    return t('settings.billingPolicies.problem.amount', { max: formatMoney(MAX_RUPEES * 100, 'INR', { dropZeroDecimals: true }) });
  }
  return null;
}

export default function BillingPolicies({ canManage }: { canManage: boolean }) {
  const t = useT();
  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 border-t border-line p-6">
        <Label>{t('settings.billingPolicies.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('settings.billingPolicies.noPermission.body')}</p>
      </div>
    );
  }
  return (
    <>
      <SettlementSettingsSection />
      <AutopaySettingsSection />
    </>
  );
}

function LoadFailure({ error, title, onRetry }: { error: unknown; title: string; onRetry: () => void }) {
  const t = useT();
  if (isNotLicensed(error)) return <NotLicensedLine />;
  return (
    <ErrorState
      title={title}
      body={error instanceof ApiError ? error.message : t('settings.billingPolicies.error.body')}
      {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
      onRetry={onRetry}
      error={error}
    />
  );
}

function SourceChip({ source }: { source: 'default' | 'tenant' }) {
  const t = useT();
  return (
    <Chip tone={source === 'tenant' ? 'accent' : 'neutral'}>
      {source === 'tenant' ? t('settings.billingPolicies.source.tenant') : t('settings.billingPolicies.source.default')}
    </Chip>
  );
}

function Outcome({ notice, failure }: { notice: string | null; failure: string | null }) {
  return (
    <>
      {notice ? (
        <Panel tone="good" className="border-t border-line">
          <p role="status" className="px-3.5 py-2.5 text-[12px]">
            {notice}
          </p>
        </Panel>
      ) : null}
      {failure ? (
        <Panel tone="bad" className="border-t border-line">
          <p role="alert" className="px-3.5 py-2.5 text-[12px]">
            {failure}
          </p>
        </Panel>
      ) : null}
    </>
  );
}

/* ——— Branch settlement ——————————————————————————————————————— */

function SettlementSettingsSection() {
  const t = useT();
  const title = t('settings.settlement.title');
  const query = useQuery({
    queryKey: SETTLEMENT_SETTINGS_KEY,
    queryFn: () => api<SettlementSettingsView>('/admin/billing/settlement-settings'),
  });
  return (
    <section aria-label={title} className="border-t border-line">
      {query.isLoading ? (
        <div className="p-3.5" aria-busy="true" aria-label={t('settings.settlement.loading')}>
          <Skeleton className="h-24" />
        </div>
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('settings.settlement.error')} onRetry={() => void query.refetch()} />
      ) : (
        <SettlementEditor settings={query.data} />
      )}
    </section>
  );
}

function SettlementEditor({ settings }: { settings: SettlementSettingsView }) {
  const t = useT();
  const client = useQueryClient();
  const [mode, setMode] = useState<SettlementMode>(settings.mode);
  const [rate, setRate] = useState(rupeesOf(settings.perVisitMinor));
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const problem = rupeesProblem(t, rate);
  const unchanged = mode === settings.mode && !problem && paiseOf(rate) === settings.perVisitMinor;

  const save = useMutation({
    mutationFn: () =>
      api<SettlementSettingsView>('/admin/billing/settlement-settings', { method: 'PUT', body: { mode, perVisitMinor: paiseOf(rate) } }),
    onSuccess: (saved) => {
      setFailure(null);
      setNotice(t('settings.settlement.saved'));
      setMode(saved.mode);
      setRate(rupeesOf(saved.perVisitMinor));
      client.setQueryData(SETTLEMENT_SETTINGS_KEY, saved);
      void client.invalidateQueries({ queryKey: ['billing-settlements'] });
    },
    onError: (error) => {
      setNotice(null);
      setFailure(error instanceof ApiError ? error.message : t('settings.billingPolicies.failed'));
    },
  });

  return (
    <>
      <Toolbar>
        <Label>{t('settings.settlement.title')}</Label>
        <SourceChip source={settings.source} />
      </Toolbar>
      <p className="max-w-[80ch] border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">
        {t('settings.settlement.intro')}
      </p>
      <div className="grid grid-cols-1 gap-3 px-3.5 py-3 sm:grid-cols-2">
        <SelectField
          label={t('settings.settlement.mode')}
          value={mode}
          onChange={(e) => {
            setNotice(null);
            setMode(e.target.value as SettlementMode);
          }}
          options={[
            { value: 'off', label: t('settings.settlement.mode.off') },
            { value: 'per_visit', label: t('settings.settlement.mode.perVisit') },
          ]}
        />
        <Field
          label={t('settings.settlement.rate')}
          hint={t('settings.settlement.rateHint')}
          error={problem ?? undefined}
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          value={rate}
          disabled={mode === 'off'}
          onChange={(e) => {
            setNotice(null);
            setRate(e.target.value);
          }}
        />
      </div>
      <div className="flex flex-col items-start gap-2 px-3.5 pb-3">
        <p className="max-w-[80ch] text-[12px] leading-relaxed text-foam-65">{t('settings.settlement.appliesTo')}</p>
        <Button
          variant="cta"
          size="md"
          disabled={problem !== null || unchanged}
          pending={save.isPending}
          pendingLabel={t('settings.billingPolicies.saving')}
          onClick={() => save.mutate()}
        >
          {t('settings.settlement.save')}
        </Button>
      </div>
      <Outcome notice={notice} failure={failure} />
    </>
  );
}

/* ——— Autopay (test mode) ———————————————————————————————————— */

function AutopaySettingsSection() {
  const t = useT();
  const title = t('settings.autopay.title');
  const query = useQuery({
    queryKey: AUTOPAY_SETTINGS_KEY,
    queryFn: () => api<AutopaySettingsView>('/admin/billing/autopay-settings'),
  });
  return (
    <section aria-label={title} className="border-t border-line">
      {query.isLoading ? (
        <div className="p-3.5" aria-busy="true" aria-label={t('settings.autopay.loading')}>
          <Skeleton className="h-24" />
        </div>
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('settings.autopay.error')} onRetry={() => void query.refetch()} />
      ) : (
        <AutopayEditor settings={query.data} />
      )}
    </section>
  );
}

function AutopayEditor({ settings }: { settings: AutopaySettingsView }) {
  const t = useT();
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [limit, setLimit] = useState(rupeesOf(settings.maxDebitMinor));
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const problem = rupeesProblem(t, limit);
  const unchanged = enabled === settings.enabled && !problem && paiseOf(limit) === settings.maxDebitMinor;
  const zeroLimit = enabled && !problem && paiseOf(limit) === 0;

  const save = useMutation({
    mutationFn: () =>
      api<AutopaySettingsView>('/admin/billing/autopay-settings', { method: 'PUT', body: { enabled, maxDebitMinor: paiseOf(limit) } }),
    onSuccess: (saved) => {
      setFailure(null);
      setNotice(t('settings.autopay.saved'));
      setEnabled(saved.enabled);
      setLimit(rupeesOf(saved.maxDebitMinor));
      client.setQueryData(AUTOPAY_SETTINGS_KEY, saved);
    },
    onError: (error) => {
      setNotice(null);
      setFailure(error instanceof ApiError ? error.message : t('settings.billingPolicies.failed'));
    },
  });

  return (
    <>
      <Toolbar>
        <Label>{t('settings.autopay.title')}</Label>
        <Chip tone="warn">{t('settings.autopay.testMode')}</Chip>
        <SourceChip source={settings.source} />
      </Toolbar>
      <p className="max-w-[80ch] border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">
        {t('settings.autopay.intro')}
      </p>
      <p role="note" className="max-w-[80ch] border-b border-line bg-wash-flare px-3.5 py-2.5 text-[12px] leading-relaxed">
        {t('settings.autopay.mock')}
      </p>
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <Checkbox
          className="min-h-11"
          label={t('settings.autopay.enabled')}
          hint={t('settings.autopay.enabledHint')}
          checked={enabled}
          onChange={(e) => {
            setNotice(null);
            setEnabled(e.target.checked);
          }}
        />
        <Field
          className="max-w-[320px]"
          label={t('settings.autopay.limit')}
          hint={t('settings.autopay.limitHint')}
          error={problem ?? undefined}
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          value={limit}
          onChange={(e) => {
            setNotice(null);
            setLimit(e.target.value);
          }}
        />
        {zeroLimit ? (
          <p role="status" className="text-[12px] text-flare">
            {t('settings.autopay.zeroLimit')}
          </p>
        ) : null}
        <div>
          <Button
            variant="cta"
            size="md"
            disabled={problem !== null || unchanged}
            pending={save.isPending}
            pendingLabel={t('settings.billingPolicies.saving')}
            onClick={() => save.mutate()}
          >
            {t('settings.autopay.save')}
          </Button>
        </div>
      </div>
      <Outcome notice={notice} failure={failure} />
    </>
  );
}
