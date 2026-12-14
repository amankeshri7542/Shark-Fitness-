import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutopayDebitRecord, AutopayView, MandateState } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useT, type MessageKey } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, memberBillingPath } from '../../lib/membership-changes';
import { useAdmin, usePermission } from '../../lib/store';
import { Button, Chip, Label, Panel, Skeleton, TextAreaField, type Tone } from '../../ui/console';
import { NotLicensedLine, ReadFailure } from './MembershipActions';

/* ============================================================================
   UPI autopay on the member page (S04 round 2, ADR 0007).

   Test mode only: the provider is a mock that never touches the network and
   never moves money, and it is absent in production. The member gives and
   approves the mandate themselves in the app; staff can see it and, with
   `billing.record_payment`, cancel it. Cancelling always works, even with
   autopay turned off for the gym.
   ========================================================================= */

const MANDATE_TONE: Record<MandateState, Tone> = { pending: 'warn', active: 'good', cancelled: 'neutral' };
const MANDATE_STATE: Record<MandateState, MessageKey> = {
  pending: 'autopay.state.pending',
  active: 'autopay.state.active',
  cancelled: 'autopay.state.cancelled',
};
const DEBIT_STATE: Record<AutopayDebitRecord['state'], MessageKey> = {
  notified: 'autopay.debit.notified',
  charging: 'autopay.debit.charging',
  succeeded: 'autopay.debit.succeeded',
  failed: 'autopay.debit.failed',
  skipped: 'autopay.debit.skipped',
};
const DEBIT_TONE: Record<AutopayDebitRecord['state'], Tone> = {
  notified: 'accent',
  charging: 'warn',
  succeeded: 'good',
  failed: 'bad',
  skipped: 'neutral',
};

const REASON_MIN = 3;

export function AutopaySection({ memberId }: { memberId: string }) {
  const t = useT();
  const modules = useAdmin((s) => s.viewer?.modules);
  const canView = usePermission('billing.view');
  const title = t('autopay.title');
  const testMode = <Chip tone="warn">{t('autopay.testMode')}</Chip>;

  if (modules && !modules.includes('billing')) {
    return (
      <Panel title={title} className="border-b border-line">
        <NotLicensedLine />
      </Panel>
    );
  }
  if (!canView) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col items-start gap-1.5 p-3.5">
          <Label>{t('autopay.noPermission.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('autopay.noPermission.body')}</p>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title={title} action={testMode} className="border-b border-line">
      <AutopayBody memberId={memberId} />
    </Panel>
  );
}

function AutopayBody({ memberId }: { memberId: string }) {
  const t = useT();
  const canCancel = usePermission('billing.record_payment');
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const query = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.autopay(memberId),
    queryFn: () => api<AutopayView>(`${memberBillingPath(memberId)}/autopay`),
  });
  const cancel = useMutation({
    mutationFn: () => {
      const trimmed = reason.trim();
      return api<AutopayView>(`${memberBillingPath(memberId)}/autopay/cancel`, {
        method: 'POST',
        body: trimmed ? { reason: trimmed } : {},
      });
    },
    onSuccess: (view) => {
      client.setQueryData(MEMBERSHIP_CHANGE_KEYS.autopay(memberId), view);
      setConfirming(false);
      setReason('');
      setDone(t('autopay.cancelled'));
    },
  });

  if (query.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('autopay.loading')} className="p-3.5">
        <Skeleton className="h-12" />
      </div>
    );
  }
  if (query.error || !query.data) {
    return (
      <div className="p-3.5">
        <ReadFailure error={query.error} title={t('autopay.error')} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const view = query.data;
  const mandate = view.mandate;
  const live = mandate !== null && mandate.state !== 'cancelled';
  const reasonTrimmed = reason.trim();
  const reasonOk = reasonTrimmed.length === 0 || reasonTrimmed.length >= REASON_MIN;

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="max-w-[70ch] text-[12px] leading-relaxed text-foam-65">{t('autopay.intro')}</p>
      {!view.enabled ? <p className="text-[12px] text-foam-65">{t('autopay.gymOff')}</p> : null}
      {done ? (
        <p role="status" className="border border-kelp bg-wash-kelp px-3 py-2 text-[12px]">
          {done}
        </p>
      ) : null}
      {mandate === null ? (
        <p className="text-[12px] text-foam-65">{t('autopay.none')}</p>
      ) : (
        <div className="flex flex-col gap-1 text-[12px]">
          <span className="flex flex-wrap items-center gap-2">
            <Chip tone={MANDATE_TONE[mandate.state]}>{t(MANDATE_STATE[mandate.state])}</Chip>
            <span>{t('autopay.limit', { amount: formatMoney(mandate.maxAmountMinor, mandate.currency) })}</span>
          </span>
          {view.nextDueOn ? <span className="text-foam-65">{t('autopay.nextDue', { date: formatCalendarDate(view.nextDueOn) })}</span> : null}
          {mandate.state === 'cancelled' && mandate.cancelReason ? (
            <span className="text-foam-45">{t('autopay.cancelReason', { reason: mandate.cancelReason })}</span>
          ) : null}
        </div>
      )}
      {view.debits.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line border border-line text-[12px]" aria-label={t('autopay.debits')}>
          {view.debits.map((debit) => (
            <li key={debit.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <Chip tone={DEBIT_TONE[debit.state]}>{t(DEBIT_STATE[debit.state])}</Chip>
              <span>
                {t('autopay.debitLine', { date: formatCalendarDate(debit.dueOn), amount: formatMoney(debit.amountMinor, debit.currency) })}
              </span>
              {debit.failureCode ? <span className="text-foam-45">{t('autopay.debitCode', { code: debit.failureCode })}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {live && canCancel ? (
        confirming ? (
          <div className="flex flex-col gap-2 border border-line p-3">
            <p className="text-[12px] leading-relaxed">{t('autopay.cancelConsequence')}</p>
            <TextAreaField
              label={t('autopay.cancelReasonLabel')}
              hint={t('autopay.cancelReasonHint')}
              value={reason}
              maxLength={500}
              error={reasonOk ? undefined : t('autopay.cancelReasonShort')}
              onChange={(event) => setReason(event.target.value)}
            />
            {cancel.error ? (
              <p role="alert" className="text-[12px] text-chum">
                {changeErrorText(t, cancel.error)}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                size="md"
                disabled={!reasonOk}
                pending={cancel.isPending}
                pendingLabel={t('autopay.working')}
                onClick={() => cancel.mutate()}
              >
                {t('autopay.cancelConfirm')}
              </Button>
              <Button variant="ghost" size="md" onClick={() => setConfirming(false)}>
                {t('autopay.keep')}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="outline" size="md" onClick={() => setConfirming(true)}>
              {t('autopay.cancel')}
            </Button>
          </div>
        )
      ) : null}
      {live && !canCancel ? <p className="text-[12px] text-foam-45">{t('autopay.cannotCancel')}</p> : null}
    </div>
  );
}
