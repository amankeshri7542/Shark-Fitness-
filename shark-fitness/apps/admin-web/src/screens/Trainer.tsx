import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MyCommissionView, PtBookingView, TrainerClientsView, TrainerTodayView } from '@shark/contracts';
import { zonedDay } from '@shark/domain';
import { formatCalendarDate, formatMoney, formatTime } from '@shark/domain/format';
import { ApiError, api } from '../lib/api';
import { isNotLicensed } from '../lib/membership-changes';
import { moduleLabel, useT, type T } from '../lib/i18n';
import { useOnline } from '../lib/realtime';
import { useBranchScope, useBranchTimeZone, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { Button, Chip, EmptyState, ErrorState, Field, Label, PermissionState, Segmented, Skeleton, TextAreaField, type Tone } from '../ui/console';

/* ============================================================================
   The trainer console (S07), built for a phone held at 360 px: one column,
   no tables, every target at least 44 px. Today is where a trainer lands.

   - Today: my classes and PT sessions for the branch's day.
   - My clients: members assigned to me or training PT with me.
   - My commission: my own lines, read only.

   A client's page is screens/TrainerClient.tsx.
   ========================================================================= */

export const TRAINER_TABS = ['today', 'clients', 'commission'] as const;
export type TrainerTab = (typeof TRAINER_TABS)[number];
export interface TrainerSearch {
  tab: TrainerTab;
}

/** A calendar date (YYYY-MM-DD) in a zone. */
export function localIsoDate(timeZone: string, at = Date.now()): string {
  return zonedDay(at, timeZone);
}

/** The time now, refreshed every half minute, so a session becomes closable once it starts. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const PT_TONE: Record<string, Tone> = { booked: 'accent', attended: 'good', no_show: 'bad', cancelled: 'neutral', late_cancelled: 'warn' };

export function NotIncluded({ t, module }: { t: T; module: string }) {
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 p-4">
      <Label>{t('licence.notIncluded.title')}</Label>
      <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, module) })}</p>
    </div>
  );
}

export function LoadError({ t, title, error, onRetry }: { t: T; title: string; error: unknown; onRetry: () => void }) {
  if (isNotLicensed(error)) {
    const module = error instanceof ApiError && typeof error.details?.module === 'string' ? error.details.module : 'training';
    return <NotIncluded t={t} module={module} />;
  }
  return (
    <ErrorState
      title={title}
      body={error instanceof ApiError ? error.message : title}
      onRetry={onRetry}
      requestId={error instanceof ApiError ? error.requestId : undefined}
      error={error}
    />
  );
}

/**
 * One PT session as a card. A booked session that has started can be closed
 * here: attended or a no-show, with the session log the member will see. One
 * that has not started can be cancelled (K-67): staff cancellations always
 * give the member's credit back. `showDate` adds the day and the trainer, for
 * lists that span days (the PT desk).
 */
export function PtSessionCard({ session, timeZone, onClosed, showDate = false }: { session: PtBookingView; timeZone: string; onClosed?: () => void; showDate?: boolean }) {
  const t = useT();
  const online = useOnline();
  const canManage = usePermission('pt.manage');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const now = useMinuteClock();
  const started = Date.parse(session.startsAt) <= now;
  const open = session.state === 'booked' && session.source === 'booking';
  const closable = open && started;
  const cancellable = open && !started && canManage;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['trainer'] });
    void queryClient.invalidateQueries({ queryKey: ['ptdesk'] });
  };
  const close = useMutation({
    mutationFn: (outcome: 'attended' | 'no_show') =>
      api<{ booking: PtBookingView }>(`/admin/pt/bookings/${session.id}/complete`, { method: 'POST', body: { outcome, notes: notes.trim() || null } }),
    onSuccess: () => {
      setMessage(t('trainer.pt.closed'));
      refresh();
      onClosed?.();
    },
    onError: (error) => {
      const code = error instanceof ApiError ? error.details?.code : undefined;
      setMessage(code === 'PT_NOT_STARTED' ? t('trainer.pt.notStarted') : t('trainer.pt.failed'));
    },
  });
  const cancel = useMutation({
    mutationFn: () =>
      api<{ booking: PtBookingView }>(`/admin/pt/bookings/${session.id}/cancel`, { method: 'POST', body: { reason: reason.trim() || null } }),
    onSuccess: () => {
      setConfirmCancel(false);
      setMessage(t('trainer.pt.cancelled'));
      refresh();
      onClosed?.();
    },
    onError: (error) => setMessage(error instanceof ApiError ? error.message : t('trainer.pt.failed')),
  });
  const time = `${formatTime(session.startsAt, timeZone)}–${formatTime(session.endsAt, timeZone)}`;
  return (
    <li className="flex flex-col gap-2 border-b border-line p-3.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-utility text-[12px] font-semibold tracking-[0.08em]">
            {showDate ? t('trainer.pt.when', { date: formatCalendarDate(localIsoDate(timeZone, Date.parse(session.startsAt)), 'weekday'), time }) : time}
          </div>
          <div className="truncate text-[14px]">{session.memberName}</div>
          <div className="text-[11px] text-foam-45">
            {session.memberNo}
            {showDate ? ` · ${t('trainer.pt.with', { name: session.trainerName })}` : null}
          </div>
        </div>
        <Chip tone={PT_TONE[session.state] ?? 'neutral'}>{t('trainer.pt.state', { state: session.state })}</Chip>
      </div>
      {session.bookingNote ? <p className="text-[12px] leading-relaxed text-foam-65">{session.bookingNote}</p> : null}
      {session.notes ? <p className="text-[12px] leading-relaxed text-foam-65">{session.notes}</p> : null}
      {closable ? (
        <div className="flex flex-col gap-2">
          <TextAreaField label={t('trainer.pt.log')} hint={t('trainer.pt.logHint')} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <Button variant="cta" size="md" disabled={!online} pending={close.isPending} aria-label={t('trainer.pt.attendedLabel', { name: session.memberName })} onClick={() => close.mutate('attended')}>
              {t('trainer.pt.attended')}
            </Button>
            <Button variant="outline" size="md" disabled={!online || close.isPending} aria-label={t('trainer.pt.noShowLabel', { name: session.memberName })} onClick={() => close.mutate('no_show')}>
              {t('trainer.pt.noShow')}
            </Button>
          </div>
        </div>
      ) : null}
      {cancellable && !confirmCancel ? (
        <div>
          <Button variant="outline" size="md" disabled={!online} aria-label={t('trainer.pt.cancelLabel', { name: session.memberName })} onClick={() => { setMessage(null); setConfirmCancel(true); }}>
            {t('trainer.pt.cancel')}
          </Button>
        </div>
      ) : null}
      {cancellable && confirmCancel ? (
        <div className="flex flex-col gap-2">
          <TextAreaField label={t('trainer.pt.cancelReason')} hint={t('trainer.pt.cancelNote')} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <Button variant="danger" size="md" disabled={!online} pending={cancel.isPending} onClick={() => cancel.mutate()}>
              {t('trainer.pt.cancelConfirm')}
            </Button>
            <Button variant="outline" size="md" disabled={cancel.isPending} onClick={() => setConfirmCancel(false)}>
              {t('trainer.pt.cancelKeep')}
            </Button>
          </div>
        </div>
      ) : null}
      {message ? (
        <p role="status" className="text-[12px] text-foam-65">
          {message}
        </p>
      ) : null}
    </li>
  );
}

