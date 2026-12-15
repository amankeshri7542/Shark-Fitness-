import type { ReactElement } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../lib/api';
import { openingData } from '../lib/opening-data';
import { formatCalendarDate, formatMoney, formatNumber } from '../lib/format';
import { useT } from '../lib/i18n';
import { screenCatalogue } from '../lib/i18n-screen';
import { homeEn } from '../i18n/en-home';
import { homeHi } from '../i18n/hi-home';
import { useCopy } from '../lib/store';
import { useUnits } from '../lib/preferences';
import { useRouteLicensed } from '../lib/modules';
import { InstallBanner } from '../ui/Install';
import { Hero, ScreenBody, Stack, Surface } from '../ui/shell';
import {
  Bar,
  Button,
  Chip,
  Display,
  Eyebrow,
  Label,
  Metric,
  Panel,
  Seam,
  SeamCell,
  SectionRule,
  Skeleton,
  ErrorState,
  buttonClass,
} from '../ui/primitives';

const useHomeT = screenCatalogue(homeEn, { hi: homeHi });

interface HomePayload {
  member: { firstName: string; initials: string; memberNo: string };
  branch: { id: string; name: string; timezone: string };
  today: { date: string; label: string };
  order: string[];
  membership: {
    id: string;
    productName: string;
    state: string;
    endsOn: string | null;
    autoRenew: boolean;
    allBranches: boolean;
    entitled: boolean;
  } | null;
  membershipIssue: {
    severity: 'blocking' | 'warning';
    title: string;
    body: string;
    action: { label: string; to: string };
  } | null;
  outstanding: { totalMinor: number; invoiceCount: number };
  training: {
    state: 'ready' | 'in_progress' | 'done' | 'rest' | 'no_program';
    programDayId: string | null;
    assignmentId: string | null;
    title: string;
    blockLabel: string;
    /** S08: blockLabel's parts, so the app writes it in the member's language. Absent from older servers. */
    block?: string | null;
    week?: number | null;
    exerciseCount: number;
    setCount: number;
    estimatedMin: number;
    coachName: string | null;
    completedSets: number;
  };
  nextBooking: {
    bookingId: string;
    sessionId: string;
    name: string;
    roomName: string;
    trainerName: string;
    localTime: string;
    startsAt?: string;
    isToday: boolean;
    seatNo: number | null;
    capacity: number;
    cancelled: boolean;
    cancelledReason: string | null;
    startsInMin: number;
  } | null;
  occupancy: { inside: number; capacity: number; label: string; pct: number };
  streak: {
    current: number;
    thisWeek: number;
    weeklyTarget: number;
    week: boolean[];
    atRisk: boolean;
  };
  level: { level: number; name: string; progressPct: number; xpIntoLevel: number; xpForNextLevel: number; nextName: string | null };
  monthVolumeKg: number;
  coachMessage: { body: string; senderName: string; relativeTime: string; conversationId: string; unread: boolean } | null;
  adaptive: { id: string; headline: string; explanation: string; reviewedByName: string | null; rulesVersion: string } | null;
  challenge: { id: string; name: string; daysLeft: number; rank: number; score: number; metricLabel: string } | null;
}

/** Cards that belong to one area of the app: not shown when the gym has not bought it (S03). */
const QUICK_ACTIONS = [
  { to: '/pass', label: 'home.quick.pass' },
  { to: '/book', label: 'home.quick.book' },
  { to: '/habits', label: 'home.quick.habits' },
  { to: '/messages', label: 'home.quick.messages' },
] as const;

const CARD_ROUTE: Record<string, string> = {
  training: '/train',
  adaptive: '/train',
  next_booking: '/book',
  coach: '/messages',
  challenge: '/pack',
};


