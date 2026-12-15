import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PtBookingView, PtOpenSlots } from '@shark/contracts';
import { formatCalendarDate, formatDate, formatTime } from '../lib/format';
import { ApiError, OfflineError, api, idempotencyKey } from '../lib/api';
import { usePtT, type PtMessageKey, type PtT } from '../lib/i18n-pt';
import { useOnline } from '../lib/realtime';
import { useActiveBranch, useMemberTimeZone, useSession } from '../lib/store';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Sheet } from '../ui/Sheet';
import { NotLicensedState } from '../ui/NotLicensed';
import { Button, Chip, Display, EmptyState, ErrorState, Label, Panel, SectionRule, Skeleton, cx, type Tone } from '../ui/primitives';

/* ============================================================================
   Personal training for the member (S07, K-66): choose a trainer at my
   branch, see their open times for the next week, book one (a PT credit is
   held for it at once), and see or cancel my sessions.

   The server decides everything: which trainers can be booked, which times
   are open (the gym's minimum notice is applied there), whether a credit
   covers the trainer, and what a cancellation does with the credit. The app
   shows the member's credits per trainer up front so a refusal is rarely a
   surprise, and names each refusal in the member's language with the
   server's sentence as the detail. Times are the branch's own clock.
   ========================================================================= */

interface TrainersPayload {
  branchId: string;
  items: Array<{ trainerId: string; name: string }>;
}

interface MyPt {
  items: PtBookingView[];
  credits: { usable: number; byTrainer: Array<{ trainerId: string | null; usable: number }> };
}

/** How many days ahead the screen offers (the API allows up to 28). */
const DAYS_AHEAD = 7;

const REFUSALS: Record<string, PtMessageKey> = {
  PT_NO_CREDIT: 'pt.refusal.noCredit',
  PT_CREDIT_BOUND_TO_OTHER_TRAINER: 'pt.refusal.boundToOther',
  PT_CREDIT_EXPIRES_BEFORE_SESSION: 'pt.refusal.expiresBefore',
  PT_SLOT_UNAVAILABLE: 'pt.refusal.slotTaken',
  PT_TRAINER_DOUBLE_BOOKED: 'pt.refusal.slotTaken',
  PT_MEMBER_DOUBLE_BOOKED: 'pt.refusal.doubleBooked',
  PT_BRANCH_NOT_MEMBERS: 'pt.refusal.branch',
  PT_TRAINER_NOT_AT_BRANCH: 'pt.refusal.branch',
};

interface Failure {
  title: string;
  body: string | null;
}

/** A refused booking, named in the member's language; the server's sentence is the detail. */
export function bookingFailure(t: PtT, error: unknown): Failure {
  if (error instanceof OfflineError) return { title: t('pt.refusal.offline'), body: null };
  if (!(error instanceof ApiError)) return { title: t('pt.refusal.generic'), body: null };
  const code = typeof error.details.code === 'string' ? error.details.code : error.code;
  return { title: t(REFUSALS[code] ?? 'pt.refusal.generic'), body: error.message };
}

const STATE_TONE: Record<string, Tone> = { booked: 'accent', attended: 'good', no_show: 'bad', cancelled: 'neutral', late_cancelled: 'warn' };

function isNotLicensed(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'MODULE_NOT_LICENSED';
}

/** Credits that can pay for a session with this trainer: their own pack's, and any unbound. */
export function creditsFor(credits: MyPt['credits'], trainerId: string): number {
  return credits.byTrainer.filter((row) => row.trainerId === null || row.trainerId === trainerId).reduce((sum, row) => sum + row.usable, 0);
}

interface PendingBooking {
  trainerId: string;
  trainerName: string;
  branchId: string;
  startsAt: string;
  timeZone: string;
  /** One key per confirmation: a retry of the same tap is answered with the same booking. */
  key: string;
}

