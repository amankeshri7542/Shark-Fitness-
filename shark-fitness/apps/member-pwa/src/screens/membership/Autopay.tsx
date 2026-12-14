import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutopayDebitRecord, AutopayView } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type MessageKey } from '../../lib/i18n';
import { AUTOPAY_API, MEMBERSHIP_QK, useAttemptKey } from '../../lib/membership-changes';
import { useOnline } from '../../lib/realtime';
import { ChangeScreen, LoadFailure, LoadingRows, NotInPlan, Notice, OfflineNotice, Refusal } from '../../ui/MembershipStates';
import { Button, Chip, Label, Panel, SectionRule, type Tone } from '../../ui/primitives';

/* ============================================================================
   Autopay (S04 round 2): the member's own UPI autopay mandate, in test mode
   only (ADR 0007). The provider is a mock that never contacts a bank or a
   UPI app and never takes real money, and the server refuses it in
   production. The screen says so before anything else.

   Setting up needs the member's own tick (the request carries
   `{ consent: true }` only after they ticked it). In real life they would
   then approve the mandate in their UPI app; here "Approve (test mode)"
   stands in for that. They can cancel at any time, even after the gym turned
   autopay off. Every write is online only and never queued.
   ========================================================================= */

const DEBIT: Record<AutopayDebitRecord['state'], { key: MessageKey; tone: Tone }> = {
  notified: { key: 'autopay.debit.notified', tone: 'accent' },
  charging: { key: 'autopay.debit.charging', tone: 'warn' },
  succeeded: { key: 'autopay.debit.succeeded', tone: 'good' },
  failed: { key: 'autopay.debit.failed', tone: 'bad' },
  skipped: { key: 'autopay.debit.skipped', tone: 'neutral' },
};

const money = (minor: number, currency: string): string => formatMoney(minor, currency, { dropZeroDecimals: true });
const day = (iso: string): string => formatCalendarDate(iso);

export default function AutopayScreen() {
  const t = useT();
  const query = useQuery({
    queryKey: MEMBERSHIP_QK.autopay,
    queryFn: () => api<AutopayView>(AUTOPAY_API),
  });

  return (
    <ChangeScreen title={t('autopay.title')}>
      <Panel tone="warn" role="note" className="flex flex-col gap-1 p-4">
        <Chip tone="warn" className="self-start">
          {t('autopay.testMode')}
        </Chip>
        <p className="text-[13px] leading-relaxed text-foam-80">{t('autopay.testModeBody')}</p>
      </Panel>
      {query.isLoading ? (
        <LoadingRows />
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('autopay.error.title')} onRetry={() => void query.refetch()} />
      ) : (
        <AutopayBody view={query.data} onStale={() => void query.refetch()} />
      )}
    </ChangeScreen>
  );
}

