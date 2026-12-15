import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, formatMoney, formatTime } from '@shark/domain/format';
import { api, idempotencyKey } from '../lib/api';
import { ApiError } from '../lib/api';
import { useMemberTimeZone } from '../lib/store';
import { useT, type MessageKey, type T } from '../lib/i18n';
import { CalendarFeedPanel } from './book/CalendarFeed';
import { SpotSheet, type ClassSpots } from './book/SpotPicker';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Sheet } from '../ui/Sheet';
import {
  Button,
  Chip,
  Display,
  EmptyState,
  ErrorState,
  Label,
  Metric,
  Panel,
  Skeleton,
  cx,
} from '../ui/primitives';

interface Eligibility {
  /** Why, as a code (S07): the app names the new refusals in the member's language. */
  code?: string;
  canBook: boolean;
  action: 'book' | 'waitlist' | 'cancel' | 'pay' | 'blocked' | 'closed';
  reason: string;
  creditsRequired: number;
  creditsHeld: number;
  dropInPriceMinor: number | null;
  cancelDeadlineAt: string | null;
}

interface Session {
  id: string;
  name: string;
  category: string;
  intensity: string;
  description: string;
  trainerName: string;
  roomName: string;
  branchName: string;
  localTime: string;
  localEndTime: string;
  durationMin: number;
  capacity: number;
  booked: number;
  seatsLeft: number;
  waitlistCount: number;
  state: string;
  cancelledReason: string | null;
  substituteFor: string | null;
  myBooking: { id: string; state: string; seatNo: number | null; spotId?: string | null } | null;
  /** The class's spot map, each spot free or taken; null when it has none. */
  spots?: ClassSpots | null;
  myWaitlist: { id: string; position: number; state: string; offerExpiresAt: string | null } | null;
  eligibility: Eligibility;
}

export interface SeatOffer {
  waitlistId: string;
  sessionId: string;
  name: string;
  trainerName: string;
  localDate: string;
  dateLabel: string;
  localTime: string;
  offerExpiresAt: string;
  creditsRequired: number;
  dropInPriceMinor: number | null;
}

interface SchedulePayload {
  serverNow?: string;
  offers?: SeatOffer[];
  branch: { id: string; name: string };
  date: string;
  dateLabel: string;
  days: Array<{ date: string; weekday: string; dayNo: number; monthLabel: string; isToday: boolean; sessionCount: number }>;
  category: string;
  categories: Array<{ value: string; label: string; count: number }>;
  membership: { entitled: boolean; reason: string | null; productName: string };
  credits: { class: number };
  waitlist: { available: boolean; offerWindowMin: number; cutoffBeforeStartMin?: number; message: string };
  items: Session[];
}

/** Refusals the member app names itself (S07); the server's sentence is the detail. */
const REFUSAL_KEYS: Record<string, MessageKey> = {
  BOOKING_BLOCKED: 'book.refusal.blocked',
  BOOKING_CAP_REACHED: 'book.refusal.capReached',
  PLAN_BOOKING_WINDOW: 'book.refusal.planWindow',
  SPOT_TAKEN: 'book.refusal.spotTaken',
  SPOT_UNKNOWN: 'book.refusal.spotUnknown',
};

export function refusalTitle(t: T, code: string | undefined): string | null {
  const key = code ? REFUSAL_KEYS[code] : undefined;
  return key ? t(key) : null;
}

interface ActionError {
  title: string | null;
  body: string;
}

function failure(t: T, error: unknown, fallback = 'That did not go through. Try again.'): ActionError {
  if (!(error instanceof ApiError)) return { title: null, body: fallback };
  const code = typeof error.details.code === 'string' ? error.details.code : error.code;
  return { title: refusalTitle(t, code), body: error.message };
}

interface Pending {
  session: Session;
  spotId: string | null;
}

/** A drop-in price tag: whole rupees drop the `.00`. */
const rupees = (minor: number): string => formatMoney(minor, 'INR', { dropZeroDecimals: true });

