import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CategoryRatesBp, RoyaltyBasis, RoyaltyRuleInput, RoyaltyRuleView } from '@shark/contracts';
import { formatBasisPoints, formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import {
  Button,
  Chip,
  ErrorState,
  Field,
  Label,
  Panel,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TH,
  THead,
  TR,
  Toolbar,
} from '../../ui/console';
import { ConfirmDialog } from '../../ui/overlay';
import { categoryLabel } from '../reports/Royalty';

/* ============================================================================
   Royalty rules for one franchised branch (S10).

   A rule is a set of terms in force over a date range: a percentage of the
   branch's revenue (collected or billed, without GST) for each revenue line
   the owner names, a flat monthly fee, a monthly minimum and the GST charged
   on the royalty. Every part is optional and starts empty: this screen never
   suggests a number, because those are the owner's commercial terms.

   Terms never change once saved; a new rule replaces an open-ended one from
   its start date. A rule can be given a last day, and one that has not
   started can be withdrawn (kept on record, never counted). Every write asks
   for a fresh sign-in and is audited on the server.
   ========================================================================= */

const CATEGORIES = ['membership', 'credit_packs', 'class_fees', 'store', 'other'] as const;
type Category = (typeof CATEGORIES)[number];

const STATUS = {
  scheduled: 'royaltyRules.status.scheduled',
  in_force: 'royaltyRules.status.inForce',
  ended: 'royaltyRules.status.ended',
  withdrawn: 'royaltyRules.status.withdrawn',
} as const;

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.message : fallback);

