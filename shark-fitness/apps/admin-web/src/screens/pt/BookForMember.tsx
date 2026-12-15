import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PtBookingView, PtOpenSlots } from '@shark/contracts';
import { formatCalendarDate, formatTime } from '@shark/domain/format';
import { ApiError, api, idempotencyKey } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { Button, Field, Label, SelectField, Skeleton, TextAreaField, cx } from '../../ui/console';
import { LoadError, PtSessionCard, localIsoDate } from '../Trainer';
import type { PtTrainer } from '../Pt';

/**
 * Book PT for a member at the desk (K-67): find the member, choose the
 * trainer and an open time, confirm. The server holds one of the member's PT
 * credits and refuses what it must (no credit, credits for another trainer,
 * a time just taken); the refusal is named here with the server's sentence.
 * Below: the upcoming sessions, each cancellable before it starts.
 */

interface MemberHit {
  id: string;
  memberNo: string;
  name: string;
}

interface Chosen {
  startsAt: string;
  /** One key per chosen time: a double tap is answered with the same booking. */
  key: string;
}

const DAYS_AHEAD = 7;

const REFUSALS: Record<string, string> = {
  PT_NO_CREDIT: 'ptdesk.refusal.noCredit',
  PT_CREDIT_BOUND_TO_OTHER_TRAINER: 'ptdesk.refusal.boundToOther',
  PT_CREDIT_EXPIRES_BEFORE_SESSION: 'ptdesk.refusal.expiresBefore',
  PT_SLOT_UNAVAILABLE: 'ptdesk.refusal.slotTaken',
  PT_TRAINER_DOUBLE_BOOKED: 'ptdesk.refusal.slotTaken',
  PT_MEMBER_DOUBLE_BOOKED: 'ptdesk.refusal.doubleBooked',
  PT_BRANCH_NOT_MEMBERS: 'ptdesk.refusal.branch',
  PT_TRAINER_NOT_AT_BRANCH: 'ptdesk.refusal.branch',
};

/** A refused desk booking: our sentence, then the server's. */
export function deskRefusal(t: T, error: unknown): { title: string; body: string | null } {
  if (!(error instanceof ApiError)) return { title: t('ptdesk.refusal.generic'), body: null };
  const code = typeof error.details?.code === 'string' ? error.details.code : error.code;
  const key = REFUSALS[code] ?? 'ptdesk.refusal.generic';
  return { title: t(key as never), body: error.message };
}

