import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PauseRecord, PauseWallet } from '@shark/contracts';
import { addDays } from '@shark/domain';
import { formatCalendarDate } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useT, type MessageKey, type T } from '../../lib/i18n';
import { MEMBERSHIP_API, MEMBERSHIP_QK, useAttemptKey } from '../../lib/membership-changes';
import { useOnline } from '../../lib/realtime';
import { ChangeScreen, LoadFailure, LoadingRows, NotInPlan, Notice, OfflineNotice, Refusal } from '../../ui/MembershipStates';
import { Button, Chip, Field, Label, Metric, Panel, SectionRule, type Tone } from '../../ui/primitives';

/* ============================================================================
   Pause days (S04, PRD-v3 §5): the member's own pause wallet.

   The plan they bought grants a number of pause days a term. A pause is
   asked for from a chosen day: they keep access for the whole of that day,
   and the first day without access is the next one. While a pause is only
   scheduled it can be cancelled (its days go back); once it is running it can
   be ended early (the days not taken go back). Online only.
   ========================================================================= */

const STATE: Record<PauseRecord['state'], { key: MessageKey; tone: Tone }> = {
  scheduled: { key: 'pause.state.scheduled', tone: 'accent' },
  active: { key: 'pause.state.active', tone: 'warn' },
  completed: { key: 'pause.state.completed', tone: 'neutral' },
  resumed_early: { key: 'pause.state.resumedEarly', tone: 'neutral' },
  cancelled: { key: 'pause.state.cancelled', tone: 'neutral' },
};

const REASON_MIN = 4;

const day = (iso: string): string => formatCalendarDate(iso);

/** The first problem with the form, in the member's words, or null. */
export function pauseFormProblem(t: T, wallet: PauseWallet, form: { startOn: string; days: string; reason: string }): string | null {
  const min = Math.max(1, wallet.minDaysPerPause);
  const days = form.days.trim() === '' ? Number.NaN : Number(form.days);
  if (!form.startOn || form.startOn < wallet.today) return t('pause.form.invalid.start');
  if (wallet.endsOn && form.startOn >= wallet.endsOn) return t('pause.form.invalid.afterEnd', { date: day(wallet.endsOn) });
  if (!Number.isInteger(days) || days < min || days > wallet.remainingDays) {
    return t('pause.form.invalid.days', { min, max: wallet.remainingDays });
  }
  const reason = form.reason.trim();
  if (reason.length > 0 && reason.length < REASON_MIN) return t('pause.form.invalid.reason');
  return null;
}

export default function PauseScreen() {
  const t = useT();
  const query = useQuery({
    queryKey: MEMBERSHIP_QK.pause,
    queryFn: () => api<PauseWallet>(`${MEMBERSHIP_API}/pause`),
  });

  return (
    <ChangeScreen title={t('pause.title')}>
      {query.isLoading ? (
        <LoadingRows />
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('pause.error.title')} onRetry={() => void query.refetch()} />
      ) : (
        <PauseWalletView wallet={query.data} />
      )}
    </ChangeScreen>
  );
}