function AutopayBody({ view, onStale }: { view: AutopayView; onStale: () => void }) {
  const t = useT();
  const online = useOnline();
  const client = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const settled = (next: AutopayView, message: string): void => {
    client.setQueryData(MEMBERSHIP_QK.autopay, next);
    setFailure(null);
    setNotice(message);
  };
  const failed = (error: unknown): void => {
    // No live mandate any more (cancelled at the desk meanwhile): show what is true now.
    if (error instanceof ApiError && error.status === 404) {
      setFailure(null);
      setNotice(t('autopay.changed'));
      onStale();
      return;
    }
    setNotice(null);
    setFailure(error);
  };

  const mandate = view.mandate && view.mandate.state !== 'cancelled' ? view.mandate : null;

  return (
    <>
      {!online ? <OfflineNotice /> : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {failure ? <Refusal error={failure} /> : null}

      {mandate ? (
        <>
          {!view.enabled ? <p className="text-[13px] leading-relaxed text-flare">{t('autopay.offLive')}</p> : null}
          {mandate.state === 'pending' ? (
            <PendingMandate online={online} onDone={settled} onFailed={failed} />
          ) : (
            <Panel tone="accent" as="section" aria-labelledby="autopay-active-title">
              <div className="flex flex-col gap-2 p-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 id="autopay-active-title" className="font-display text-[20px] uppercase">
                    {t('autopay.active.title')}
                  </h2>
                  <Chip tone="good">{t('autopay.state.active')}</Chip>
                </div>
                <p className="text-[14px]">{t('autopay.limit', { amount: money(mandate.maxAmountMinor, mandate.currency) })}</p>
                {view.nextDueOn ? <p className="text-[13px] text-foam-65">{t('autopay.nextDue', { date: day(view.nextDueOn) })}</p> : null}
              </div>
            </Panel>
          )}
          <CancelMandate online={online} onDone={settled} onFailed={failed} />
        </>
      ) : !view.enabled ? (
        <NotInPlan title={t('autopay.off.title')} body={t('autopay.off.body')} />
      ) : (
        <SetUp lastCancelReason={view.mandate?.cancelReason ?? null} online={online} onDone={settled} onFailed={failed} />
      )}

      {view.debits.length > 0 || mandate?.state === 'active' ? (
        <>
          <SectionRule>{t('autopay.debits')}</SectionRule>
          {view.debits.length === 0 ? (
            <p className="text-[13px] text-foam-45">{t('autopay.debits.empty')}</p>
          ) : (
            <ul aria-label={t('autopay.debits')} className="flex flex-col divide-y divide-line border border-line">
              {view.debits.map((debit) => (
                <li key={debit.id} className="flex min-h-11 items-center justify-between gap-3 p-3 text-[13px]">
                  <span>{t('autopay.debit', { amount: money(debit.amountMinor, debit.currency), date: day(debit.dueOn) })}</span>
                  <Chip tone={DEBIT[debit.state].tone}>{t(DEBIT[debit.state].key)}</Chip>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </>
  );
}

type Done = (view: AutopayView, message: string) => void;
type Failed = (error: unknown) => void;

function SetUp({ lastCancelReason, online, onDone, onFailed }: { lastCancelReason: string | null; online: boolean; onDone: Done; onFailed: Failed }) {
  const t = useT();
  const [consent, setConsent] = useState(false);
  const [tried, setTried] = useState(false);
  const attempt = useAttemptKey('member-autopay');
  const create = useMutation({
    mutationFn: () => {
      const body = { consent: true as const };
      return api<AutopayView>(AUTOPAY_API, { method: 'POST', body, idempotencyKey: attempt.keyFor(body) });
    },
    onSuccess: (view) => {
      attempt.retire();
      onDone(view, view.mandate?.state === 'active' ? t('autopay.approved') : t('autopay.set'));
    },
    onError: onFailed,
  });

  return (
    <Panel as="section" aria-labelledby="autopay-setup-title">
      <form
        noValidate
        className="flex flex-col gap-3.5 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (consent && online) create.mutate();
        }}
      >
        <h2 id="autopay-setup-title" className="font-display text-[20px] uppercase">
          {t('autopay.setup.title')}
        </h2>
        <p className="text-[13px] leading-relaxed text-foam-80">{t('autopay.setup.body')}</p>
        {lastCancelReason ? <p className="text-[12px] text-foam-45">{t('autopay.setup.before', { reason: lastCancelReason })}</p> : null}
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 flex-none accent-[var(--sf-sonar)]"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
          />
          <span className="text-[13px] leading-relaxed">{t('autopay.setup.consent')}</span>
        </label>
        {tried && !consent ? (
          <p role="alert" className="text-[13px] text-chum">
            {t('autopay.setup.consentNeeded')}
          </p>
        ) : null}
        <Button type="submit" variant="cta" size="lg" full disabled={!online || create.isPending}>
          {create.isPending ? t('autopay.setup.busy') : t('autopay.setup.submit')}
        </Button>
      </form>
    </Panel>
  );
}

function PendingMandate({ online, onDone, onFailed }: { online: boolean; onDone: Done; onFailed: Failed }) {
  const t = useT();
  const confirm = useMutation({
    mutationFn: () => api<AutopayView>(`${AUTOPAY_API}/confirm`, { method: 'POST', body: {} }),
    onSuccess: (view) => onDone(view, t('autopay.approved')),
    onError: onFailed,
  });
  return (
    <Panel tone="accent" as="section" aria-labelledby="autopay-pending-title">
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="autopay-pending-title" className="font-display text-[20px] uppercase">
            {t('autopay.pending.title')}
          </h2>
          <Chip tone="warn">{t('autopay.state.pending')}</Chip>
        </div>
        <p className="text-[13px] leading-relaxed text-foam-80">{t('autopay.pending.body')}</p>
        <Button variant="cta" size="lg" full disabled={!online || confirm.isPending} onClick={() => confirm.mutate()}>
          {confirm.isPending ? t('autopay.pending.busy') : t('autopay.pending.approve')}
        </Button>
      </div>
    </Panel>
  );
}

function CancelMandate({ online, onDone, onFailed }: { online: boolean; onDone: Done; onFailed: Failed }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api<AutopayView>(`${AUTOPAY_API}/cancel`, { method: 'POST', body: {} }),
    onSuccess: (view) => {
      setConfirming(false);
      onDone(view, t('autopay.cancelled'));
    },
    onError: (error) => {
      setConfirming(false);
      onFailed(error);
    },
  });
  if (!confirming) {
    return (
      <Button variant="outline" className="self-start" disabled={!online} onClick={() => setConfirming(true)}>
        {t('autopay.cancel')}
      </Button>
    );
  }
  return (
    <Panel className="flex flex-col gap-2 p-4">
      <Label>{t('autopay.cancel')}</Label>
      <p className="text-[13px] leading-relaxed text-foam-80">{t('autopay.cancelConfirm')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" disabled={!online || cancel.isPending} onClick={() => cancel.mutate()}>
          {cancel.isPending ? t('autopay.cancelBusy') : t('autopay.cancelYes')}
        </Button>
        <Button variant="ghost" onClick={() => setConfirming(false)}>
          {t('autopay.keep')}
        </Button>
      </div>
    </Panel>
  );
}
