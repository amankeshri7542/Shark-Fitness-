import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Viewer } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ to, params, children, className, ...rest }: { to: string; params?: Record<string, string>; children: React.ReactNode; className?: string }) => (
    <a href={Object.entries(params ?? {}).reduce((href, [key, value]) => href.replace(`$${key}`, value), to)} className={className} {...rest}>
      {children}
    </a>
  ),
}));

import { ApiError } from '../../lib/api';
import HomeScreen from '../Home';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../lib/store';

const viewer: Viewer = {
  userId: 'usr_aman',
  tenantId: 'ten_shark',
  memberId: 'mbr_aman',
  staffId: null,
  name: 'Aman Mehta',
  initials: 'AM',
  email: 'aman@sharkfitness.in',
  role: 'member',
  accountState: 'active',
  homeBranchId: 'br_kor',
  permittedBranchIds: ['br_kor'],
  permissions: [],
  preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false },
};

const training = (overrides: Record<string, unknown> = {}) => ({
  state: 'ready',
  programDayId: 'pd_mon',
  assignmentId: 'asg_1',
  title: 'Lower A',
  blockLabel: 'Week 3 · Strength',
  exerciseCount: 5,
  setCount: 18,
  estimatedMin: 55,
  coachName: 'Rehan Khan',
  completedSets: 0,
  ...overrides,
});

/** GET /member/home as routes/member/home.ts sends it. */
function payload(overrides: Record<string, unknown> = {}) {
  return {
    member: { firstName: 'Aman', initials: 'AM', memberNo: 'SF-40219' },
    branch: { id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' },
    today: { date: '2026-11-26', label: 'Thursday 26 Nov' },
    order: ['membership_issue', 'next_booking', 'training', 'stats', 'coach', 'occupancy', 'challenge'],
    membership: { id: 'msh_1', productName: 'Depot Monthly', state: 'grace', endsOn: '2026-11-30', autoRenew: false, allBranches: false, entitled: true },
    membershipIssue: {
      severity: 'warning',
      title: 'Payment overdue',
      body: 'You can still check in until 2 Dec. Pay to keep your access.',
      action: { label: 'Pay now', to: '/billing' },
    },
    outstanding: { totalMinor: 295000, invoiceCount: 1 },
    training: training(),
    nextBooking: {
      bookingId: 'bkg_1', sessionId: 'ses_1', name: 'Engine Room', roomName: 'Floor', trainerName: 'Rehan', localTime: '18:00',
      startsAt: '2026-11-26T12:30:00Z', isToday: true, seatNo: 4, capacity: 12, cancelled: false, cancelledReason: null, startsInMin: 90,
    },
    occupancy: { inside: 34, capacity: 120, label: 'quiet', pct: 28 },
    streak: { current: 6, longest: 14, thisWeek: 3, weeklyTarget: 4, week: [true, true, false, true, false, false, false], atRisk: false },
    level: { level: 4, name: 'Reef', xp: 2400, progressPct: 40, xpIntoLevel: 400, xpForNextLevel: 1000, nextName: 'Shelf' },
    monthVolumeKg: 18250,
    coachMessage: { body: 'Great squats yesterday. Add 2.5 kg on Monday.', senderName: 'Rehan Khan', relativeTime: '3h', conversationId: 'cnv_1', unread: true },
    adaptive: null,
    challenge: { id: 'chl_1', name: 'November attendance', daysLeft: 4, rank: 2, score: 9, metricLabel: 'sessions' },
    unreadNotifications: 1,
    ...overrides,
  };
}

function renderHome(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <HomeScreen />
    </QueryClientProvider>,
  );
}

/** What routes/member/home.ts sends since S08: `today` leads, a class today rides on it. */
const todayPayload = (overrides: Record<string, unknown> = {}) =>
  payload({
    order: ['today', 'membership_issue', 'training', 'stats', 'coach', 'occupancy', 'challenge'],
    training: training({ block: 'A', week: 3 }),
    ...overrides,
  });

beforeEach(() => {
  localStorage.clear();
  useSession.setState({ viewer, status: 'signed-in' } as never);
});
afterEach(() => {
  act(() => useLocale.setState({ locale: 'en' }));
  api.mockReset();
  navigate.mockReset();
});