function PauseWalletView({ wallet }: { wallet: PauseWallet }) {
  const t = useT();
  const online = useOnline();
  const client = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  const settled = (next: PauseWallet, message: string): void => {
    client.setQueryData(MEMBERSHIP_QK.pause, next);
    // The plan's end date and state on Billing and Home move with a pause.
    void client.invalidateQueries({ queryKey: ['billing'], predicate: (q) => q.queryKey[1] !== 'membership' });
    void client.invalidateQueries({ queryKey: ['home'] });
    setFailure(null);
    setNotice(message);
  };
  const failed = (error: unknown): void => {
    setNotice(null);
    setFailure(error);
  };

  const past = wallet.history.filter((record) => record.id !== wallet.current?.id);
  const current = wallet.current;

  return (
    <>
      <Panel>
        <div className="flex flex-col gap-2 p-4">
          <Label>{t('pause.wallet.label')}</Label>
          <Metric value={t('pause.wallet.days', { count: wallet.remainingDays })} size="lg" tone={wallet.remainingDays > 0 ? 'accent' : 'default'} />
          <p className="text-[13px] text-foam-65">
            {t('pause.wallet.summary', { used: wallet.usedDays, reserved: wallet.reservedDays, granted: wallet.grantedDays })}
          </p>
          <p className="text-[12px] text-foam-45">
            {wallet.endsOn ? t('pause.endsOn', { date: day(wallet.endsOn) }) : t('pause.noEnd')}
            {' · '}
            {wallet.extendsExpiry ? t('pause.extends') : t('pause.noExtend')}
          </p>
        </div>
      </Panel>

      {!online ? <OfflineNotice /> : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {failure ? <Refusal error={failure} /> : null}

      {!wallet.allowed ? (
        <NotInPlan title={t('pause.notAllowed.title')} body={t('pause.notAllowed.body')} />
      ) : current?.state === 'scheduled' ? (
        <ScheduledPause pause={current} online={online} onDone={settled} onFailed={failed} />
      ) : current?.state === 'active' ? (
        <RunningPause pause={current} online={online} onDone={settled} onFailed={failed} />
      ) : wallet.remainingDays < Math.max(1, wallet.minDaysPerPause) ? (
        <NotInPlan title={t('pause.empty.title')} body={t('pause.empty.body')} />
      ) : (
        <PauseForm wallet={wallet} online={online} onDone={settled} onFailed={failed} />
      )}

      <SectionRule>{t('pause.history.title')}</SectionRule>
      {past.length === 0 ? (
        <p className="text-[13px] text-foam-45">{t('pause.history.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line border border-line">
          {past.map((record) => (
            <li key={record.id} className="flex items-center justify-between gap-3 p-3 text-[13px]">
              <span>{t('pause.history.row', { from: day(record.pausedFrom), back: day(record.resumesOn), count: record.daysUsed ?? record.days })}</span>
              <Chip tone={STATE[record.state].tone}>{t(STATE[record.state].key)}</Chip>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

type Done = (wallet: PauseWallet, message: string) => void;

function PauseForm({ wallet, online, onDone, onFailed }: { wallet: PauseWallet; online: boolean; onDone: Done; onFailed: (error: unknown) => void }) {
  const t = useT();
  const min = Math.max(1, wallet.minDaysPerPause);
  const [startOn, setStartOn] = useState(wallet.today);
  const [days, setDays] = useState(String(min));
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const attempt = useAttemptKey('member-pause');

  const problem = pauseFormProblem(t, wallet, { startOn, days, reason });
  const schedule = useMutation({
    mutationFn: () => {
      const body = { startOn, days: Number(days), ...(reason.trim() ? { reason: reason.trim() } : {}) };
      return api<{ pause: PauseRecord; wallet: PauseWallet }>(`${MEMBERSHIP_API}/pause`, {
        method: 'POST',
        body,
        idempotencyKey: attempt.keyFor(body),
      });
    },
    onSuccess: (result) => {
      attempt.retire();
      onDone(result.wallet, t('pause.scheduledDone', { from: day(result.pause.pausedFrom), back: day(result.pause.resumesOn) }));
    },
    onError: onFailed,
  });

  const preview = !problem ? { from: addDays(startOn, 1), back: addDays(addDays(startOn, 1), Number(days)) } : null;

  return (
    <Panel as="section" aria-labelledby="pause-form-title">
      <form
        noValidate
        className="flex flex-col gap-3.5 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (!problem && online) schedule.mutate();
        }}
      >
        <h2 id="pause-form-title" className="font-display text-[20px] uppercase">
          {t('pause.form.title')}
        </h2>
        <Field
          id="pause-start"
          label={t('pause.form.startOn')}
          hint={t('pause.form.startOnHint')}
          type="date"
          min={wallet.today}
          {...(wallet.endsOn ? { max: addDays(wallet.endsOn, -1) } : {})}
          value={startOn}
          onChange={(event) => setStartOn(event.target.value)}
          required
        />
        <Field
          id="pause-days"
          label={t('pause.form.days')}
          hint={t('pause.form.daysHint', { min, max: wallet.remainingDays })}
          type="number"
          inputMode="numeric"
          min={min}
          max={wallet.remainingDays}
          step={1}
          value={days}
          onChange={(event) => setDays(event.target.value)}
          required
        />
        <Field
          id="pause-reason"
          label={t('pause.form.reason')}
          hint={t('pause.form.reasonHint')}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
        {preview ? (
          <p className="text-[13px] text-foam-80">{t('pause.form.preview', { from: day(preview.from), back: day(preview.back) })}</p>
        ) : tried && problem ? (
          <p role="alert" className="text-[13px] text-chum">
            {problem}
          </p>
        ) : null}
        <Button type="submit" variant="cta" size="lg" full disabled={!online || schedule.isPending}>
          {schedule.isPending ? t('pause.form.busy') : t('pause.form.submit')}
        </Button>
      </form>
    </Panel>
  );
}

function ScheduledPause({ pause, online, onDone, onFailed }: { pause: PauseRecord; online: boolean; onDone: Done; onFailed: (error: unknown) => void }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api<{ pause: PauseRecord; wallet: PauseWallet }>(`${MEMBERSHIP_API}/pause`, { method: 'DELETE' }),
    onSuccess: (result) => onDone(result.wallet, t('pause.cancelled', { count: pause.days })),
    onError: (error) => {
      setConfirming(false);
      onFailed(error);
    },
  });
  return (
    <Panel tone="accent" as="section" aria-labelledby="pause-scheduled-title">
      <div className="flex flex-col gap-3 p-4">
        <h2 id="pause-scheduled-title" className="font-display text-[20px] uppercase">
          {t('pause.scheduled.title')}
        </h2>
        <p className="text-[13px] leading-relaxed text-foam-80">
          {t('pause.scheduled.body', { from: day(pause.pausedFrom), back: day(pause.resumesOn), count: pause.days })}
        </p>
        {confirming ? (
          <div className="flex flex-col gap-2">
            <p className="text-[13px] text-foam-80">{t('pause.cancelConfirm', { count: pause.days })}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="danger" disabled={!online || cancel.isPending} onClick={() => cancel.mutate()}>
                {cancel.isPending ? t('pause.cancelBusy') : t('pause.cancelYes')}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {t('pause.keep')}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" className="self-start" disabled={!online} onClick={() => setConfirming(true)}>
            {t('pause.cancel')}
          </Button>
        )}
      </div>
    </Panel>
  );
}

function RunningPause({ pause, online, onDone, onFailed }: { pause: PauseRecord; online: boolean; onDone: Done; onFailed: (error: unknown) => void }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const attempt = useAttemptKey('member-resume');
  const resume = useMutation({
    mutationFn: () => {
      const body = {};
      return api<{ daysReturned: number; endsOn: string | null; wallet: PauseWallet }>(`${MEMBERSHIP_API}/pause/resume`, {
        method: 'POST',
        body,
        idempotencyKey: attempt.keyFor(pause.id),
      });
    },
    onSuccess: (result) => {
      attempt.retire();
      onDone(result.wallet, t('pause.resumed', { count: result.daysReturned }));
    },
    onError: (error) => {
      setConfirming(false);
      onFailed(error);
    },
  });
  return (
    <Panel tone="warn" as="section" aria-labelledby="pause-running-title">
      <div className="flex flex-col gap-3 p-4">
        <h2 id="pause-running-title" className="font-display text-[20px] uppercase">
          {t('pause.active.title')}
        </h2>
        <p className="text-[13px] leading-relaxed text-foam-80">{t('pause.active.body', { from: day(pause.pausedFrom), back: day(pause.resumesOn) })}</p>
        {confirming ? (
          <div className="flex flex-col gap-2">
            <p className="text-[13px] text-foam-80">{t('pause.resumeConfirm')}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="cta" disabled={!online || resume.isPending} onClick={() => resume.mutate()}>
                {resume.isPending ? t('pause.resumeBusy') : t('pause.resumeYes')}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {t('pause.keepPaused')}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" className="self-start" disabled={!online} onClick={() => setConfirming(true)}>
            {t('pause.resume')}
          </Button>
        )}
      </div>
    </Panel>
  );
}