export default function PtScreen() {
  const t = usePtT();
  const online = useOnline();
  const queryClient = useQueryClient();
  const activeBranch = useActiveBranch();
  const branches = useSession((s) => s.branches);
  const memberZone = useMemberTimeZone();
  const [chosenTrainer, setChosenTrainer] = useState<string | null>(null);
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingBooking | null>(null);
  const [note, setNote] = useState('');
  const [cancelling, setCancelling] = useState<PtBookingView | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  const branchQuery = activeBranch ? `?branchId=${encodeURIComponent(activeBranch.id)}` : '';
  const trainers = useQuery({
    queryKey: ['pt', 'trainers', activeBranch?.id ?? null],
    queryFn: () => api<TrainersPayload>(`/member/pt/trainers${branchQuery}`),
  });
  const mine = useQuery({ queryKey: ['pt', 'bookings'], queryFn: () => api<MyPt>('/member/pt/bookings') });

  const trainerList = trainers.data?.items ?? [];
  const trainer = trainerList.find((row) => row.trainerId === chosenTrainer) ?? trainerList[0] ?? null;
  const branchId = trainers.data?.branchId ?? activeBranch?.id ?? '';
  const slots = useQuery({
    enabled: Boolean(trainer && branchId),
    queryKey: ['pt', 'slots', trainer?.trainerId ?? null, branchId],
    queryFn: () =>
      api<PtOpenSlots>(
        `/member/pt/availability?trainerId=${encodeURIComponent(trainer!.trainerId)}&branchId=${encodeURIComponent(branchId)}&days=${DAYS_AHEAD}`,
      ),
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['pt'] });
  };

  const book = useMutation({
    mutationFn: (input: PendingBooking) =>
      api<{ booking: PtBookingView; replayed: boolean }>('/member/pt/bookings', {
        method: 'POST',
        body: { trainerId: input.trainerId, branchId: input.branchId, startsAt: input.startsAt, note: note.trim() || null },
        idempotencyKey: input.key,
      }),
    onMutate: () => {
      setFailure(null);
      setNotice(null);
    },
    onSuccess: (_result, input) => {
      setPending(null);
      setNote('');
      setNotice(
        t('pt.booked', {
          date: formatDate(input.startsAt, input.timeZone, 'weekday'),
          time: formatTime(input.startsAt, input.timeZone),
          name: input.trainerName,
        }),
      );
      refresh();
    },
    onError: (error) => {
      setPending(null);
      setFailure(bookingFailure(t, error));
      // A time someone else just took disappears on the next look.
      refresh();
    },
  });

  const cancel = useMutation({
    mutationFn: (input: { id: string; reason: string | null }) =>
      api<{ booking: PtBookingView }>(`/member/pt/bookings/${encodeURIComponent(input.id)}/cancel`, { method: 'POST', body: { reason: input.reason } }),
    onMutate: () => {
      setFailure(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      setCancelling(null);
      setReason('');
      setNotice(result.booking.creditState === 'forfeited' ? t('pt.cancelled.forfeited') : t('pt.cancelled.refunded'));
      refresh();
    },
    onError: (error) => {
      setCancelling(null);
      setFailure({ title: t('pt.cancel.failed'), body: error instanceof ApiError ? error.message : error instanceof OfflineError ? t('pt.offline.body') : null });
      refresh();
    },
  });

  if (trainers.isLoading || mine.isLoading) return <PtSkeleton label={t('pt.loading')} />;

  const loadError = trainers.error ?? mine.error;
  if (loadError || !trainers.data || !mine.data) {
    if (isNotLicensed(loadError)) return <NotLicensedState />;
    const offline = loadError instanceof OfflineError || !online;
    return (
      <ScreenBody>
        <Stack>
          <Display size="lg">{t('pt.title')}</Display>
          <ErrorState error={loadError}
            title={offline ? t('pt.offline.title') : t('pt.error.title')}
            body={offline ? t('pt.offline.body') : t('pt.error.body')}
            retryLabel={t('pt.retry')}
            onRetry={() => {
              void trainers.refetch();
              void mine.refetch();
            }}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const { credits } = mine.data;
  const nameOf = (trainerId: string): string | null => trainerList.find((row) => row.trainerId === trainerId)?.name ?? mine.data.items.find((row) => row.trainerId === trainerId)?.trainerName ?? null;
  const zoneOf = (bookingBranchId: string): string => branches.find((row) => row.id === bookingBranchId)?.timezone ?? memberZone;
  const covering = trainer ? creditsFor(credits, trainer.trainerId) : 0;
  const canBook = online && covering > 0;

  // "Upcoming" is judged at the moment the list was read: a refetch moves it on.
  const nowMs = mine.dataUpdatedAt;
  const upcoming = mine.data.items
    .filter((row) => row.state === 'booked' && Date.parse(row.endsAt) > nowMs)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const past = mine.data.items.filter((row) => !upcoming.includes(row)).slice(0, 5);

  const days = slots.data?.days ?? [];
  const day = days.find((row) => row.date === chosenDay) ?? days.find((row) => row.slots.length > 0) ?? days[0] ?? null;
  const zone = slots.data?.timeZone ?? memberZone;

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('pt.title')}</Display>

          {!online ? (
            <Panel tone="warn" className="p-3" role="status">
              <Label className="text-flare">{t('pt.offline.title')}</Label>
              <p className="mt-1 text-[13px] leading-relaxed text-foam-80">{t('pt.offline.body')}</p>
            </Panel>
          ) : null}

          {notice ? (
            <Panel tone="good" className="p-3" role="status">
              <p className="text-[13px] leading-relaxed text-foam-80">{notice}</p>
            </Panel>
          ) : null}

          {failure ? (
            <Panel tone="bad" className="p-3" role="alert">
              <Label className="text-chum">{failure.title}</Label>
              {failure.body ? <p className="mt-1 text-[13px] leading-relaxed text-foam-80">{failure.body}</p> : null}
            </Panel>
          ) : null}

          <CreditsPanel t={t} credits={credits} nameOf={nameOf} />

          <section aria-labelledby="pt-upcoming">
            <SectionRule>
              <span id="pt-upcoming">{t('pt.upcoming.title')}</span>
            </SectionRule>
            {upcoming.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('pt.upcoming.empty')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {upcoming.map((row) => (
                  <SessionRow
                    key={row.id}
                    t={t}
                    session={row}
                    timeZone={zoneOf(row.branchId)}
                    onCancel={online ? () => setCancelling(row) : undefined}
                    busy={cancel.isPending}
                  />
                ))}
              </ul>
            )}
          </section>

          {trainerList.length === 0 ? (
            <EmptyState title={t('pt.trainers.empty.title')} body={t('pt.trainers.empty.body')} />
          ) : (
            <section aria-labelledby="pt-book" className="flex flex-col gap-3">
              <div role="group" aria-labelledby="pt-book">
                <SectionRule>
                  <span id="pt-book">{t('pt.trainers.label')}</span>
                </SectionRule>
                <div className="flex flex-wrap gap-2">
                  {trainerList.map((row) => {
                    const active = row.trainerId === trainer?.trainerId;
                    return (
                      <button
                        key={row.trainerId}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setChosenTrainer(row.trainerId);
                          setChosenDay(null);
                        }}
                        className={cx(
                          'min-h-11 border px-3 font-utility text-[12px] font-semibold uppercase tracking-[0.1em] transition-colors',
                          active ? 'border-sonar bg-sonar text-on-accent' : 'border-line text-foam-65 hover:text-foam',
                        )}
                      >
                        {row.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {trainer && covering === 0 ? (
                <Panel tone="warn" className="p-3">
                  <p className="text-[13px] leading-relaxed text-foam-80">
                    {credits.usable > 0 ? t('pt.credits.boundElsewhere', { name: trainer.name }) : t('pt.credits.none')}
                  </p>
                </Panel>
              ) : null}

              {trainer ? (
                slots.isLoading ? (
                  <div role="status" aria-label={t('pt.slots.loading')} className="flex flex-col gap-2">
                    <Skeleton className="h-[58px] w-full" />
                    <Skeleton className="h-24 w-full" />
                  </div>
                ) : slots.error || !slots.data ? (
                  <ErrorState error={slots.error} title={t('pt.slots.error')} body={t('pt.error.body')} retryLabel={t('pt.retry')} onRetry={() => void slots.refetch()} />
                ) : (
                  <>
                    <div role="group" aria-label={t('pt.days.label')} className="-mx-4 overflow-x-auto px-4 sf-hide-scroll">
                      <div className="flex min-w-max border border-line">
                        {days.map((row, index) => {
                          const active = row.date === day?.date;
                          return (
                            <button
                              key={row.date}
                              type="button"
                              data-date={row.date}
                              aria-pressed={active}
                              aria-label={t('pt.day.option', { date: formatCalendarDate(row.date, 'weekdayLong'), count: row.slots.length })}
                              onClick={() => setChosenDay(row.date)}
                              className={cx(
                                'min-h-[58px] w-[58px] flex-none px-1 py-2 transition-colors',
                                index > 0 && 'border-l border-line',
                                active ? 'bg-sonar text-on-accent' : 'text-foam-65 hover:text-foam',
                                row.slots.length === 0 && !active && 'opacity-50',
                              )}
                            >
                              <span aria-hidden="true" className="block font-utility text-[10px] font-semibold uppercase tracking-[0.1em] opacity-70">
                                {formatCalendarDate(row.date, 'dayOfWeek')}
                              </span>
                              <span aria-hidden="true" className="mt-0.5 block font-display text-[19px] leading-none">
                                {Number(row.date.slice(8, 10))}
                              </span>
                              <span aria-hidden="true" className="mt-1 block font-utility text-[9px] uppercase tracking-[0.08em] opacity-60">
                                {row.slots.length}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div role="group" aria-label={t('pt.slots.label', { name: trainer.name })}>
                      {!day || day.slots.length === 0 ? (
                        <p className="text-[13px] text-foam-65">{t('pt.slots.empty', { name: trainer.name })}</p>
                      ) : (
                        <div className="grid grid-cols-3 gap-2">
                          {day.slots.map((slot) => {
                            const time = formatTime(slot.startsAt, zone);
                            return (
                              <button
                                key={slot.startsAt}
                                type="button"
                                data-starts-at={slot.startsAt}
                                disabled={!canBook || book.isPending}
                                aria-label={t('pt.slot.bookLabel', { time, name: trainer.name })}
                                onClick={() => {
                                  setFailure(null);
                                  setNotice(null);
                                  setPending({
                                    trainerId: trainer.trainerId,
                                    trainerName: trainer.name,
                                    branchId,
                                    startsAt: slot.startsAt,
                                    timeZone: zone,
                                    key: idempotencyKey('pt', trainer.trainerId, slot.startsAt),
                                  });
                                }}
                                className="min-h-11 border border-line-strong font-display text-[17px] tabular-nums transition-colors hover:border-sonar hover:text-sonar disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {time}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] text-foam-45">{t('pt.timeZone', { zone })}</p>
                  </>
                )
              ) : null}
            </section>
          )}

          {past.length > 0 ? (
            <section aria-labelledby="pt-past">
              <SectionRule>
                <span id="pt-past">{t('pt.past.title')}</span>
              </SectionRule>
              <ul className="flex flex-col gap-2">
                {past.map((row) => (
                  <SessionRow key={row.id} t={t} session={row} timeZone={zoneOf(row.branchId)} busy={false} />
                ))}
              </ul>
            </section>
          ) : null}
        </Stack>
      </Surface>

      {pending ? (
        <Sheet label={t('pt.confirm.sheet')} onClose={() => setPending(null)}>
          <Display size="sm" as="h2">
            {t('pt.confirm.title')}
          </Display>
          <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">
            {t('pt.confirm.body', {
              date: formatDate(pending.startsAt, pending.timeZone, 'weekdayLong'),
              time: formatTime(pending.startsAt, pending.timeZone),
              name: pending.trainerName,
            })}
          </p>
          <Panel className="mt-3 p-3">
            <p className="text-[12px] leading-relaxed text-foam-65">{t('pt.confirm.credit')}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-foam-65">{t('pt.confirm.cancelRule')}</p>
          </Panel>
          <NoteField id="pt-note" label={t('pt.confirm.note')} value={note} maxLength={500} onChange={setNote} />
          <div className="mt-3.5 flex gap-2.5">
            <Button variant="cta" size="lg" className="flex-1" disabled={book.isPending || !online} onClick={() => book.mutate(pending)}>
              {book.isPending ? t('pt.confirm.booking') : t('pt.confirm.book')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setPending(null)}>
              {t('pt.confirm.notNow')}
            </Button>
          </div>
        </Sheet>
      ) : null}

      {cancelling ? (
        <Sheet label={t('pt.cancel.sheet')} onClose={() => setCancelling(null)}>
          <Display size="sm" as="h2">
            {t('pt.cancel.title')}
          </Display>
          <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">
            {t('pt.confirm.body', {
              date: formatDate(cancelling.startsAt, zoneOf(cancelling.branchId), 'weekdayLong'),
              time: formatTime(cancelling.startsAt, zoneOf(cancelling.branchId)),
              name: cancelling.trainerName,
            })}
          </p>
          <Panel className="mt-3 p-3">
            <p className="text-[12px] leading-relaxed text-foam-65">{t('pt.confirm.cancelRule')}</p>
          </Panel>
          <NoteField id="pt-cancel-reason" label={t('pt.cancel.reason')} value={reason} maxLength={300} onChange={setReason} />
          <div className="mt-3.5 flex gap-2.5">
            <Button
              variant="danger"
              size="lg"
              className="flex-1"
              disabled={cancel.isPending || !online}
              onClick={() => cancel.mutate({ id: cancelling.id, reason: reason.trim() || null })}
            >
              {cancel.isPending ? t('pt.cancel.cancelling') : t('pt.cancel.confirm')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setCancelling(null)}>
              {t('pt.cancel.keep')}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </ScreenBody>
  );
}

function CreditsPanel({ t, credits, nameOf }: { t: PtT; credits: MyPt['credits']; nameOf: (trainerId: string) => string | null }) {
  const rows = credits.byTrainer.filter((row) => row.usable > 0);
  return (
    <Panel className="p-3.5">
      <Label>{t('pt.credits.label')}</Label>
      <p className="mt-1 font-utility text-[15px] font-semibold">{t('pt.credits.usable', { count: credits.usable })}</p>
      {credits.usable === 0 ? <p className="mt-1 text-[12px] leading-relaxed text-foam-65">{t('pt.credits.none')}</p> : null}
      {rows.length > 0 ? (
        <ul className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-foam-65">
          {rows.map((row) => {
            const name = row.trainerId ? nameOf(row.trainerId) : null;
            return (
              <li key={row.trainerId ?? 'any'}>
                {row.trainerId === null
                  ? t('pt.credits.any', { count: row.usable })
                  : name
                    ? t('pt.credits.trainer', { count: row.usable, name })
                    : t('pt.credits.otherTrainer', { count: row.usable })}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
}

function SessionRow({ t, session, timeZone, onCancel, busy }: { t: PtT; session: PtBookingView; timeZone: string; onCancel?: () => void; busy: boolean }) {
  const date = formatDate(session.startsAt, timeZone, 'weekday');
  const time = formatTime(session.startsAt, timeZone);
  return (
    <li>
      <Panel tone={session.state === 'booked' ? 'accent' : 'plain'} className="flex items-center gap-3 p-3">
        <div className="min-w-0 flex-1">
          <p className="font-utility text-[14px] font-semibold">{t('pt.session.when', { date, time })}</p>
          <p className="truncate text-[12px] text-foam-50">{t('pt.session.with', { name: session.trainerName })}</p>
          {session.notes ? <p className="mt-1 text-[12px] leading-relaxed text-foam-65">{t('pt.session.log', { notes: session.notes })}</p> : null}
        </div>
        <div className="flex flex-none flex-col items-end gap-1.5">
          <Chip tone={STATE_TONE[session.state] ?? 'neutral'}>{t('pt.session.state', { state: session.state })}</Chip>
          {onCancel ? (
            <Button variant="outline" size="md" disabled={busy} aria-label={t('pt.session.cancelLabel', { date, time })} onClick={onCancel}>
              {t('pt.session.cancel')}
            </Button>
          ) : null}
        </div>
      </Panel>
    </li>
  );
}

function NoteField({ id, label, value, maxLength, onChange }: { id: string; label: string; value: string; maxLength: number; onChange: (value: string) => void }) {
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <label htmlFor={id} className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">
        {label}
      </label>
      <textarea id={id} rows={2} className="sf-field min-h-[72px] resize-y" maxLength={maxLength} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

function PtSkeleton({ label }: { label: string }) {
  return (
    <ScreenBody>
      <Stack>
        <div role="status" aria-label={label} className="flex flex-col gap-3">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-[58px] w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </Stack>
    </ScreenBody>
  );
}