/** A calendar date moved by whole days (YYYY-MM-DD in, YYYY-MM-DD out). */
export function shiftIsoDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * Today, or another day the trainer moves to (K-67): a booked session ahead
 * can be looked at, and cancelled, before its day. No date asks the server
 * for the branch's today.
 */
function TodayTab() {
  const t = useT();
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [date, setDate] = useState<string | null>(null);
  const today = useQuery({
    queryKey: ['trainer', 'today', branchId, date],
    queryFn: () => api<TrainerTodayView>(date ? `/admin/trainer/today?date=${date}` : '/admin/trainer/today', { branchId }),
  });
  const shown = date ?? today.data?.date ?? localIsoDate(timeZone);
  const nav = (
    <div className="flex flex-wrap items-end gap-2 border-b border-line p-3.5">
      <Button variant="outline" size="md" aria-label={t('trainer.today.prev')} onClick={() => setDate(shiftIsoDate(shown, -1))}>
        ‹
      </Button>
      <Field
        label={t('trainer.today.day')}
        type="date"
        className="flex-1"
        value={shown}
        // A half-typed date is not a day: keep the one on screen until it is.
        onChange={(event) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) setDate(event.target.value);
        }}
      />
      <Button variant="outline" size="md" aria-label={t('trainer.today.next')} onClick={() => setDate(shiftIsoDate(shown, 1))}>
        ›
      </Button>
      {date ? (
        <Button variant="ghost" size="md" onClick={() => setDate(null)}>
          {t('trainer.today.backToToday')}
        </Button>
      ) : null}
    </div>
  );
  if (today.isLoading) {
    return (
      <div className="flex flex-col">
        {nav}
        <div className="flex flex-col gap-2 p-3.5" aria-label={t('trainer.today.loading')}>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      </div>
    );
  }
  if (today.error || !today.data) {
    return (
      <div className="flex flex-col">
        {nav}
        <LoadError t={t} title={t('trainer.today.error')} error={today.error} onRetry={() => void today.refetch()} />
      </div>
    );
  }
  const day = today.data;
  const zone = day.timeZone || timeZone;
  const nothing = day.classes.length === 0 && (day.ptSessions?.length ?? 0) === 0;
  return (
    <div className="flex flex-col">
      {nav}
      <p className="border-b border-line px-3.5 py-2 font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">
        {t('trainer.today.date', { date: formatCalendarDate(day.date, 'medium') })}
      </p>
      {nothing && day.classesLicensed && day.ptLicensed ? <EmptyState title={t('trainer.today.empty.title')} body={t('trainer.today.empty.body')} /> : null}
      <section aria-labelledby="trainer-classes">
        <h2 id="trainer-classes" className="px-3.5 pt-3">
          <Label>{t('trainer.today.classes')}</Label>
        </h2>
        {!day.classesLicensed ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('trainer.today.classesOff')}</p>
        ) : day.classes.length === 0 ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('trainer.today.classesEmpty')}</p>
        ) : (
          <ul>
            {day.classes.map((row) => (
              <li key={row.id} className="flex items-center gap-2 border-b border-line p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="font-utility text-[12px] font-semibold tracking-[0.08em]">
                    {formatTime(row.startsAt, zone)}–{formatTime(row.endsAt, zone)}
                  </div>
                  <div className="truncate text-[14px]">{row.name}</div>
                  <div className="text-[11px] text-foam-45">{t('trainer.today.classBooked', { booked: row.booked, capacity: row.capacity })}</div>
                </div>
                {row.substitute ? <Chip tone="warn">{t('trainer.today.covering')}</Chip> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="trainer-pt">
        <h2 id="trainer-pt" className="px-3.5 pt-3">
          <Label>{t('trainer.today.pt')}</Label>
        </h2>
        {day.ptSessions === null ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('trainer.today.ptOff')}</p>
        ) : day.ptSessions.length === 0 ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('trainer.today.ptEmpty')}</p>
        ) : (
          <ul>
            {day.ptSessions.map((session) => (
              <PtSessionCard key={session.id} session={session} timeZone={zone} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ClientsTab() {
  const t = useT();
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const clients = useQuery({
    queryKey: ['trainer', 'clients', branchId],
    queryFn: () => api<TrainerClientsView>('/admin/trainer/clients', { branchId }),
  });
  if (clients.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('trainer.clients.loading')}>
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  }
  if (clients.error || !clients.data) return <LoadError t={t} title={t('trainer.clients.error')} error={clients.error} onRetry={() => void clients.refetch()} />;
  if (clients.data.items.length === 0) return <EmptyState title={t('trainer.clients.empty.title')} body={t('trainer.clients.empty.body')} />;
  return (
    <ul>
      {clients.data.items.map((row) => (
        <li key={row.memberId} className="border-b border-line">
          <Link
            to="/trainer/clients/$memberId"
            params={{ memberId: row.memberId }}
            aria-label={t('trainer.clients.open', { name: row.name })}
            className="flex min-h-11 flex-col gap-1 p-3.5 hover:bg-wash-sonar"
          >
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[14px]">{row.name}</span>
              {row.via.map((via) => (
                <Chip key={via} tone={via === 'pt' ? 'accent' : 'neutral'}>
                  {t('trainer.clients.via', { via })}
                </Chip>
              ))}
            </div>
            <span className="text-[11px] text-foam-45">
              {row.memberNo} · {row.activeProgram ? t('trainer.clients.program', { name: row.activeProgram }) : t('trainer.clients.noProgram')}
            </span>
            {row.nextPtAt ? <span className="text-[11px] text-foam-65">{t('trainer.clients.nextPt', { time: `${formatCalendarDate(localIsoDate(timeZone, Date.parse(row.nextPtAt)), 'short')} ${formatTime(row.nextPtAt, timeZone)}` })}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function monthRange(timeZone: string, monthsBack: number): { periodStart: string; periodEnd: string } {
  const [year, month] = localIsoDate(timeZone).split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(year, month - 1 - monthsBack, 1));
  const last = new Date(Date.UTC(year, month - monthsBack, 0));
  return { periodStart: first.toISOString().slice(0, 10), periodEnd: last.toISOString().slice(0, 10) };
}

/** My commission: read only, my own lines. Also on a client's page. */
export function MyCommission() {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const [period, setPeriod] = useState<'this' | 'last'>('this');
  const range = monthRange(timeZone, period === 'this' ? 0 : 1);
  const mine = useQuery({
    queryKey: ['trainer', 'commission', range.periodStart],
    queryFn: () => api<MyCommissionView>(`/admin/staff/commission/mine?periodStart=${range.periodStart}&periodEnd=${range.periodEnd}`),
  });
  let body: React.ReactNode;
  if (mine.isLoading) {
    body = (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('trainer.commission.loading')}>
        <Skeleton className="h-16" />
      </div>
    );
  } else if (mine.error || !mine.data) {
    body =
      mine.error instanceof ApiError && mine.error.status === 412 ? (
        <p className="p-4 text-[13px] text-foam-65">{t('trainer.commission.noStaff')}</p>
      ) : (
        <LoadError t={t} title={t('trainer.commission.error')} error={mine.error} onRetry={() => void mine.refetch()} />
      );
  } else {
    const view = mine.data;
    body = (
      <>
        <dl className="grid grid-cols-2 gap-px border-b border-line bg-line">
          {(
            [
              ['pending', view.pendingMinor],
              ['approved', view.approvedMinor],
              ['paid', view.paidMinor],
              ['total', view.totalMinor],
            ] as const
          ).map(([key, minor]) => (
            <div key={key} className="bg-hull p-3.5">
              <dt>
                <Label>{t(`trainer.commission.${key}`)}</Label>
              </dt>
              <dd className="mt-1 font-display text-[20px]">{formatMoney(minor, view.currency)}</dd>
            </div>
          ))}
        </dl>
        {view.lines.length === 0 ? (
          <EmptyState title={t('trainer.commission.empty.title')} body={t('trainer.commission.empty.body')} />
        ) : (
          <ul>
            {view.lines.map((line) => (
              <li key={line.id} className="flex items-center gap-2 border-b border-line p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px]">{t('trainer.commission.kind', { kind: line.kind })}</div>
                  <div className="text-[11px] text-foam-45">{t('trainer.commission.line', { rate: line.ratePct, basis: formatMoney(line.basisMinor, view.currency) })}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-utility text-[13px] font-semibold">{formatMoney(line.amountMinor, view.currency)}</span>
                  <Chip tone={line.state === 'paid' ? 'good' : line.state === 'reversed' ? 'bad' : 'neutral'}>{t('trainer.commission.state', { state: line.state })}</Chip>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="p-3.5 text-[11px] text-foam-45">{view.note}</p>
      </>
    );
  }
  return (
    <div className="flex flex-col">
      <div className="border-b border-line p-3.5">
        <Segmented<'this' | 'last'>
          label={t('trainer.commission.period')}
          size="md"
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'this', label: t('trainer.commission.thisMonth') },
            { value: 'last', label: t('trainer.commission.lastMonth') },
          ]}
        />
      </div>
      {body}
    </div>
  );
}

export default function TrainerScreen() {
  const t = useT();
  const canUse = usePermission('staff.commission.own');
  const canClients = usePermission('training.view');
  const online = useOnline();
  const search = useSearch({ strict: false }) as Partial<TrainerSearch>;
  const navigate = useNavigate();
  const tab: TrainerTab = TRAINER_TABS.includes(search.tab as TrainerTab) ? (search.tab as TrainerTab) : 'today';

  if (!canUse) {
    return (
      <Page title={t('trainer.title')}>
        <PermissionState what={t('trainer.noPermission')} />
      </Page>
    );
  }
  const tabs = TRAINER_TABS.filter((key) => key !== 'clients' || canClients);
  return (
    <Page title={t(`trainer.tabs.${tab}`)} kicker={t('trainer.kicker')}>
      <div className="mx-auto flex w-full max-w-[640px] flex-col">
        <div className="border-b border-line p-3.5">
          <Segmented<TrainerTab>
            label={t('trainer.tabs.label')}
            size="md"
            value={tab}
            onChange={(next) => void navigate({ to: '/trainer', search: { tab: next } as never })}
            options={tabs.map((value) => ({ value, label: t(`trainer.tabs.${value}`) }))}
          />
        </div>
        {!online ? (
          <p role="status" className="border-b border-line bg-wash-flare px-3.5 py-2 text-[12px]">
            {t('trainer.offline')}
          </p>
        ) : null}
        {tab === 'today' ? <TodayTab /> : tab === 'clients' && canClients ? <ClientsTab /> : tab === 'commission' ? <MyCommission /> : <TodayTab />}
      </div>
    </Page>
  );
}
