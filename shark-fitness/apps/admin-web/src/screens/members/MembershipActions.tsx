import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreditNoteRecord, MembershipChangeRecord, PauseRecord, PauseWallet } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { moduleLabel, useT, type MessageKey } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, isNotLicensed, memberBillingPath } from '../../lib/membership-changes';
import { useAdmin, usePermission } from '../../lib/store';
import { Button, Chip, EmptyState, ErrorState, Label, Panel, Skeleton, type Tone } from '../../ui/console';
import { PauseSheet } from './PauseSheet';
import { PlanChangeSheet } from './PlanChangeSheet';
import { BranchTransferSheet, PersonTransferSheet } from './TransferSheets';

/* ============================================================================
   Membership actions on the member page (S04): the pause-days wallet and the
   pause in hand, moving the membership to another branch or another person,
   changing plan, and the record of every change and credit note.

   Every rule is the plan's, frozen when the member bought it, and the server
   decides: these controls only ask. Billing is a licensed module and Members
   is not, so a gym without Billing sees a plain line here and the rest of the
   member page stays.
   ========================================================================= */

type Sheet = 'pause' | 'branch' | 'person' | 'plan' | null;

export function MembershipActions({ memberId, memberName }: { memberId: string; memberName: string }) {
  const t = useT();
  const canManage = usePermission('membership.manage');
  const modules = useAdmin((s) => s.viewer?.modules);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [done, setDone] = useState<string | null>(null);
  const client = useQueryClient();
  const title = t('membershipActions.title');

  if (modules && !modules.includes('billing')) {
    return (
      <Panel title={title} className="border-b border-line">
        <NotLicensedLine />
      </Panel>
    );
  }
  if (!canManage) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col items-start gap-1.5 p-3.5">
          <Label>{t('membershipActions.noPermission.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('membershipActions.noPermission.body')}</p>
        </div>
      </Panel>
    );
  }

  const finished = (message: string): void => {
    setSheet(null);
    setDone(message);
    for (const key of [
      MEMBERSHIP_CHANGE_KEYS.pause(memberId),
      MEMBERSHIP_CHANGE_KEYS.changes(memberId),
      MEMBERSHIP_CHANGE_KEYS.creditNotes(memberId),
      ['member', memberId],
      ['members'],
    ]) {
      void client.invalidateQueries({ queryKey: key });
    }
  };

  return (
    <Panel title={title} className="border-b border-line">
      <div className="flex flex-col gap-4 p-3.5">
        <p className="max-w-[70ch] text-[12px] leading-relaxed text-foam-65">{t('membershipActions.intro')}</p>
        {done ? (
          <p role="status" className="border border-kelp bg-wash-kelp px-3 py-2 text-[12px]">
            {done}
          </p>
        ) : null}
        <PauseBlock memberId={memberId} onSchedule={() => setSheet('pause')} onDone={finished} />
        <div className="flex flex-col gap-2">
          <Label>{t('membershipActions.move.title')}</Label>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="md" onClick={() => setSheet('branch')}>
              {t('membershipActions.move.branch')}
            </Button>
            <Button variant="outline" size="md" onClick={() => setSheet('person')}>
              {t('membershipActions.move.person')}
            </Button>
            <Button variant="outline" size="md" onClick={() => setSheet('plan')}>
              {t('membershipActions.move.plan')}
            </Button>
          </div>
        </div>
        <ChangeHistory memberId={memberId} />
        <CreditNotes memberId={memberId} />
      </div>

      {sheet === 'pause' ? <PauseSheet memberId={memberId} onClose={() => setSheet(null)} onDone={finished} /> : null}
      {sheet === 'branch' ? <BranchTransferSheet memberId={memberId} onClose={() => setSheet(null)} onDone={finished} /> : null}
      {sheet === 'person' ? (
        <PersonTransferSheet memberId={memberId} memberName={memberName} onClose={() => setSheet(null)} onDone={finished} />
      ) : null}
      {sheet === 'plan' ? <PlanChangeSheet memberId={memberId} onClose={() => setSheet(null)} onDone={finished} /> : null}
    </Panel>
  );
}

export function NotLicensedLine() {
  const t = useT();
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 p-3.5">
      <Label>{t('licence.notIncluded.title')}</Label>
      <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'billing') })}</p>
    </div>
  );
}