describe('Home "today" (S08)', () => {
  it('leads with today: the pass, today’s class, the workout and dues, each opening its screen', async () => {
    api.mockResolvedValue(todayPayload());
    renderHome();
    const card = await screen.findByTestId('home-today');
    expect(within(card).getByRole('heading', { level: 2, name: 'Today' })).toBeInTheDocument();
    expect(within(card).getByText('Thursday, 26 Nov')).toBeInTheDocument();
    expect(screen.getByTestId('home-today-pass')).toHaveAttribute('href', '/pass');
    expect(screen.getByTestId('home-today-pass')).toHaveTextContent('Ready at the door');
    expect(screen.getByTestId('home-today-class')).toHaveAttribute('href', '/book');
    expect(screen.getByTestId('home-today-class')).toHaveTextContent('18:00 · Engine Room');
    expect(screen.getByTestId('home-today-workout')).toHaveAttribute('href', '/workout');
    expect(screen.getByTestId('home-today-workout')).toHaveTextContent('Lower A · about 55 min');
    expect(screen.getByTestId('home-today-dues')).toHaveAttribute('href', '/billing');
    expect(screen.getByTestId('home-today-dues')).toHaveTextContent('₹2,950.00 due');
    // The today card comes before every other card.
    const issue = screen.getByText('Payment overdue');
    expect(card.compareDocumentPosition(issue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The block label is written by the app, not taken from the server's English.
    expect(screen.getByText('Block A · Week 3')).toBeInTheDocument();
  });

  it('every row is a 44 px target that wraps instead of overflowing a 360 px phone', async () => {
    api.mockResolvedValue(todayPayload());
    renderHome();
    await screen.findByTestId('home-today');
    for (const id of ['pass', 'class', 'workout', 'dues']) {
      const row = screen.getByTestId(`home-today-${id}`);
      expect(row.className).toContain('min-h-11');
      expect(row.querySelector('.break-words')).not.toBeNull();
      expect(row.innerHTML).not.toMatch(/w-\[\d{3,}px\]|whitespace-nowrap/);
    }
  });

  it('empty day: no membership, no class, no plan, nothing owed', async () => {
    api.mockResolvedValue(
      todayPayload({
        order: ['today', 'training', 'stats', 'occupancy'],
        membership: null,
        membershipIssue: null,
        nextBooking: null,
        outstanding: { totalMinor: 0, invoiceCount: 0 },
        training: training({ state: 'no_program', title: 'No plan assigned yet', block: null, week: null }),
        challenge: null,
        coachMessage: null,
      }),
    );
    renderHome();
    await screen.findByTestId('home-today');
    expect(screen.getByTestId('home-today-pass')).toHaveTextContent('No membership yet');
    expect(screen.getByTestId('home-today-class')).toHaveTextContent('No class booked today');
    expect(screen.getByTestId('home-today-workout')).toHaveTextContent('No plan assigned yet');
    expect(screen.getByTestId('home-today-workout')).toHaveAttribute('href', '/train');
    expect(screen.getByTestId('home-today-dues')).toHaveTextContent('Nothing due');
  });

  it('a lapsed membership says the door will not open; a cancelled class says so', async () => {
    api.mockResolvedValue(
      todayPayload({
        membership: { ...payload().membership, state: 'expired', entitled: false },
        nextBooking: { ...payload().nextBooking, cancelled: true, cancelledReason: 'Coach unwell' },
      }),
    );
    renderHome();
    await screen.findByTestId('home-today');
    expect(screen.getByTestId('home-today-pass')).toHaveTextContent('No entry until your membership is sorted');
    expect(screen.getByTestId('home-today-class')).toHaveTextContent('Engine Room was cancelled');
  });

  it('a class on a later day is not today’s class', async () => {
    api.mockResolvedValue(todayPayload({ nextBooking: { ...payload().nextBooking, isToday: false } }));
    renderHome();
    expect(await screen.findByTestId('home-today-class')).toHaveTextContent('No class booked today');
  });

  it('rows for areas the gym has not bought show the fact but do not link', async () => {
    useSession.setState({ viewer: { ...viewer, modules: ['core', 'member_app', 'training'] }, status: 'signed-in' } as never);
    api.mockResolvedValue(todayPayload());
    renderHome();
    await screen.findByTestId('home-today');
    expect(screen.getByTestId('home-today-workout').tagName).toBe('A');
    for (const id of ['pass', 'class', 'dues']) expect(screen.getByTestId(`home-today-${id}`).tagName).toBe('DIV');
  });

  it('a login that is not a member’s gets a plain no-permission state, not an error', async () => {
    api.mockRejectedValue(new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Members only', requestId: 'req_1' } }));
    renderHome();
    expect(await screen.findByRole('heading', { name: 'Home is for members' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('in Hindi: the card, the figures and the dates are Hindi, with Latin digits', async () => {
    act(() => useLocale.setState({ locale: 'hi' }));
    api.mockResolvedValue(todayPayload());
    renderHome();
    const card = await screen.findByTestId('home-today');
    expect(within(card).getByRole('heading', { level: 2, name: 'आज' })).toBeInTheDocument();
    expect(within(card).getByText('गुरुवार, 26 नव॰')).toBeInTheDocument();
    expect(screen.getByTestId('home-today-pass')).toHaveTextContent('दरवाज़े पर तैयार');
    expect(screen.getByTestId('home-today-workout')).toHaveTextContent('Lower A · लगभग 55 मिनट');
    expect(screen.getByTestId('home-today-dues')).toHaveTextContent('₹2,950.00 बकाया');
    expect(screen.getByText('ब्लॉक A · हफ़्ता 3')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'क्लास बुक करें' })).toHaveAttribute('href', '/book');
    expect(card.textContent).not.toMatch(/[०-९]/);
  });

  it('in Hindi the error and retry are Hindi too', async () => {
    act(() => useLocale.setState({ locale: 'hi' }));
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'x', requestId: 'req_home' } }));
    renderHome();
    expect(await screen.findByRole('heading', { name: 'आपका दिन लोड नहीं हो सका' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'फिर से कोशिश करें' })).toBeInTheDocument();
  });
});
