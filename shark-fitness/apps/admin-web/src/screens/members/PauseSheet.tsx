import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { PauseWallet } from '@shark/contracts';
import { addDays } from '@shark/domain';
import { formatCalendarDate } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { useT, type T } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, memberBillingPath } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import { Button, Checkbox, Field, Skeleton, TextAreaField } from '../../ui/console';
import { Modal } from '../../ui/overlay';

/* ============================================================================
   Schedule a pause for a member (S04). Staff give a start day, a number of
   days and a reason. The owner (`membership.override`) may lift the plan's
   minimum, maximum and balance for this one pause, with a reason of its own;
   nobody else sees that control. The member keeps access on the start day;
   the first day without access is the day after.
   ========================================================================= */

const REASON_MIN = 4;

export interface PauseForm {
  startOn: string;
  days: string;
  reason: string;
  override: boolean;
  overrideReason: string;
}

/** What is wrong with the form before it is sent, or null. The server still decides. */
export function staffPauseProblem(t: T, wallet: PauseWallet, form: PauseForm): string | null {
  const days = form.days.trim() === '' ? Number.NaN : Number(form.days);
  if (!form.startOn || form.startOn < wallet.today) return t('membershipActions.pauseForm.invalid.start');
  if (!Number.isInteger(days) || days < 1 || days > 366) return t('membershipActions.pauseForm.invalid.days');
  if (!form.override) {
    const min = Math.max(1, wallet.minDaysPerPause);
    if (days < min || days > wallet.remainingDays) {
      return t('membershipActions.pauseForm.invalid.wallet', { min, max: wallet.remainingDays });
    }
  }
  if (form.reason.trim().length < REASON_MIN) return t('membershipActions.pauseForm.invalid.reason');
  if (form.override && form.overrideReason.trim().length < REASON_MIN) return t('membershipActions.pauseForm.invalid.overrideReason');
  return null;
}

export function PauseSheet({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const wallet = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.pause(memberId),
    queryFn: () => api<PauseWallet>(`${memberBillingPath(memberId)}/pause`),
  });
  return (
    <Modal open onClose={onClose} title={t('membershipActions.pauseForm.title')} width="w-[min(480px,100%)]">
      {wallet.data ? (
        <PauseForm wallet={wallet.data} memberId={memberId} onClose={onClose} onDone={onDone} />
      ) : wallet.error ? (
        <p role="alert" className="p-4 text-[12px] text-chum">
          {changeErrorText(t, wallet.error)}
        </p>
      ) : (
        <div className="p-4">
          <Skeleton className="h-40" />
        </div>
      )}
    </Modal>
  );
}

function PauseForm({ wallet, memberId, onClose, onDone }: { wallet: PauseWallet; memberId: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const canOverride = usePermission('membership.override');
  const attempt = useIdempotentAttempt('staff-pause', memberId);
  const [form, setForm] = useState<PauseForm>({
    startOn: wallet.today,
    days: String(Math.max(1, wallet.minDaysPerPause)),
    reason: '',
    override: false,
    overrideReason: '',
  });
  const [shown, setShown] = useState<string | null>(null);
  const set = (patch: Partial<PauseForm>): void => setForm((current) => ({ ...current, ...patch }));
  const days = Number(form.days);

  const schedule = useMutation({
    mutationFn: () => {
      const body = {
        startOn: form.startOn,
        days,
        reason: form.reason.trim(),
        ...(form.override && canOverride ? { override: { reason: form.overrideReason.trim() } } : {}),
      };
      return api<{ message: string }>(`${memberBillingPath(memberId)}/pause`, {
        method: 'POST',
        body,
        idempotencyKey: attempt.keyFor(body),
      });
    },
    onSuccess: (result) => {
      attempt.retire();
      onDone(result.message || t('membershipActions.pauseForm.done'));
    },
    onError: (error) => setShown(changeErrorText(t, error)),
  });

  const submit = (): void => {
    const problem = staffPauseProblem(t, wallet, form);
    if (problem) return setShown(problem);
    setShown(null);
    schedule.mutate();
  };

  const previewReady = Number.isInteger(days) && days > 0 && form.startOn >= wallet.today;
  return (
    <form
      className="flex flex-col gap-3.5 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p className="text-[12px] leading-relaxed text-foam-65">
        {wallet.allowed
          ? t('membershipActions.pause.wallet', {
              remaining: wallet.remainingDays,
              granted: wallet.grantedDays,
              used: wallet.usedDays,
              reserved: wallet.reservedDays,
            })
          : t('membershipActions.pause.notInPlan')}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label={t('membershipActions.pauseForm.start')}
          type="date"
          min={wallet.today}
          value={form.startOn}
          onChange={(event) => set({ startOn: event.target.value })}
          hint={t('membershipActions.pauseForm.startHint')}
        />
        <Field
          label={t('membershipActions.pauseForm.days')}
          type="number"
          inputMode="numeric"
          min={1}
          value={form.days}
          onChange={(event) => set({ days: event.target.value })}
        />
      </div>
      {previewReady ? (
        <p className="text-[12px]">
          {t('membershipActions.pauseForm.preview', {
            from: formatCalendarDate(addDays(form.startOn, 1)),
            back: formatCalendarDate(addDays(form.startOn, days + 1)),
          })}{' '}
          {wallet.extendsExpiry ? t('membershipActions.pauseForm.extends', { days }) : null}
        </p>
      ) : null}
      <TextAreaField label={t('membershipActions.pauseForm.reason')} value={form.reason} onChange={(event) => set({ reason: event.target.value })} />
      {canOverride ? (
        <div className="flex flex-col gap-2 border border-line p-3">
          <Checkbox
            label={t('membershipActions.pauseForm.override')}
            hint={t('membershipActions.pauseForm.overrideHint')}
            checked={form.override}
            onChange={(event) => set({ override: event.target.checked })}
          />
          {form.override ? (
            <TextAreaField
              label={t('membershipActions.pauseForm.overrideReason')}
              value={form.overrideReason}
              onChange={(event) => set({ overrideReason: event.target.value })}
            />
          ) : null}
        </div>
      ) : null}
      {shown ? (
        <p role="alert" className="text-[12px] text-chum">
          {shown}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t('membershipActions.close')}
        </Button>
        <Button variant="cta" size="md" type="submit" pending={schedule.isPending} pendingLabel={t('membershipActions.working')}>
          {t('membershipActions.pauseForm.submit')}
        </Button>
      </div>
    </form>
  );
}