function useDebounced<V>(value: V, delayMs: number): V {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

export function BookForMember({ branchId, trainers }: { branchId: string; trainers: PtTrainer[] }) {
  const t = useT();
  const online = useOnline();
  const queryClient = useQueryClient();
  const [memberQuery, setMemberQuery] = useState('');
  const [member, setMember] = useState<MemberHit | null>(null);
  const [trainerId, setTrainerId] = useState<string>(() => (trainers.find((row) => row.hasAvailability) ?? trainers[0])!.trainerId);
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ title: string; body: string | null } | null>(null);
  const trainer = trainers.find((row) => row.trainerId === trainerId) ?? trainers[0]!;

  const settled = useDebounced(memberQuery.trim(), 250);
  const hits = useQuery({
    queryKey: ['ptdesk', 'member-lookup', settled],
    queryFn: () => api<{ items: MemberHit[] }>(`/admin/members?q=${encodeURIComponent(settled)}&limit=6`),
    enabled: !member && settled.length >= 2,
    staleTime: 30_000,
  });

  const slots = useQuery({
    queryKey: ['ptdesk', 'slots', trainer.trainerId, branchId],
    queryFn: () =>
      api<PtOpenSlots>(`/admin/pt/slots?trainerId=${encodeURIComponent(trainer.trainerId)}&branchId=${encodeURIComponent(branchId)}&days=${DAYS_AHEAD}`, { branchId }),
  });

  const [fromIso] = useState(() => new Date().toISOString());
  const upcoming = useQuery({
    queryKey: ['ptdesk', 'upcoming', branchId],
    queryFn: () => api<{ items: PtBookingView[] }>(`/admin/pt/bookings?state=booked&from=${encodeURIComponent(fromIso)}&limit=50`, { branchId }),
  });

  const book = useMutation({
    mutationFn: (input: { memberId: string; startsAt: string; key: string }) =>
      api<{ booking: PtBookingView; replayed: boolean }>('/admin/pt/bookings', {
        method: 'POST',
        branchId,
        idempotencyKey: input.key,
        body: { memberId: input.memberId, trainerId: trainer.trainerId, branchId, startsAt: input.startsAt, note: note.trim() || null },
      }),
    onMutate: () => {
      setFailure(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      const zone = slots.data?.timeZone ?? 'Asia/Kolkata';
      setNotice(
        t('ptdesk.booked', {
          member: result.booking.memberName,
          trainer: result.booking.trainerName,
          date: formatCalendarDate(localIsoDate(zone, Date.parse(result.booking.startsAt)), 'weekday'),
          time: formatTime(result.booking.startsAt, zone),
        }),
      );
      setChosen(null);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['ptdesk'] });
      void queryClient.invalidateQueries({ queryKey: ['trainer'] });
    },
    onError: (error) => {
      setChosen(null);
      setFailure(deskRefusal(t, error));
      void queryClient.invalidateQueries({ queryKey: ['ptdesk', 'slots'] });
    },
  });

  const zone = slots.data?.timeZone ?? 'Asia/Kolkata';
  const days = slots.data?.days ?? [];
  const day = days.find((row) => row.date === chosenDay) ?? days.find((row) => row.slots.length > 0) ?? days[0] ?? null;

  return (
    <div className="flex flex-col">
      <section aria-labelledby="ptdesk-book" className="flex flex-col gap-3 border-b border-line p-3.5">
        <h2 id="ptdesk-book">
          <Label>{t('ptdesk.book.title')}</Label>
        </h2>

        {notice ? (
          <p role="status" className="bg-wash-sonar-soft px-3 py-2 text-[13px]">
            {notice}
          </p>
        ) : null}
        {failure ? (
          <div role="alert" className="bg-wash-chum px-3 py-2">
            <p className="text-[13px] font-semibold text-chum">{failure.title}</p>
            {failure.body ? <p className="mt-0.5 text-[12px] text-foam-65">{failure.body}</p> : null}
          </div>
        ) : null}

        {member ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[14px]">{t('ptdesk.member.chosen', { name: member.name, memberNo: member.memberNo })}</p>
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setMember(null);
                setChosen(null);
              }}
            >
              {t('ptdesk.member.change')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Field
              label={t('ptdesk.member.search')}
              hint={t('ptdesk.member.searchHint')}
              type="search"
              autoComplete="off"
              value={memberQuery}
              onChange={(event) => setMemberQuery(event.target.value)}
            />
            {settled.length >= 2 ? (
              hits.isFetching && !hits.data ? (
                <p className="text-[12px] text-foam-45">{t('ptdesk.member.searching')}</p>
              ) : (hits.data?.items.length ?? 0) === 0 ? (
                <p className="text-[12px] text-foam-65">{t('ptdesk.member.none')}</p>
              ) : (
                <ul className="flex flex-col border border-line">
                  {hits.data!.items.map((hit) => (
                    <li key={hit.id} className="border-b border-line last:border-b-0">
                      <button
                        type="button"
                        aria-label={t('ptdesk.member.choose', { name: hit.name })}
                        onClick={() => {
                          setMember(hit);
                          setMemberQuery('');
                          setFailure(null);
                          setNotice(null);
                        }}
                        className="flex min-h-11 w-full items-center gap-2 px-3 text-left hover:bg-wash-sonar"
                      >
                        <span className="min-w-0 flex-1 truncate text-[14px]">{hit.name}</span>
                        <span className="text-[11px] text-foam-45">{hit.memberNo}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        )}

        <SelectField
          label={t('ptdesk.trainer')}
          value={trainer.trainerId}
          onChange={(event) => {
            setTrainerId(event.target.value);
            setChosenDay(null);
            setChosen(null);
          }}
          options={trainers.map((row) => ({ value: row.trainerId, label: t('ptdesk.trainer.option', { name: row.name, open: row.hasAvailability ? 'yes' : 'no' }) }))}
        />

        {slots.isLoading ? (
          <div className="flex flex-col gap-2" aria-label={t('ptdesk.slots.loading')}>
            <Skeleton className="h-11" />
            <Skeleton className="h-20" />
          </div>
        ) : slots.error || !slots.data ? (
          <LoadError t={t} title={t('ptdesk.slots.error')} error={slots.error} onRetry={() => void slots.refetch()} />
        ) : (
          <>
            <div role="group" aria-label={t('ptdesk.days.label')} className="flex flex-wrap gap-1.5">
              {days.map((row) => {
                const active = row.date === day?.date;
                return (
                  <button
                    key={row.date}
                    type="button"
                    data-date={row.date}
                    aria-pressed={active}
                    aria-label={t('ptdesk.day.option', { date: formatCalendarDate(row.date, 'weekdayLong'), count: row.slots.length })}
                    onClick={() => {
                      setChosenDay(row.date);
                      setChosen(null);
                    }}
                    className={cx(
                      'min-h-11 min-w-11 border px-2 font-utility text-[11px] font-semibold uppercase tracking-[0.08em]',
                      active ? 'border-sonar bg-sonar text-on-accent' : 'border-line text-foam-65 hover:text-foam',
                      row.slots.length === 0 && !active && 'opacity-50',
                    )}
                  >
                    {formatCalendarDate(row.date, 'weekday')}
                  </button>
                );
              })}
            </div>
            <div role="group" aria-label={t('ptdesk.slots.label', { name: trainer.name })}>
              {!day || day.slots.length === 0 ? (
                <p className="text-[12px] text-foam-65">{t('ptdesk.slots.empty', { name: trainer.name })}</p>
              ) : (
                <div className="grid grid-cols-3 gap-1.5">
                  {day.slots.map((slot) => {
                    const time = formatTime(slot.startsAt, zone);
                    const active = chosen?.startsAt === slot.startsAt;
                    return (
                      <button
                        key={slot.startsAt}
                        type="button"
                        data-starts-at={slot.startsAt}
                        aria-pressed={active}
                        disabled={!online}
                        aria-label={t('ptdesk.slot.pick', { time, name: trainer.name })}
                        onClick={() => {
                          setFailure(null);
                          setNotice(null);
                          setChosen({ startsAt: slot.startsAt, key: idempotencyKey('pt-desk', trainer.trainerId, slot.startsAt) });
                        }}
                        className={cx(
                          'min-h-11 border font-utility text-[14px] tabular-nums disabled:cursor-not-allowed disabled:opacity-40',
                          active ? 'border-sonar bg-sonar text-on-accent' : 'border-line-strong hover:border-sonar hover:text-sonar',
                        )}
                      >
                        {time}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <p className="text-[11px] text-foam-45">{t('ptdesk.timeZone', { zone })}</p>
          </>
        )}

        {chosen ? (
          member ? (
            <div className="flex flex-col gap-2 border border-sonar p-3">
              <p className="text-[14px]">
                {t('ptdesk.confirm.summary', {
                  member: member.name,
                  trainer: trainer.name,
                  date: formatCalendarDate(localIsoDate(zone, Date.parse(chosen.startsAt)), 'weekdayLong'),
                  time: formatTime(chosen.startsAt, zone),
                })}
              </p>
              <p className="text-[12px] text-foam-65">{t('ptdesk.confirm.credit')}</p>
              <TextAreaField label={t('ptdesk.confirm.note')} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="cta"
                  size="md"
                  disabled={!online}
                  pending={book.isPending}
                  pendingLabel={t('ptdesk.confirm.booking')}
                  onClick={() => book.mutate({ memberId: member.id, startsAt: chosen.startsAt, key: chosen.key })}
                >
                  {t('ptdesk.confirm.book')}
                </Button>
                <Button variant="outline" size="md" disabled={book.isPending} onClick={() => setChosen(null)}>
                  {t('ptdesk.confirm.clear')}
                </Button>
              </div>
            </div>
          ) : (
            <p role="status" className="text-[12px] text-flare">
              {t('ptdesk.pickMember')}
            </p>
          )
        ) : null}
      </section>

      <section aria-labelledby="ptdesk-upcoming">
        <h2 id="ptdesk-upcoming" className="px-3.5 pt-3">
          <Label>{t('ptdesk.upcoming.title')}</Label>
        </h2>
        {upcoming.isLoading ? (
          <div className="flex flex-col gap-2 p-3.5" aria-label={t('ptdesk.upcoming.loading')}>
            <Skeleton className="h-14" />
          </div>
        ) : upcoming.error || !upcoming.data ? (
          <LoadError t={t} title={t('ptdesk.upcoming.error')} error={upcoming.error} onRetry={() => void upcoming.refetch()} />
        ) : upcoming.data.items.length === 0 ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('ptdesk.upcoming.empty')}</p>
        ) : (
          <ul>
            {[...upcoming.data.items]
              .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
              .map((session) => (
                <PtSessionCard key={session.id} session={session} timeZone={zone} showDate />
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}