/** "6.25" → 625 basis points; "" → null; anything else → NaN. */
export function percentToBp(text: string): number | null {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return Number.NaN;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** "1500.5" → 150050 paise; "" → null; anything else → NaN. */
export function rupeesToMinor(text: string): number | null {
  const value = text.trim().replace(/,/g, '');
  if (!value) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) return Number.NaN;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export function termsOf(t: T, rule: RoyaltyRuleView): string {
  const parts: string[] = [];
  const basis = rule.basis === 'collected' ? t('royaltyBasis.collected') : rule.basis === 'billed' ? t('royaltyBasis.billed') : '';
  for (const category of CATEGORIES) {
    const bp = rule.categoryRatesBp[category];
    if (bp !== undefined) parts.push(t('royaltyRules.terms.percent', { category: categoryLabel(t, category), rate: formatBasisPoints(bp, 2), basis }));
  }
  if (rule.flatFeeMinor !== null) parts.push(t('royaltyRules.terms.flatFee', { amount: formatMoney(rule.flatFeeMinor, 'INR') }));
  if (rule.minimumMinor !== null) parts.push(t('royaltyRules.terms.minimum', { amount: formatMoney(rule.minimumMinor, 'INR') }));
  parts.push(rule.gstRateBp === null ? t('royaltyRules.terms.noGst') : t('royaltyRules.terms.gst', { rate: formatBasisPoints(rule.gstRateBp, 2) }));
  return parts.join('; ');
}

export default function RoyaltyRules({ branchId, branchName, onChanged }: { branchId: string; branchName: string; onChanged: () => void }) {
  const t = useT();
  const canRead = usePermission('royalty.view');
  const canWrite = usePermission('franchise.manage');
  const queryClient = useQueryClient();
  const key = ['settings', 'royalty-rules', branchId];
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<RoyaltyRuleView | null>(null);
  const [endOn, setEndOn] = useState('');
  const [withdrawing, setWithdrawing] = useState<RoyaltyRuleView | null>(null);

  const rules = useQuery({
    queryKey: key,
    queryFn: () => api<{ branchId: string; noRuleSet: boolean; items: RoyaltyRuleView[] }>(`/admin/franchise/branches/${encodeURIComponent(branchId)}/royalty-rules`),
    enabled: canRead,
  });

  const changed = (message: string): void => {
    setNotice(message);
    void queryClient.invalidateQueries({ queryKey: key });
    onChanged();
  };

  const end = useMutation({
    mutationFn: ({ rule, effectiveTo }: { rule: RoyaltyRuleView; effectiveTo: string }) =>
      api<RoyaltyRuleView>(`/admin/franchise/royalty-rules/${encodeURIComponent(rule.id)}/end`, { method: 'POST', body: { effectiveTo } }),
    onSuccess: (rule) => {
      setEnding(null);
      changed(t('royaltyRules.notice.ended', { date: rule.effectiveTo ?? '' }));
    },
  });
  const withdraw = useMutation({
    mutationFn: (rule: RoyaltyRuleView) =>
      api<RoyaltyRuleView>(`/admin/franchise/royalty-rules/${encodeURIComponent(rule.id)}/withdraw`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setWithdrawing(null);
      changed(t('royaltyRules.notice.withdrawn'));
    },
  });

  if (!canRead) return null;

  return (
    <section aria-label={t('royaltyRules.title', { branch: branchName })} className="border-b border-line">
      <Toolbar>
        <Label>{t('royaltyRules.title', { branch: branchName })}</Label>
        {canWrite && !adding ? (
          <Button
            variant="outline"
            className="ml-auto"
            onClick={() => {
              setNotice(null);
              setAdding(true);
            }}
          >
            {t('royaltyRules.add')}
          </Button>
        ) : null}
      </Toolbar>

      {notice ? (
        <Panel tone="good" className="border-b border-line">
          <p role="status" className="px-3.5 py-2.5 text-[12px]">
            {notice}
          </p>
        </Panel>
      ) : null}

      {rules.isLoading ? (
        <div aria-busy="true" aria-label={t('royaltyRules.loading')}>
          <Skeleton className="h-32" />
        </div>
      ) : isNotLicensed(rules.error) ? (
        <div role="status" className="flex flex-col items-start gap-1.5 px-3.5 py-4">
          <Label>{t('licence.notIncluded.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
        </div>
      ) : rules.error || !rules.data ? (
        <ErrorState
          title={t('royaltyRules.error')}
          body={messageOf(rules.error, t('franchise.error.body'))}
          onRetry={() => void rules.refetch()}
          {...(rules.error instanceof ApiError ? { requestId: rules.error.requestId } : {})}
          error={rules.error}
        />
      ) : rules.data.items.length === 0 ? (
        <div className="flex flex-col items-start gap-1.5 px-3.5 py-4">
          <Chip tone="warn">{t('royaltyRules.none.title')}</Chip>
          <p className="max-w-[60ch] text-[12px] text-foam-65">{t('royaltyRules.none.body')}</p>
        </div>
      ) : (
        <>
          {rules.data.noRuleSet ? (
            <p className="px-3.5 py-2 text-[12px] text-foam-65">
              <Chip tone="warn">{t('royaltyRules.none.title')}</Chip>
            </p>
          ) : null}
          <TableScroll>
            <Table label={t('royaltyRules.table.label')}>
              <THead>
                <TH>{t('royaltyRules.col.from')}</TH>
                <TH>{t('royaltyRules.col.to')}</TH>
                <TH>{t('royaltyRules.col.terms')}</TH>
                <TH>{t('royaltyRules.col.status')}</TH>
                <TH align="right">{t('franchise.edit')}</TH>
              </THead>
              <tbody>
                {rules.data.items.map((rule) => (
                  <TR key={rule.id}>
                    <TD>{rule.effectiveFrom}</TD>
                    <TD>{rule.effectiveTo ?? t('royaltyRules.openEnded')}</TD>
                    <TD>
                      <span className="block text-[12px]">{termsOf(t, rule)}</span>
                      {rule.note ? <span className="block text-[11px] text-foam-45">{rule.note}</span> : null}
                    </TD>
                    <TD>
                      <Chip tone={rule.status === 'in_force' ? 'good' : rule.status === 'withdrawn' ? 'neutral' : 'accent'}>{t(STATUS[rule.status])}</Chip>
                    </TD>
                    <TD align="right">
                      {canWrite ? (
                        <span className="inline-flex gap-2">
                          {rule.effectiveTo === null && rule.status !== 'withdrawn' ? (
                            <Button
                              variant="ghost"
                              aria-label={`${t('royaltyRules.end')}: ${rule.effectiveFrom}`}
                              onClick={() => {
                                end.reset();
                                setEndOn('');
                                setEnding(rule);
                              }}
                            >
                              {t('royaltyRules.end')}
                            </Button>
                          ) : null}
                          {rule.status === 'scheduled' ? (
                            <Button
                              variant="danger"
                              aria-label={`${t('royaltyRules.withdraw')}: ${rule.effectiveFrom}`}
                              onClick={() => {
                                withdraw.reset();
                                setWithdrawing(rule);
                              }}
                            >
                              {t('royaltyRules.withdraw')}
                            </Button>
                          ) : null}
                        </span>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        </>
      )}

      {ending ? (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-line px-3.5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (endOn) end.mutate({ rule: ending, effectiveTo: endOn });
          }}
        >
          <Field
            label={t('royaltyRules.endOn')}
            type="date"
            value={endOn}
            min={ending.effectiveFrom}
            onChange={(e) => setEndOn(e.target.value)}
            error={end.isError ? messageOf(end.error, t('franchise.failed')) : undefined}
          />
          <Button type="submit" variant="cta" disabled={!endOn} pending={end.isPending} pendingLabel={t('royaltyRules.form.saving')}>
            {t('royaltyRules.endConfirm')}
          </Button>
          <Button variant="ghost" onClick={() => setEnding(null)}>
            {t('franchise.form.cancel')}
          </Button>
        </form>
      ) : null}

      {adding ? (
        <RuleForm
          branchId={branchId}
          onCancel={() => setAdding(false)}
          onAdded={(rule) => {
            setAdding(false);
            changed(t('royaltyRules.notice.added', { date: rule.effectiveFrom }));
          }}
        />
      ) : null}

      <ConfirmDialog
        open={withdrawing !== null}
        onClose={() => setWithdrawing(null)}
        onConfirm={() => {
          if (withdrawing) withdraw.mutate(withdrawing);
        }}
        title={t('royaltyRules.withdrawTitle')}
        consequence={t('royaltyRules.withdrawBody')}
        confirmLabel={t('royaltyRules.withdrawConfirm')}
        pending={withdraw.isPending}
        error={withdraw.isError ? messageOf(withdraw.error, t('franchise.failed')) : null}
      />
    </section>
  );
}

function RuleForm({ branchId, onCancel, onAdded }: { branchId: string; onCancel: () => void; onAdded: (rule: RoyaltyRuleView) => void }) {
  const t = useT();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [basis, setBasis] = useState<'' | RoyaltyBasis>('');
  const [rates, setRates] = useState<Record<Category, string>>({ membership: '', credit_packs: '', class_fees: '', store: '', other: '' });
  const [flatFee, setFlatFee] = useState('');
  const [minimum, setMinimum] = useState('');
  const [gst, setGst] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: RoyaltyRuleInput) =>
      api<RoyaltyRuleView>(`/admin/franchise/branches/${encodeURIComponent(branchId)}/royalty-rules`, { method: 'POST', body }),
    onSuccess: onAdded,
  });

  const submit = (): void => {
    setProblem(null);
    const categoryRatesBp: CategoryRatesBp = {};
    for (const category of CATEGORIES) {
      const bp = percentToBp(rates[category]);
      if (bp === null) continue;
      if (Number.isNaN(bp)) return setProblem(t('royaltyRules.form.badNumber', { field: categoryLabel(t, category) }));
      categoryRatesBp[category] = bp;
    }
    const flatFeeMinor = rupeesToMinor(flatFee);
    if (Number.isNaN(flatFeeMinor)) return setProblem(t('royaltyRules.form.badNumber', { field: t('royaltyRules.form.flatFee') }));
    const minimumMinor = rupeesToMinor(minimum);
    if (Number.isNaN(minimumMinor)) return setProblem(t('royaltyRules.form.badNumber', { field: t('royaltyRules.form.minimum') }));
    const gstRateBp = percentToBp(gst);
    if (Number.isNaN(gstRateBp)) return setProblem(t('royaltyRules.form.badNumber', { field: t('royaltyRules.form.gst') }));
    // Whether these terms make sense together (a basis exactly when there is
    // a percentage, something owed at all) is the server's rule: its message
    // comes back as the error below.
    create.mutate({
      effectiveFrom: from,
      effectiveTo: to || null,
      basis: basis || null,
      categoryRatesBp,
      flatFeeMinor,
      minimumMinor,
      gstRateBp,
      note: note.trim() || null,
    });
  };

  return (
    <form
      aria-label={t('royaltyRules.form.title')}
      className="flex flex-col gap-3 border-t border-line px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (from) submit();
      }}
    >
      <Label>{t('royaltyRules.form.title')}</Label>
      <p className="max-w-[80ch] text-[12px] text-foam-65">{t('royaltyRules.form.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('royaltyRules.form.from')} type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('royaltyRules.form.to')} hint={t('royaltyRules.form.toHint')} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        <SelectField
          label={t('royaltyRules.form.basis')}
          value={basis}
          onChange={(e) => setBasis(e.target.value as '' | RoyaltyBasis)}
          options={[
            { value: '', label: t('royaltyRules.form.basis.none') },
            { value: 'collected', label: t('royaltyRules.form.basis.collected') },
            { value: 'billed', label: t('royaltyRules.form.basis.billed') },
          ]}
        />
      </div>
      <p className="text-[12px] text-foam-65">{t('royaltyRules.form.rates')}</p>
      <div className="grid gap-3 sm:grid-cols-5">
        {CATEGORIES.map((category) => (
          <Field
            key={category}
            label={categoryLabel(t, category)}
            inputMode="decimal"
            value={rates[category]}
            disabled={!basis}
            onChange={(e) => setRates((current) => ({ ...current, [category]: e.target.value }))}
          />
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('royaltyRules.form.flatFee')} hint={t('franchise.form.optional')} inputMode="decimal" value={flatFee} onChange={(e) => setFlatFee(e.target.value)} />
        <Field label={t('royaltyRules.form.minimum')} hint={t('franchise.form.optional')} inputMode="decimal" value={minimum} onChange={(e) => setMinimum(e.target.value)} />
        <Field label={t('royaltyRules.form.gst')} hint={t('royaltyRules.form.gstHint')} inputMode="decimal" value={gst} onChange={(e) => setGst(e.target.value)} />
      </div>
      <Field label={t('royaltyRules.form.note')} hint={t('franchise.form.optional')} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      <p className="text-[11px] text-foam-45">{t('franchise.form.stepUp')}</p>
      {problem || create.isError ? (
        <p role="alert" className="text-[12px] text-chum">
          {problem ?? messageOf(create.error, t('franchise.failed'))}
        </p>
      ) : null}
      <span className="inline-flex gap-2">
        <Button type="submit" variant="cta" disabled={!from} pending={create.isPending} pendingLabel={t('royaltyRules.form.saving')}>
          {t('royaltyRules.form.save')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('franchise.form.cancel')}
        </Button>
      </span>
    </form>
  );
}