export default function HomeScreen() {
  const copy = useCopy('home');
  const units = useUnits();
  const navigate = useNavigate();
  const licensed = useRouteLicensed();
  const t = useHomeT();
  const common = useT();

  const { data, isLoading, refetch, error } = useQuery({
    queryKey: ['home'],
    queryFn: () => openingData<HomePayload>('/member/home'),
  });

  if (isLoading) return <HomeSkeleton />;

  // Signed in, but not as a member (a staff login opened the member app). A
  // refusal for a module the gym lacks is the licence gate's (ui/NotLicensed).
  if (!data && error instanceof ApiError && error.status === 403 && error.code !== 'MODULE_NOT_LICENSED') {
    return (
      <ScreenBody>
        <Stack>
          <Panel tone="warn" className="flex flex-col gap-2 p-5" role="status">
            <Display size="sm" as="h2">
              {t('home.noPermission.title')}
            </Display>
            <p className="text-[13px] leading-relaxed text-foam-65">{t('home.noPermission.body')}</p>
          </Panel>
        </Stack>
      </ScreenBody>
    );
  }

  // A day already on screen (often the saved offline copy) stays there when a
  // refresh fails; the offline banner says how old it is. Only with nothing
  // to show is the failure the screen.
  if (!data) {
    return (
      <ScreenBody>
        <Stack>
          <ErrorState error={error}
            title={t('home.error.title')}
            body={t('home.error.body')}
            onRetry={() => void refetch()}
            retryLabel={common('common.retry')}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const { training, streak, level } = data;
  const quickActions = QUICK_ACTIONS.filter((action) => licensed(action.to));

  const blockLabel = training.block != null && training.week != null ? t('home.training.block', { block: training.block, week: training.week }) : training.blockLabel;
  const trainingTitle = training.state === 'no_program' ? t('home.training.noPlanTitle') : training.title;

  const cards: Record<string, ReactElement | null> = {
    today: <TodayCard key="today" data={data} licensed={licensed} />,

    membership_issue: data.membershipIssue ? (
      // Money and access always speak plainly — never the predator register.
      <Panel
        key="issue"
        tone={data.membershipIssue.severity === 'blocking' ? 'bad' : 'warn'}
        className="flex flex-col gap-2.5 p-3.5"
      >
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={data.membershipIssue.severity === 'blocking' ? 'text-chum' : 'text-flare'}
          >
            {data.membershipIssue.severity === 'blocking' ? '×' : '!'}
          </span>
          <span className="font-utility text-[11px] font-semibold uppercase tracking-[0.16em]">
            {data.membershipIssue.title}
          </span>
        </div>
        <p className="text-[13px] leading-relaxed text-foam-80">{data.membershipIssue.body}</p>
        {data.outstanding.totalMinor > 0 ? (
          <p className="font-display text-[22px] leading-none">{formatMoney(data.outstanding.totalMinor)}</p>
        ) : null}
        {licensed(data.membershipIssue.action.to) ? (
          <Link to={data.membershipIssue.action.to} className={buttonClass({ variant: 'cta', size: 'sm' })}>
            {data.membershipIssue.action.label}
          </Link>
        ) : null}
      </Panel>
    ) : null,

    training: (
      <Panel
        key="training"
        className="bg-gradient-to-br from-wash-sonar to-transparent"
        tone={training.state === 'rest' ? 'plain' : 'accent'}
      >
        <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
          <Eyebrow>{training.state === 'rest' ? t('home.training.rest') : t('home.training.today')}</Eyebrow>
          <span className="flex-1" />
          <span className="min-w-0 break-words text-[11px] tracking-[0.04em] text-foam-50">{blockLabel}</span>
        </div>

        <div className="px-3.5 pb-3.5 pt-3.5">
          <Display size="md" as="h2" className="break-words">
            {trainingTitle}
          </Display>

          {training.state === 'rest' ? (
            <p className="mt-2.5 text-[13px] leading-relaxed text-foam-65">{t('home.training.restBody')}</p>
          ) : training.state === 'no_program' ? (
            <>
              <p className="mt-2.5 text-[13px] leading-relaxed text-foam-65">{t('home.training.noPlanBody')}</p>
              <Button className="mt-3.5" variant="outline" size="sm" onClick={() => void navigate({ to: '/train' })}>
                {t('home.training.browse')}
              </Button>
            </>
          ) : (
            <>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] tracking-[0.03em] text-foam-65">
                <span>{t('home.training.exercises', { count: training.exerciseCount })}</span>
                <span>{t('home.training.minutes', { count: training.estimatedMin })}</span>
                {training.coachName ? <span>{training.coachName}</span> : null}
              </div>

              {training.state === 'in_progress' && training.setCount > 0 ? (
                <Bar
                  className="mt-3"
                  value={training.completedSets}
                  max={training.setCount}
                  height="h-1.5"
                />
              ) : null}

              <div className="mt-3.5 flex gap-2.5">
                <Button
                  variant="cta"
                  className="flex-1"
                  disabled={training.state === 'done'}
                  onClick={() => void navigate({ to: '/workout' })}
                >
                  {training.state === 'done'
                    ? t('home.training.logged')
                    : training.state === 'in_progress'
                      ? copy('resumeSession')
                      : copy('startSession')}
                </Button>
                <Button variant="outline" className="min-w-[96px] px-3" onClick={() => void navigate({ to: '/train' })}>
                  {t('home.training.plan')}
                </Button>
              </div>
            </>
          )}
        </div>
      </Panel>
    ),

    adaptive: data.adaptive ? (
      <Panel key="adaptive" tone="warn" className="p-3.5">
        <Label className="text-flare">{t('home.adaptive.label')}</Label>
        <p className="mt-1.5 font-utility text-[15px] font-semibold">{data.adaptive.headline}</p>
        <p className="mt-1.5 text-[13px] leading-relaxed text-foam-65">{data.adaptive.explanation}</p>
        <p className="mt-2 border-t border-line pt-2 text-[11px] leading-relaxed text-foam-45">
          {data.adaptive.reviewedByName
            ? t('home.adaptive.rulesReviewed', { version: data.adaptive.rulesVersion, name: data.adaptive.reviewedByName })
            : t('home.adaptive.rules', { version: data.adaptive.rulesVersion })}
        </p>
        <Button className="mt-3" variant="outline" size="sm" onClick={() => void navigate({ to: '/train' })}>
          {t('home.adaptive.see')}
        </Button>
      </Panel>
    ) : null,

    next_booking: data.nextBooking ? (
      <Panel key="booking" tone={data.nextBooking.cancelled ? 'bad' : 'plain'} className="flex items-center gap-3 p-3.5">
        <div className="border-r border-line pr-3 text-center">
          <Metric value={data.nextBooking.localTime} size="sm" />
          <Label className="mt-1 block">{data.nextBooking.isToday ? t('home.booking.today') : t('home.booking.next')}</Label>
        </div>
        <div className="min-w-0 flex-1">
          <p className="break-words font-utility text-[16px] font-semibold">{data.nextBooking.name}</p>
          <p className="mt-0.5 break-words text-[12px] text-foam-50">
            {data.nextBooking.cancelled
              ? (data.nextBooking.cancelledReason ?? t('home.booking.cancelled'))
              : t('home.booking.detail', {
                  trainer: data.nextBooking.trainerName,
                  room: data.nextBooking.roomName,
                  seat: data.nextBooking.seatNo ?? '—',
                  capacity: data.nextBooking.capacity,
                })}
          </p>
        </div>
        <Link to="/book" aria-label={t('home.booking.open')} className="grid h-11 w-11 flex-none place-items-center border border-line-strong hover:border-sonar hover:text-sonar">
          <span aria-hidden="true">›</span>
        </Link>
      </Panel>
    ) : null,

    stats: (
      <Seam key="stats">
        <SeamCell>
          <Label>{copy('streakLabel')}</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <Metric value={streak.current} size="md" />
            <span className="text-[11px] text-foam-45">{t('home.stats.days', { count: streak.current })}</span>
          </div>
          <div className="mt-2 flex gap-1" aria-hidden="true">
            {streak.week.map((done, i) => (
              <span
                key={i}
                className={`h-3 flex-1 border ${done ? 'border-sonar bg-sonar' : 'border-line'}`}
              />
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-foam-50">{t('home.stats.week', { done: streak.thisWeek, target: streak.weeklyTarget })}</p>
        </SeamCell>
        <SeamCell>
          <Label>{t('home.stats.tier')}</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <Metric value={level.level} size="md" tone="accent" />
            <span className="text-[12px] text-sonar">{level.name}</span>
          </div>
          <Bar className="mt-2.5" value={level.progressPct} height="h-[3px]" />
          <p className="mt-1.5 text-[11px] text-foam-50">
            {level.nextName
              ? t('home.stats.toNext', { into: formatNumber(level.xpIntoLevel), next: formatNumber(level.xpForNextLevel), name: level.nextName })
              : t('home.stats.top')}
          </p>
        </SeamCell>
      </Seam>
    ),

    coach: data.coachMessage ? (
      <Link key="coach" to="/messages/$conversationId" params={{ conversationId: data.coachMessage.conversationId }}>
        <Panel className="flex items-start gap-3 p-3.5 hover:border-line-strong">
          <span className="grid h-9 w-9 flex-none place-items-center border border-line-strong font-utility text-[12px] font-semibold">
            {data.coachMessage.senderName
              .split(' ')
              .map((p) => p[0])
              .join('')
              .slice(0, 2)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[12px] text-foam-50">
              {t('home.coach.from', { name: data.coachMessage.senderName, time: data.coachMessage.relativeTime })}
            </p>
            <p className="mt-1 text-[14px] leading-relaxed text-pretty">{data.coachMessage.body}</p>
          </div>
        </Panel>
      </Link>
    ) : null,

    occupancy: (
      <Panel key="occupancy" className="p-3.5">
        <div className="flex items-baseline gap-2">
          <Label>{t('home.occupancy.title')}</Label>
          <span className="flex-1" />
          <Chip tone={data.occupancy.label === 'peak' ? 'warn' : 'accent'} glyph={false}>
            {t('home.occupancy.level', { level: data.occupancy.label })}
          </Chip>
        </div>
        <div className="mt-2 flex items-end gap-1.5">
          <Metric value={data.occupancy.inside} size="lg" />
          <span className="pb-1 text-[12px] text-foam-50">{t('home.occupancy.now', { capacity: data.occupancy.capacity })}</span>
        </div>
        <Bar className="mt-2.5" value={data.occupancy.pct} height="h-2.5" ticks />
        <div className="mt-1.5 flex justify-between font-utility text-[9px] tracking-[0.1em] text-foam-35">
          <span>{t('home.occupancy.quiet')}</span>
          <span>{t('home.occupancy.peak')}</span>
        </div>
      </Panel>
    ),

    challenge: data.challenge ? (
      <Link key="challenge" to="/pack/challenge/$challengeId" params={{ challengeId: data.challenge.id }}>
        <Panel className="p-3.5 hover:border-line-strong">
          <div className="flex items-center gap-2">
            <Eyebrow className="min-w-0 break-words">{data.challenge.name}</Eyebrow>
            <span className="flex-1" />
            <span className="flex-none text-[11px] text-foam-50">{t('home.challenge.daysLeft', { count: data.challenge.daysLeft })}</span>
          </div>
          <div className="mt-2.5 flex items-center gap-3">
            <Metric value={`#${data.challenge.rank}`} size="md" tone="accent" />
            <p className="flex-1 text-[12px] leading-relaxed text-foam-50">
              {t('home.challenge.ranked', { metric: data.challenge.metricLabel })}
            </p>
          </div>
        </Panel>
      </Link>
    ) : null,
  };

  return (
    <ScreenBody>
      <Surface>
        <Hero
          kicker={copy('homeKicker')}
          stats={
            <Seam className="mt-3 bg-abyss/50">
              <SeamCell className="px-3 py-2.5">
                <Metric value={streak.current} size="md" />
                <Label className="mt-0.5 block">{copy('streakLabel')}</Label>
              </SeamCell>
              <SeamCell className="px-3 py-2.5">
                <Metric
                  value={(units.value(data.monthVolumeKg, 0) / 1000).toFixed(1)}
                  unit={units.system === 'imperial' ? t('home.hero.unitImperial') : t('home.hero.unitMetric')}
                  size="md"
                />
                <Label className="mt-0.5 block">{t('home.hero.volume')}</Label>
              </SeamCell>
              <SeamCell className="px-3 py-2.5">
                <Metric value={`A${level.level}`} size="md" tone="accent" />
                <Label className="mt-0.5 block">{t('home.stats.tier')}</Label>
              </SeamCell>
            </Seam>
          }
        >
          <Display size="xl" className="mt-2">
            {copy('homeHeroA')}
            <br />
            <span className="text-sonar">{copy('homeHeroB')}</span>
          </Display>
        </Hero>

        <Stack>
          <InstallBanner />
          {data.order
            .filter((key) => !CARD_ROUTE[key] || licensed(CARD_ROUTE[key]))
            .map((key) => cards[key])
            .filter(Boolean)}

          {quickActions.length > 0 ? (
            <>
              <SectionRule>{t('home.quick.title')}</SectionRule>
              {/* Each is one link styled as a button, not a button inside a
                  link: nested controls are two Tab stops for one action and
                  are announced twice. */}
              <div className="grid grid-cols-2 gap-2.5">
                {quickActions.map((action) => (
                  <Link key={action.to} to={action.to} className="sf-btn w-full">
                    {t(action.label)}
                  </Link>
                ))}
              </div>
            </>
          ) : null}
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

/**
 * Today, on one card (S08): the pass, today's class, today's workout and
 * anything owed. Each row opens the screen that does something about it, when
 * the gym has that area. Rows stack label over value and wrap, so a long
 * Hindi line never pushes the card wider than a 360 px phone.
 */
function TodayCard({ data, licensed }: { data: HomePayload; licensed: (path: string) => boolean }) {
  const t = useHomeT();
  const { training, membership, nextBooking, outstanding } = data;
  const classToday = nextBooking && nextBooking.isToday ? nextBooking : null;

  const pass = !membership ? t('home.today.pass.none') : membership.entitled ? t('home.today.pass.ready') : t('home.today.pass.blocked');
  const passTone = membership?.entitled ? 'good' : 'warn';

  const lesson = classToday
    ? classToday.cancelled
      ? t('home.today.class.cancelled', { name: classToday.name })
      : t('home.today.class.at', { time: classToday.localTime, name: classToday.name })
    : t('home.today.class.none');

  const workout =
    training.state === 'no_program'
      ? t('home.today.workout.noPlan')
      : training.state === 'rest'
        ? t('home.today.workout.rest')
        : training.state === 'done'
          ? t('home.today.workout.done', { title: training.title })
          : training.state === 'in_progress'
            ? t('home.today.workout.inProgress', { title: training.title })
            : t('home.today.workout.ready', { title: training.title, minutes: training.estimatedMin });

  const owed = outstanding.totalMinor > 0;
  const rows: Array<{ id: string; to: string; label: string; value: string; tone?: 'good' | 'warn' | 'bad' }> = [
    { id: 'pass', to: '/pass', label: t('home.today.pass.title'), value: pass, tone: passTone },
    { id: 'class', to: '/book', label: t('home.today.class.title'), value: lesson, ...(classToday?.cancelled ? { tone: 'bad' as const } : {}) },
    { id: 'workout', to: training.state === 'ready' || training.state === 'in_progress' ? '/workout' : '/train', label: t('home.today.workout.title'), value: workout },
    {
      id: 'dues',
      to: '/billing',
      label: t('home.today.dues.title'),
      value: owed ? t('home.today.dues.amount', { amount: formatMoney(outstanding.totalMinor) }) : t('home.today.dues.none'),
      ...(owed ? { tone: 'warn' as const } : {}),
    },
  ];

  const toneClass = { good: 'text-kelp', warn: 'text-flare', bad: 'text-chum' } as const;

  return (
    <Panel tone="accent" as="section" aria-labelledby="home-today-title" data-testid="home-today">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-line px-3.5 py-2.5">
        <h2 id="home-today-title" className="font-utility text-[11px] font-semibold uppercase tracking-[0.2em] text-sonar">
          {t('home.today.title')}
        </h2>
        <span className="min-w-0 text-[11px] tracking-[0.04em] text-foam-50">{formatCalendarDate(data.today.date, 'weekdayLong')}</span>
      </div>
      <ul className="flex flex-col">
        {rows.map((row) => {
          const body = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{row.label}</span>
                <span className={`mt-0.5 block break-words text-[14px] leading-snug ${row.tone ? toneClass[row.tone] : 'text-foam'}`}>{row.value}</span>
              </span>
            </>
          );
          return (
            <li key={row.id} className="border-b border-line last:border-b-0">
              {licensed(row.to) ? (
                <Link to={row.to} className="flex min-h-11 items-center gap-3 px-3.5 py-2.5 hover:bg-wash-sonar" data-testid={`home-today-${row.id}`}>
                  {body}
                  <span aria-hidden="true" className="flex-none text-foam-45">
                    ›
                  </span>
                </Link>
              ) : (
                <div className="flex min-h-11 items-center gap-3 px-3.5 py-2.5" data-testid={`home-today-${row.id}`}>
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function HomeSkeleton() {
  return (
    <ScreenBody>
      <div className="border-b border-line px-4 pb-5 pt-6">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="mt-3 h-11 w-56" />
        <Skeleton className="mt-3 h-16 w-full" />
      </div>
      <Stack>
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-28 w-full" />
      </Stack>
    </ScreenBody>
  );
}