export default function BookScreen() {
  const t = useT();
  const queryClient = useQueryClient();
  const [date, setDate] = useState<string | null>(null);
  const [category, setCategory] = useState('all');
  const [sheet, setSheet] = useState<Session | null>(null);
  /** A drop-in is money: it is confirmed with its amount and terms first. */
  const [dropIn, setDropIn] = useState<Pending | null>(null);
  /** The class whose spot is being picked (only classes with a spot map). */
  const [picking, setPicking] = useState<Session | null>(null);
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The seat offer being answered, by waitlist id. */
  const [answering, setAnswering] = useState<string | null>(null);
  /** Server clock minus device clock, so a countdown is the server's. */
  const [clockOffset, setClockOffset] = useState(0);

  const query = new URLSearchParams();
  if (date) query.set('date', date);
  if (category !== 'all') query.set('category', category);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['schedule', date, category],
    queryFn: async () => {
      const payload = await api<SchedulePayload>(`/member/schedule${query.toString() ? `?${query}` : ''}`);
      if (payload.serverNow) setClockOffset(Date.parse(payload.serverNow) - Date.now());
      return payload;
    },
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['schedule'] });
    void queryClient.invalidateQueries({ queryKey: ['home'] });
  };

  /* A last-seat claim is never queued through the outbox — it has to wait for
     the server to say whether the seat was actually yours (Design PRD §"Feedback
     and status"). */
  const book = useMutation({
    mutationFn: ({ session, spotId }: Pending) =>
      api('/member/schedule/book', {
        method: 'POST',
        body: {
          sessionId: session.id,
          idempotencyKey: idempotencyKey('book', session.id),
          acceptDropInCharge: session.eligibility.action === 'pay',
          ...(spotId ? { spotId } : {}),
        },
      }),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: () => {
      setPicking(null);
      refresh();
    },
    onError: (e) => {
      setPicking(null);
      setActionError(failure(t, e));
      // A spot someone else just took shows as taken on the next look.
      refresh();
    },
  });

  const cancel = useMutation({
    mutationFn: (bookingId: string) =>
      api<{ cancellation?: { message?: string } }>(`/member/schedule/booking/${bookingId}`, { method: 'DELETE' }),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      if (result?.cancellation?.message) setNotice(result.cancellation.message);
      refresh();
    },
    onError: (e) => setActionError(failure(t, e)),
  });

  const joinWaitlist = useMutation({
    mutationFn: (sessionId: string) =>
      api('/member/schedule/waitlist', { method: 'POST', body: { sessionId } }),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setSheet(null);
      refresh();
    },
    onError: (e) => {
      setSheet(null);
      setActionError(failure(t, e));
    },
  });

  const leaveWaitlist = useMutation({
    mutationFn: (waitlistId: string) => api<{ message: string }>(`/member/schedule/waitlist/${waitlistId}`, { method: 'DELETE' }),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      setAnswering(null);
      setNotice(result.message);
      refresh();
    },
    onError: (e) => setActionError(failure(t, e)),
  });

  /* Taking a held seat waits for the server, like any last-seat claim. */
  const acceptOffer = useMutation({
    mutationFn: (offer: SeatOffer) =>
      api<{ message: string }>(`/member/schedule/waitlist/${offer.waitlistId}/accept`, {
        method: 'POST',
        body: { idempotencyKey: idempotencyKey('accept', offer.waitlistId), acceptDropInCharge: offer.dropInPriceMinor !== null },
      }),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      setAnswering(null);
      setNotice(result.message);
      refresh();
    },
    onError: (e) => {
      setAnswering(null);
      setActionError(failure(t, e, 'That did not go through. The seat is still held until the time shown. Try again.'));
      refresh();
    },
  });

  if (isLoading) return <BookSkeleton />;

  if (error || !data) {
    return (
      <ScreenBody>
        <Stack>
          <ErrorState
            title="Could not load the timetable"
            body="Any bookings you already hold are unaffected."
            onRetry={() => void refetch()}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const busy = book.isPending || cancel.isPending || joinWaitlist.isPending || acceptOffer.isPending || leaveWaitlist.isPending;
  const offers = data.offers ?? [];
  const offerBeingAnswered = offers.find((offer) => offer.waitlistId === answering) ?? null;

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <div className="flex items-baseline gap-3">
            <Display size="lg">Book</Display>
            <span className="flex-1" />
            <span className="font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">
              {data.credits.class} credit{data.credits.class === 1 ? '' : 's'}
            </span>
          </div>

          {!data.waitlist.available ? <p className="text-[13px] text-foam-50">{data.waitlist.message}</p> : null}

          {offers.map((offer) => (
            <OfferCard
              key={offer.waitlistId}
              offer={offer}
              clockOffset={clockOffset}
              busy={busy}
              onAnswer={() => setAnswering(offer.waitlistId)}
              onLapsed={refresh}
            />
          ))}

          {notice ? (
            <Panel tone="good" className="p-3" role="status">
              <p className="text-[13px] leading-relaxed text-foam-80">{notice}</p>
            </Panel>
          ) : null}

          {!data.membership.entitled ? (
            <Panel tone="warn" className="p-3.5">
              <Label className="text-flare">Bookings paused</Label>
              <p className="mt-1.5 text-[13px] leading-relaxed text-foam-80">
                {data.membership.reason ?? 'Your membership does not cover bookings right now.'}
              </p>
            </Panel>
          ) : null}

          {/* Date strip */}
          <div className="-mx-4 overflow-x-auto px-4 sf-hide-scroll">
            <div className="flex min-w-max border border-line">
              {data.days.map((day, i) => {
                const active = day.date === data.date;
                return (
                  <button
                    key={day.date}
                    type="button"
                    onClick={() => setDate(day.date)}
                    aria-pressed={active}
                    // The three stacked spans read as "Sat 24 8"; say what the 8 is.
                    aria-label={`${day.weekday} ${day.dayNo}, ${day.sessionCount} ${day.sessionCount === 1 ? 'class' : 'classes'}`}
                    className={cx(
                      'min-h-[58px] w-[58px] flex-none px-1 py-2 transition-colors',
                      i > 0 && 'border-l border-line',
                      active ? 'bg-sonar text-on-accent' : 'text-foam-65 hover:text-foam',
                    )}
                  >
                    <span className="block font-utility text-[10px] font-semibold uppercase tracking-[0.1em] opacity-70">
                      {day.weekday}
                    </span>
                    <span className="mt-0.5 block font-display text-[19px] leading-none">{day.dayNo}</span>
                    <span className="mt-1 block font-utility text-[9px] uppercase tracking-[0.08em] opacity-60">
                      {day.sessionCount}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="-mt-1 font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">{data.dateLabel}</p>

          {/* Category filter */}
          <div className="-mx-4 overflow-x-auto px-4 sf-hide-scroll">
            <div className="flex min-w-max gap-1.5">
              {data.categories.map((cat) => (
                <button
                  key={cat.value}
                  type="button"
                  onClick={() => setCategory(cat.value)}
                  aria-pressed={cat.value === data.category}
                  className={cx(
                    'min-h-9 border px-3 font-utility text-[11px] font-semibold uppercase tracking-[0.1em] transition-colors',
                    cat.value === data.category
                      ? 'border-sonar text-sonar'
                      : 'border-line text-foam-50 hover:text-foam',
                  )}
                >
                  {cat.label} <span className="opacity-50">{cat.count}</span>
                </button>
              ))}
            </div>
          </div>

          {actionError ? (
            <Panel tone="bad" className="p-3" role="alert">
              {actionError.title ? <Label className="text-chum">{actionError.title}</Label> : null}
              <p className={cx('text-[13px] leading-relaxed text-foam-80', actionError.title && 'mt-1')}>{actionError.body}</p>
            </Panel>
          ) : null}

          {data.items.length === 0 ? (
            <EmptyState
              title="Nothing on this day"
              body="No classes are scheduled here yet. Try another day, or clear the filter to see everything."
              action={
                category !== 'all' ? (
                  <Button variant="outline" size="sm" onClick={() => setCategory('all')}>
                    Clear filter
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {data.items.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  busy={busy}
                  onBook={() => {
                    if (session.spots) setPicking(session);
                    else if (session.eligibility.action === 'pay') setDropIn({ session, spotId: null });
                    else book.mutate({ session, spotId: null });
                  }}
                  onCancel={() => session.myBooking && cancel.mutate(session.myBooking.id)}
                  onWaitlist={() => setSheet(session)}
                  onLeaveWaitlist={() => session.myWaitlist && leaveWaitlist.mutate(session.myWaitlist.id)}
                  onAnswerOffer={() => session.myWaitlist && setAnswering(session.myWaitlist.id)}
                />
              ))}
            </div>
          )}

          <CalendarFeedPanel />
        </Stack>
      </Surface>

      {picking?.spots ? (
        <SpotSheet
          name={picking.name}
          time={picking.localTime}
          spots={picking.spots}
          busy={book.isPending}
          onConfirm={(spotId) => {
            const session = picking;
            if (session.eligibility.action === 'pay') {
              setPicking(null);
              setDropIn({ session, spotId });
            } else {
              book.mutate({ session, spotId });
            }
          }}
          onClose={() => setPicking(null)}
        />
      ) : null}

      {dropIn ? (
        <DropInSheet
          session={dropIn.session}
          busy={book.isPending}
          onConfirm={() => {
            const pending = dropIn;
            setDropIn(null);
            book.mutate(pending);
          }}
          onClose={() => setDropIn(null)}
        />
      ) : null}

      {offerBeingAnswered ? (
        <OfferSheet
          offer={offerBeingAnswered}
          clockOffset={clockOffset}
          accepting={acceptOffer.isPending}
          declining={leaveWaitlist.isPending}
          onAccept={() => acceptOffer.mutate(offerBeingAnswered)}
          onDecline={() => leaveWaitlist.mutate(offerBeingAnswered.waitlistId)}
          onClose={() => setAnswering(null)}
        />
      ) : null}

      {sheet ? (
        <WaitlistSheet
          session={sheet}
          offerWindowMin={data.waitlist.offerWindowMin}
          busy={joinWaitlist.isPending}
          onConfirm={() => joinWaitlist.mutate(sheet.id)}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </ScreenBody>
  );
}

function SessionRow({ session, busy, onBook, onCancel, onWaitlist, onLeaveWaitlist, onAnswerOffer }: {
  session: Session;
  busy: boolean;
  onBook: () => void;
  onCancel: () => void;
  onWaitlist: () => void;
  onLeaveWaitlist: () => void;
  onAnswerOffer: () => void;
}) {
  const t = useT();
  const { eligibility: e } = session;
  const cancelled = session.state === 'cancelled';
  const mine = Boolean(session.myBooking && session.myBooking.state !== 'cancelled');
  const refusal = !cancelled && !mine ? refusalTitle(t, e.code) : null;
  const mySpot = mine && session.myBooking?.spotId ? session.spots?.spots.find((spot) => spot.id === session.myBooking?.spotId) : null;

  return (
    <Panel
      tone={cancelled ? 'bad' : mine ? 'accent' : 'plain'}
      className={cx('p-3', e.action === 'blocked' && !cancelled && 'opacity-60')}
    >
      <div className="flex items-start gap-3">
        <div className="flex-none border-r border-line pr-3 text-center">
          <Metric value={session.localTime} size="sm" />
          <div className="mt-0.5 font-utility text-[10px] uppercase tracking-[0.08em] text-foam-35">
            {session.durationMin} min
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-utility text-[16px] font-semibold">{session.name}</span>
            {session.substituteFor ? (
              <Chip tone="warn" glyph={false}>
                Cover
              </Chip>
            ) : null}
          </div>
          <div className="mt-0.5 truncate text-[12px] text-foam-50">
            {session.trainerName} · {session.roomName}
            {session.seatsLeft > 0 && !cancelled ? ` · ${session.seatsLeft} left` : ''}
            {session.waitlistCount > 0 ? ` · ${session.waitlistCount} waiting` : ''}
          </div>

          {mySpot ? (
            <p className="mt-1 font-utility text-[11px] font-semibold uppercase tracking-[0.1em] text-sonar">
              {t('book.spot.mine', { label: mySpot.label })}
            </p>
          ) : null}
          {refusal ? <Label className="mt-1.5 text-flare">{refusal}</Label> : null}

          {/* The server's own reason string is the copy. The button and its
              explanation can never disagree because both come from eligibility. */}
          <p
            className={cx(
              'mt-1.5 text-[11px] leading-snug',
              cancelled ? 'text-chum' : e.action === 'pay' ? 'text-flare' : mine ? 'text-sonar' : 'text-foam-45',
            )}
          >
            {cancelled
              ? (session.cancelledReason ?? 'This class was cancelled.')
              : session.myWaitlist?.state === 'offered'
                ? 'A seat is held for you. Take it or let it go.'
                : e.reason}
          </p>
          {!cancelled && !mine && e.creditsRequired > 0 && (e.action === 'book' || e.action === 'waitlist') ? (
            <p className="mt-1 text-[11px] leading-snug text-foam-65">
              Uses {e.creditsRequired} class {e.creditsRequired === 1 ? 'credit' : 'credits'} · you have {e.creditsHeld}
            </p>
          ) : null}
        </div>

        <div className="flex-none">
          {cancelled ? (
            <Chip tone="bad">Cancelled</Chip>
          ) : session.myWaitlist?.state === 'offered' ? (
            <Button variant="cta" size="sm" onClick={onAnswerOffer} disabled={busy}>
              Seat held
            </Button>
          ) : session.myWaitlist ? (
            <div className="flex flex-col items-end gap-1.5">
              <Chip tone="warn" glyph={false}>
                #{session.myWaitlist.position} waiting
              </Chip>
              <Button variant="ghost" size="sm" onClick={onLeaveWaitlist} disabled={busy}>
                Leave
              </Button>
            </div>
          ) : e.action === 'cancel' ? (
            <Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          ) : e.action === 'waitlist' ? (
            <Button variant="outline" size="sm" onClick={onWaitlist} disabled={busy}>
              Waitlist
            </Button>
          ) : e.action === 'pay' ? (
            <Button variant="outline" size="sm" onClick={onBook} disabled={busy}>
              {e.dropInPriceMinor ? rupees(e.dropInPriceMinor) : 'Pay'}
            </Button>
          ) : e.action === 'book' ? (
            <Button variant="cta" size="sm" onClick={onBook} disabled={busy}>
              Book
            </Button>
          ) : (
            <Chip tone="neutral" glyph={false}>
              {e.action === 'closed' ? 'Closed' : 'Unavailable'}
            </Chip>
          )}
        </div>
      </div>
    </Panel>
  );
}

function DropInSheet({ session, busy, onConfirm, onClose }: {
  session: Session;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const timeZone = useMemberTimeZone();
  const price = session.eligibility.dropInPriceMinor ?? 0;
  const deadline = session.eligibility.cancelDeadlineAt
    ? `${formatDate(session.eligibility.cancelDeadlineAt, timeZone, 'dayOfWeek')}, ${formatTime(session.eligibility.cancelDeadlineAt, timeZone, '12h')}`
    : null;
  return (
    <Sheet label="Book with a drop-in fee" onClose={onClose}>
      <Display size="sm" as="h2">
        Book with a drop-in fee?
      </Display>
      <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">
        {session.name} · {session.localTime} · {session.trainerName}. {session.eligibility.reason}
      </p>
      <Panel className="mt-3 p-3">
        <Label>Drop-in fee</Label>
        <div className="mt-1">
          <Metric value={rupees(price)} size="md" />
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-foam-65">
          Pay it at reception when you arrive; it is not charged online.
          {deadline ? ` If you cannot make it, cancel before ${deadline}.` : ''}
        </p>
      </Panel>
      <div className="mt-3.5 flex gap-2.5">
        <Button variant="cta" size="lg" className="flex-1" onClick={onConfirm} disabled={busy}>
          {busy ? 'Booking…' : `Book · ${rupees(price)}`}
        </Button>
        <Button variant="outline" size="lg" onClick={onClose}>
          Not now
        </Button>
      </div>
    </Sheet>
  );
}

function WaitlistSheet({ session, offerWindowMin, busy, onConfirm, onClose }: {
  session: Session;
  offerWindowMin: number;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet label="Join the waitlist" onClose={onClose}>
      <Display size="sm" as="h2">
        Join the waitlist?
      </Display>
      <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">
        {session.name} · {session.localTime} · {session.trainerName}. You would be number{' '}
        {session.waitlistCount + 1} in line.
      </p>
      <Panel className="mt-3 p-3">
        <p className="text-[12px] leading-relaxed text-foam-65">
          No credit is taken now. If a seat opens, it is held for you for up to {offerWindowMin} minutes and we let you
          know. Take it in that time or it passes to the next person.
        </p>
      </Panel>
      <div className="mt-3.5 flex gap-2.5">
        <Button variant="cta" size="lg" className="flex-1" onClick={onConfirm} disabled={busy}>
          {busy ? 'Joining…' : 'Join waitlist'}
        </Button>
        <Button variant="outline" size="lg" onClick={onClose}>
          Not now
        </Button>
      </div>
    </Sheet>
  );
}

/** Seconds left on an offer, read through the server's clock. Ticks once a
 *  second; reports 0 once the deadline has passed. */
export function useSecondsLeft(deadlineIso: string, clockOffset: number): number {
  const compute = () => Math.max(0, Math.floor((Date.parse(deadlineIso) - (Date.now() + clockOffset)) / 1000));
  const [left, setLeft] = useState(compute);
  useEffect(() => {
    setLeft(compute());
    const timer = window.setInterval(() => setLeft(compute()), 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadlineIso, clockOffset]);
  return left;
}

export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function offerCost(offer: SeatOffer): string {
  if (offer.dropInPriceMinor !== null) return `Drop-in fee ${rupees(offer.dropInPriceMinor)}, paid at reception`;
  if (offer.creditsRequired > 0) return `Uses ${offer.creditsRequired} class ${offer.creditsRequired === 1 ? 'credit' : 'credits'}`;
  return 'Included in your membership';
}

function OfferCard({ offer, clockOffset, busy, onAnswer, onLapsed }: {
  offer: SeatOffer;
  clockOffset: number;
  busy: boolean;
  onAnswer: () => void;
  onLapsed: () => void;
}) {
  const left = useSecondsLeft(offer.offerExpiresAt, clockOffset);
  useEffect(() => {
    if (left === 0) onLapsed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left === 0]);

  return (
    // Not a live region: the countdown changes every second and a screen
    // reader would read it out every second.
    <Panel tone="accent" className="p-3.5">
      <Label className="text-sonar">A seat is held for you</Label>
      <p className="mt-1.5 text-[14px] leading-relaxed text-foam">
        {offer.name} · {offer.dateLabel} · {offer.localTime}
      </p>
      <p className="mt-1 text-[12px] text-foam-65">{offerCost(offer)}</p>
      <div className="mt-2.5 flex items-center gap-3">
        <span className="font-display text-[22px] tabular-nums leading-none" aria-label={`${Math.ceil(left / 60)} minutes left to answer`}>
          {left > 0 ? formatCountdown(left) : '0:00'}
        </span>
        <span className="text-[11px] leading-snug text-foam-50">
          {left > 0 ? 'left to answer. After that it goes to the next person.' : 'This offer has run out.'}
        </span>
        <span className="flex-1" />
        <Button variant="cta" size="sm" onClick={onAnswer} disabled={busy || left === 0}>
          Answer
        </Button>
      </div>
    </Panel>
  );
}

export function OfferSheet({ offer, clockOffset, accepting, declining, onAccept, onDecline, onClose }: {
  offer: SeatOffer;
  clockOffset: number;
  accepting: boolean;
  declining: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onClose: () => void;
}) {
  const left = useSecondsLeft(offer.offerExpiresAt, clockOffset);
  const busy = accepting || declining;
  return (
    <Sheet label="A seat is held for you" onClose={onClose}>
      <Display size="sm" as="h2">
        Take the seat?
      </Display>
      <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">
        {offer.name} with {offer.trainerName} · {offer.dateLabel} at {offer.localTime}.
      </p>
      <Panel className="mt-3 p-3">
        <Label>Held for you for</Label>
        <div className="mt-1 font-display text-[28px] tabular-nums leading-none">{left > 0 ? formatCountdown(left) : '0:00'}</div>
        <p className="mt-2 text-[12px] leading-relaxed text-foam-65">
          {offerCost(offer)}. Nothing is taken unless you take the seat. If you let it go, it passes to the next person in
          line.
        </p>
      </Panel>
      <div className="mt-3.5 flex gap-2.5">
        <Button variant="cta" size="lg" className="flex-1" onClick={onAccept} disabled={busy || left === 0}>
          {accepting ? 'Taking the seat…' : 'Take the seat'}
        </Button>
        <Button variant="outline" size="lg" onClick={onDecline} disabled={busy}>
          {declining ? 'Letting it go…' : 'Let it go'}
        </Button>
      </div>
    </Sheet>
  );
}

function BookSkeleton() {
  return (
    <ScreenBody>
      <Stack>
        <Skeleton className="h-9 w-28" />
        <Skeleton className="h-[58px] w-full" />
        <Skeleton className="h-9 w-full" />
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-[92px] w-full" />
        ))}
      </Stack>
    </ScreenBody>
  );
}