/** A failed read inside the panel: not licensed, nothing current, or an error with a retry. */
export function ReadFailure({ error, title, onRetry }: { error: unknown; title: string; onRetry: () => void }) {
  const t = useT();
  if (isNotLicensed(error)) return <NotLicensedLine />;
  if (error instanceof ApiError && error.status === 404) {
    return <p className="text-[12px] text-foam-65">{t('membershipActions.noMembership')}</p>;
  }
  if (error instanceof ApiError && error.status === 403) {
    return <p className="text-[12px] text-foam-65">{t('membershipActions.forbidden')}</p>;
  }
  return (
    <ErrorState
      title={title}
      body={error instanceof ApiError ? error.message : t('membershipActions.error.body')}
      {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
      onRetry={onRetry}
      error={error}
    />
  );
}

const PAUSE_TONE: Record<PauseRecord['state'], Tone> = {
  scheduled: 'accent',
  active: 'warn',
  completed: 'neutral',
  resumed_early: 'neutral',
  cancelled: 'neutral',
};

const PAUSE_STATE: Record<PauseRecord['state'], MessageKey> = {
  scheduled: 'membershipActions.pause.state.scheduled',
  active: 'membershipActions.pause.state.active',
  completed: 'membershipActions.pause.state.completed',
  resumed_early: 'membershipActions.pause.state.resumedEarly',
  cancelled: 'membershipActions.pause.state.cancelled',
};

function PauseBlock({ memberId, onSchedule, onDone }: { memberId: string; onSchedule: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const canOverride = usePermission('membership.override');
  const [confirming, setConfirming] = useState<'cancel' | 'resume' | null>(null);
  const attempt = useIdempotentAttempt('staff-pause-resume', memberId);
  const query = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.pause(memberId),
    queryFn: () => api<PauseWallet>(`${memberBillingPath(memberId)}/pause`),
  });

  const cancel = useMutation({
    mutationFn: () => api<{ message: string }>(`${memberBillingPath(memberId)}/pause`, { method: 'DELETE' }),
    onSuccess: (result) => {
      setConfirming(null);
      onDone(result.message || t('membershipActions.pause.cancelled'));
    },
  });
  const resume = useMutation({
    // One key per pause: a retry of an unanswered resume replays the first.
    mutationFn: (pauseId: string) =>
      api<{ message: string; daysReturned: number }>(`${memberBillingPath(memberId)}/pause/resume`, {
        method: 'POST',
        body: {},
        idempotencyKey: attempt.keyFor({ pauseId }),
      }),
    onSuccess: (result) => {
      attempt.retire();
      setConfirming(null);
      onDone(t('membershipActions.pause.resumed', { days: result.daysReturned }));
    },
  });
  const failure = cancel.error ?? resume.error;

  return (
    <section aria-labelledby={`pause-${memberId}`} className="flex flex-col gap-2">
      <Label>
        <span id={`pause-${memberId}`}>{t('membershipActions.pause.title')}</span>
      </Label>
      {query.isLoading ? (
        <div aria-busy="true" aria-label={t('membershipActions.loading')} className="flex flex-col gap-2">
          <Skeleton className="h-10" />
        </div>
      ) : query.error || !query.data ? (
        <ReadFailure error={query.error} title={t('membershipActions.pause.error')} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <WalletLine wallet={query.data} />
          {query.data.current?.state === 'scheduled' ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span>
                {t('membershipActions.pause.scheduled', {
                  from: formatCalendarDate(query.data.current.pausedFrom),
                  back: formatCalendarDate(query.data.current.resumesOn),
                  days: query.data.current.days,
                })}
              </span>
              {confirming === 'cancel' ? (
                <>
                  <Button variant="danger" pending={cancel.isPending} onClick={() => cancel.mutate()}>
                    {t('membershipActions.pause.cancelConfirm')}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>
                    {t('membershipActions.keep')}
                  </Button>
                </>
              ) : (
                <Button variant="outline" onClick={() => setConfirming('cancel')}>
                  {t('membershipActions.pause.cancel')}
                </Button>
              )}
            </div>
          ) : query.data.current?.state === 'active' ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span>
                {t('membershipActions.pause.running', {
                  from: formatCalendarDate(query.data.current.pausedFrom),
                  back: formatCalendarDate(query.data.current.resumesOn),
                })}
              </span>
              {confirming === 'resume' ? (
                <>
                  <Button variant="cta" pending={resume.isPending} onClick={() => resume.mutate(query.data.current!.id)}>
                    {t('membershipActions.pause.resumeConfirm')}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>
                    {t('membershipActions.keep')}
                  </Button>
                </>
              ) : (
                <Button variant="outline" onClick={() => setConfirming('resume')}>
                  {t('membershipActions.pause.resume')}
                </Button>
              )}
            </div>
          ) : query.data.allowed || canOverride ? (
            <div>
              <Button variant="outline" size="md" onClick={onSchedule}>
                {t('membershipActions.pause.schedule')}
              </Button>
            </div>
          ) : null}
          {failure ? (
            <p role="alert" className="text-[12px] text-chum">
              {changeErrorText(t, failure)}
            </p>
          ) : null}
          {query.data.history.length > 0 ? (
            <ul className="flex flex-col gap-1 text-[12px] text-foam-65" aria-label={t('membershipActions.pause.history')}>
              {query.data.history.map((pause) => (
                <li key={pause.id} className="flex flex-wrap items-center gap-2">
                  <Chip tone={PAUSE_TONE[pause.state]}>{t(PAUSE_STATE[pause.state])}</Chip>
                  <span>
                    {t('membershipActions.pause.historyLine', {
                      from: formatCalendarDate(pause.pausedFrom),
                      days: pause.daysUsed ?? pause.days,
                    })}
                  </span>
                  {pause.override ? <span className="text-flare">{t('membershipActions.pause.overridden')}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

function WalletLine({ wallet }: { wallet: PauseWallet }) {
  const t = useT();
  if (!wallet.allowed) return <p className="text-[12px] text-foam-65">{t('membershipActions.pause.notInPlan')}</p>;
  return (
    <p className="text-[12px] text-foam-65">
      {t('membershipActions.pause.wallet', {
        remaining: wallet.remainingDays,
        granted: wallet.grantedDays,
        used: wallet.usedDays,
        reserved: wallet.reservedDays,
      })}{' '}
      {wallet.minDaysPerPause > 1 ? t('membershipActions.pause.minimum', { days: wallet.minDaysPerPause }) : null}
    </p>
  );
}

const CHANGE_KIND: Record<MembershipChangeRecord['kind'], MessageKey> = {
  branch_transfer: 'membershipActions.history.kind.branch',
  person_transfer: 'membershipActions.history.kind.person',
  plan_change: 'membershipActions.history.kind.plan',
};

function ChangeHistory({ memberId }: { memberId: string }) {
  const t = useT();
  const branches = useAdmin((s) => s.branches);
  const branchName = (id: string | null): string => (id ? (branches.find((branch) => branch.id === id)?.name ?? id) : '—');
  const query = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.changes(memberId),
    queryFn: () => api<{ items: MembershipChangeRecord[] }>(`${memberBillingPath(memberId)}/membership-changes`),
  });
  return (
    <section className="flex flex-col gap-2">
      <Label>{t('membershipActions.history.title')}</Label>
      {query.isLoading ? (
        <Skeleton className="h-10" />
      ) : query.error || !query.data ? (
        <ReadFailure error={query.error} title={t('membershipActions.history.error')} onRetry={() => void query.refetch()} />
      ) : query.data.items.length === 0 ? (
        <p className="text-[12px] text-foam-65">{t('membershipActions.history.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line border border-line text-[12px]">
          {query.data.items.map((change) => (
            <li key={change.id} className="flex flex-col gap-0.5 px-3 py-2">
              <span className="flex flex-wrap items-center gap-2">
                <Chip tone="accent">{t(CHANGE_KIND[change.kind])}</Chip>
                <span>{formatCalendarDate(change.effectiveOn)}</span>
                {change.kind === 'branch_transfer' ? (
                  <span>{t('membershipActions.history.branches', { from: branchName(change.fromBranchId), to: branchName(change.toBranchId) })}</span>
                ) : null}
              </span>
              <span className="text-foam-65">
                {t('membershipActions.history.money', {
                  charge: formatMoney(change.chargeMinor + change.feeMinor),
                  credit: formatMoney(change.creditMinor),
                })}
              </span>
              <span className="text-foam-45">{t('membershipActions.history.by', { name: change.actorName, reason: change.reason })}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CreditNotes({ memberId }: { memberId: string }) {
  const t = useT();
  const canView = usePermission('billing.view');
  const query = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.creditNotes(memberId),
    queryFn: () => api<{ items: CreditNoteRecord[] }>(`${memberBillingPath(memberId)}/credit-notes`),
    enabled: canView,
  });
  return (
    <section className="flex flex-col gap-2">
      <Label>{t('membershipActions.creditNotes.title')}</Label>
      {!canView ? (
        <p className="text-[12px] text-foam-65">{t('membershipActions.creditNotes.noPermission')}</p>
      ) : query.isLoading ? (
        <Skeleton className="h-10" />
      ) : query.error || !query.data ? (
        <ReadFailure error={query.error} title={t('membershipActions.creditNotes.error')} onRetry={() => void query.refetch()} />
      ) : query.data.items.length === 0 ? (
        <EmptyState title={t('membershipActions.creditNotes.empty.title')} body={t('membershipActions.creditNotes.empty.body')} />
      ) : (
        <ul className="flex flex-col divide-y divide-line border border-line text-[12px]">
          {query.data.items.map((note) => (
            <li key={note.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
              <span>
                <span className="font-utility text-[11px] uppercase tracking-[0.1em]">{note.number}</span>{' '}
                <span className="text-foam-65">
                  {t('membershipActions.creditNotes.against', { invoice: note.invoiceNumber, date: formatCalendarDate(note.issuedOn) })}
                </span>
              </span>
              <span className="font-display text-[13px]">{formatMoney(note.totalMinor, note.currency)}</span>
              <span className="w-full text-foam-45">{note.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
