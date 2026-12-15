import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PtAvailabilityView, PtBookingView, PtOpenSlots, TrainerTodayView } from '@shark/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import PtScreen from '../Pt';
import TrainerScreen from '../Trainer';
import { clockToMinutes, minutesToClock } from '../pt/Availability';
import { deskRefusal } from '../pt/BookForMember';
import { translatorFor } from '../../lib/i18n';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* The console's PT desk (S07, K-67) at a phone's width: booking PT for a
   member, the upcoming sessions with cancel, and trainer availability; and
   Today's day navigation with cancel on the trainer console. */

const PT_TABS = ['book', 'availability'];
const TRAINER_TABS = ['today', 'clients', 'commission'];
const screens = [
  { path: '/pt', component: PtScreen, validateSearch: (s: Record<string, unknown>) => ({ tab: PT_TABS.includes(s.tab as string) ? s.tab : 'book' }) },
  { path: '/trainer', component: TrainerScreen, validateSearch: (s: Record<string, unknown>) => ({ tab: TRAINER_TABS.includes(s.tab as string) ? s.tab : 'today' }) },
];

const trainers = {
  branchId: 'br_kor',
  items: [
    { trainerId: 'stf_nikhil', name: 'Nikhil', hasAvailability: false },
    { trainerId: 'stf_priya', name: 'Priya', hasAvailability: true },
  ],
};

/** 07:00 and 08:00 IST on Monday 16 December 2030; nothing on the 17th. */
const slots: PtOpenSlots = {
  trainerId: 'stf_priya',
  trainerName: 'Priya',
  branchId: 'br_kor',
  timeZone: 'Asia/Kolkata',
  days: [
    { date: '2030-12-16', slots: [{ startsAt: '2030-12-16T01:30:00.000Z', endsAt: '2030-12-16T02:30:00.000Z' }, { startsAt: '2030-12-16T02:30:00.000Z', endsAt: '2030-12-16T03:30:00.000Z' }] },
    { date: '2030-12-17', slots: [] },
  ],
};

const session: PtBookingView = {
  id: 'apt_9',
  source: 'booking',
  memberId: 'mbr_1',
  memberName: 'SAMPLE Aman',
  memberNo: 'SF-1',
  trainerId: 'stf_priya',
  trainerName: 'Priya',
  branchId: 'br_kor',
  startsAt: '2030-12-20T12:30:00.000Z',
  endsAt: '2030-12-20T13:30:00.000Z',
  state: 'booked',
  creditState: 'reserved',
  creditsUsed: 1,
  bookedBy: 'staff',
  bookingNote: 'SAMPLE knee',
  notes: null,
  cancelledAt: null,
  cancelReason: null,
  completedAt: null,
};

const availability = (over: Partial<PtAvailabilityView> = {}): PtAvailabilityView => ({
  trainerId: 'stf_priya',
  trainerName: 'Priya',
  branchId: 'br_kor',
  timeZone: 'Asia/Kolkata',
  windows: [
    { id: 'tav_2', trainerId: 'stf_priya', branchId: 'br_kor', weekday: 2, startMinute: 1020, endMinute: 1200, slotMinutes: 60 },
    { id: 'tav_1', trainerId: 'stf_priya', branchId: 'br_kor', weekday: 0, startMinute: 420, endMinute: 660, slotMinutes: 60 },
  ],
  exceptions: [{ id: 'tax_1', trainerId: 'stf_priya', branchId: 'br_kor', onDate: '2030-12-25', kind: 'off', startMinute: null, endMinute: null, slotMinutes: null, reason: 'SAMPLE festival' }],
  canEdit: true,
  ...over,
});

type Options = { method?: string; body?: unknown; idempotencyKey?: string; branchId?: string | null };
type Handler = (path: string, options?: Options) => unknown;

function serve(overrides: Record<string, Handler> = {}) {
  apiMock.mockImplementation((path: string, options?: Options) => {
    const key = `${options?.method ?? 'GET'} ${path.split('?')[0]}`;
    if (overrides[key]) return Promise.resolve().then(() => overrides[key]!(path, options));
    if (key === 'GET /admin/pt/trainers') return Promise.resolve(trainers);
    if (key === 'GET /admin/pt/slots') return Promise.resolve(slots);
    if (key === 'GET /admin/pt/bookings') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/pt/availability') {
      const trainerId = new URLSearchParams(path.split('?')[1]).get('trainerId') ?? 'stf_priya';
      return Promise.resolve(availability({ trainerId, trainerName: trainerId === 'stf_nikhil' ? 'Nikhil' : 'Priya' }));
    }
    if (key === 'GET /admin/members') return Promise.resolve({ items: [{ id: 'mbr_1', memberNo: 'SF-1', name: 'SAMPLE Aman', lifecycle: 'active' }] });
    return Promise.resolve({ ok: true });
  });
}

const calls = (method: string, path: string) => apiMock.mock.calls.filter(([p, o]) => String(p).split('?')[0] === path && ((o as Options | undefined)?.method ?? 'GET') === method);

/** Nothing on the desk may be wider than a 360 px phone. */
function expectPhoneFriendly(container: HTMLElement) {
  expect(container.querySelector('table')).toBeNull();
  for (const element of container.querySelectorAll<HTMLElement>('[class]')) {
    for (const match of element.className.toString().matchAll(/(?:^|\s)(?:min-)?w-\[(\d+)px\]/g)) {
      expect(Number(match[1]), element.className).toBeLessThanOrEqual(360);
    }
  }
}

beforeEach(() => {
  apiMock.mockReset();
  setOnline(true);
  signInAs('reception');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
  window.dispatchEvent(new Event('resize'));
});
afterEach(() => {
  setOnline(true);
  useLocale.setState({ locale: 'en' } as never);
});

describe('states', () => {
  it('is not open to a role without PT', async () => {
    signInAs('accountant');
    renderScreen('/pt', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('loads, then says when the branch has no trainers', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderScreen('/pt', screens);
    expect(await screen.findByLabelText('Loading trainers…')).toBeInTheDocument();
    resolve({ branchId: 'br_kor', items: [] });
    expect(await screen.findByText('No trainers at this branch')).toBeInTheDocument();
  });

  it('shows an error with retry, and the plan state when PT is not licensed', async () => {
    apiMock.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'SAMPLE server down', requestId: 'req_1' } } as never)));
    const first = renderScreen('/pt', screens);
    expect(await screen.findByText('Could not load the trainers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'x', requestId: 'r', details: { module: 'pt' } } } as never)));
    renderScreen('/pt', screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('warns offline and offers no time to book', async () => {
    setOnline(false);
    serve();
    renderScreen('/pt', screens);
    expect(await screen.findByText(/^Offline\. Nothing can be booked/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Choose 07:00 with Priya' })).toBeDisabled();
  });
});

describe('Book PT for a member', () => {
  it('finds the member, shows open times in branch time and books with a request key', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/pt/bookings': () => ({ booking: { ...session, startsAt: '2030-12-16T01:30:00.000Z' }, replayed: false }) });
    const { container } = renderScreen('/pt', screens);
    // The trainer with open times is chosen first; one without says so.
    const trainer = await screen.findByLabelText('Trainer');
    expect((trainer as HTMLSelectElement).value).toBe('stf_priya');
    expect(within(trainer).getByRole('option', { name: 'Nikhil (no open times yet)' })).toBeInTheDocument();
    const day = await screen.findByRole('button', { name: /^Monday, 16 Dec, 2 open times$/ });
    expect(day).toHaveAttribute('aria-pressed', 'true');
    expect(day.className).toContain('min-h-11');
    expect(screen.getByText('Times are branch time (Asia/Kolkata).')).toBeInTheDocument();

    // A time before a member: the desk is told what is missing.
    await user.click(screen.getByRole('button', { name: 'Choose 07:00 with Priya' }));
    expect(screen.getByText('Choose the member first, then a time.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Member'), 'Am');
    await user.click(await screen.findByRole('button', { name: 'Choose SAMPLE Aman' }));
    expect(screen.getByText('SAMPLE Aman · SF-1')).toBeInTheDocument();
    expect(screen.getByText('SAMPLE Aman with Priya, Monday, 16 Dec at 07:00.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Note for the trainer (optional)'), 'SAMPLE knee');
    const bookButton = screen.getByRole('button', { name: 'Book session' });
    expect(bookButton.className).toContain('min-h-11');
    await user.click(bookButton);

    expect(await screen.findByText('Booked: SAMPLE Aman with Priya, Mon, 16 Dec at 07:00.')).toBeInTheDocument();
    const options = (calls('POST', '/admin/pt/bookings') as Array<[string, Options]>)[0]![1];
    expect(options.body).toEqual({ memberId: 'mbr_1', trainerId: 'stf_priya', branchId: 'br_kor', startsAt: '2030-12-16T01:30:00.000Z', note: 'SAMPLE knee' });
    expect(options.idempotencyKey).toMatch(/^pt-desk:stf_priya:/);
    expect(calls('GET', '/admin/members')[0]![0]).toBe('/admin/members?q=Am&limit=6');
    expectPhoneFriendly(container);
  });

  it('names a refusal and keeps the server’s sentence', async () => {
    const user = userEvent.setup();
    serve({
      'POST /admin/pt/bookings': () => {
        throw new ApiError(402, { error: { code: 'ENTITLEMENT_MISSING', message: 'SAMPLE no credit', requestId: 'r', details: { code: 'PT_NO_CREDIT' } } } as never);
      },
    });
    renderScreen('/pt', screens);
    await user.type(await screen.findByLabelText('Member'), 'Am');
    await user.click(await screen.findByRole('button', { name: 'Choose SAMPLE Aman' }));
    await user.click(await screen.findByRole('button', { name: 'Choose 08:00 with Priya' }));
    await user.click(screen.getByRole('button', { name: 'Book session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The member has no PT credit to use.');
    expect(alert).toHaveTextContent('SAMPLE no credit');
  });

  it('lists upcoming sessions and cancels one with the credit back', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/pt/bookings': () => ({ items: [session] }),
      'POST /admin/pt/bookings/apt_9/cancel': () => ({ booking: { ...session, state: 'cancelled', creditState: 'refunded' } }),
    });
    renderScreen('/pt', screens);
    // 12:30 UTC is 18:00 in India.
    expect(await screen.findByText('Fri, 20 Dec, 18:00–19:00')).toBeInTheDocument();
    expect(screen.getByText('SF-1 · with Priya')).toBeInTheDocument();
    expect(calls('GET', '/admin/pt/bookings')[0]![0]).toMatch(/^\/admin\/pt\/bookings\?state=booked&from=.+&limit=50$/);
    await user.click(screen.getByRole('button', { name: 'Cancel the session with SAMPLE Aman' }));
    await user.type(screen.getByLabelText('Reason (optional)'), 'SAMPLE travel');
    await user.click(screen.getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByText('Cancelled. The member’s credit is back.')).toBeInTheDocument();
    expect(calls('POST', '/admin/pt/bookings/apt_9/cancel')[0]![1]).toEqual({ method: 'POST', body: { reason: 'SAMPLE travel' } });
  });

  it('a trainer sees only themselves to book with', async () => {
    signInAs('trainer', { staffId: 'stf_priya' } as never);
    serve({ 'GET /admin/pt/trainers': () => ({ branchId: 'br_kor', items: [{ trainerId: 'stf_priya', name: 'Priya', hasAvailability: true }] }) });
    renderScreen('/pt', screens);
    const trainer = await screen.findByLabelText('Trainer');
    expect(within(trainer).getAllByRole('option')).toHaveLength(1);
  });
});

describe('desk refusals', () => {
  const t = translatorFor('en');
  const refused = (code: string, status = 409) => new ApiError(status, { error: { code: 'CONFLICT', message: `SAMPLE ${code}`, requestId: 'r', details: { code } } } as never);

  it('names every booking refusal and keeps the server’s sentence', () => {
    expect(deskRefusal(t, refused('PT_CREDIT_BOUND_TO_OTHER_TRAINER', 402))).toEqual({ title: 'The member’s PT credits are for another trainer.', body: 'SAMPLE PT_CREDIT_BOUND_TO_OTHER_TRAINER' });
    expect(deskRefusal(t, refused('PT_CREDIT_EXPIRES_BEFORE_SESSION', 402)).title).toBe('The member’s PT credits expire before this session.');
    expect(deskRefusal(t, refused('PT_TRAINER_DOUBLE_BOOKED')).title).toBe('That time is no longer open.');
    expect(deskRefusal(t, refused('PT_SLOT_UNAVAILABLE')).title).toBe('That time is no longer open.');
    expect(deskRefusal(t, refused('PT_MEMBER_DOUBLE_BOOKED')).title).toBe('The member already has a PT session at that time.');
    expect(deskRefusal(t, refused('PT_BRANCH_NOT_MEMBERS', 422)).title).toBe('This booking is not possible at this branch.');
    expect(deskRefusal(t, refused('PT_TRAINER_NOT_AT_BRANCH', 422)).title).toBe('This booking is not possible at this branch.');
  });

  it('falls back to a plain sentence for anything else, with no detail it cannot vouch for', () => {
    expect(deskRefusal(t, refused('SOMETHING_NEW')).title).toBe('The booking did not go through.');
    expect(deskRefusal(t, new Error('network'))).toEqual({ title: 'The booking did not go through.', body: null });
  });
});

describe('Availability', () => {
  it('lists weekly times by day and dated changes, and removes one', async () => {
    const user = userEvent.setup();
    signInAs('branch_manager');
    serve();
    const { container } = renderScreen('/pt?tab=availability', screens);
    const windows = await screen.findByRole('region', { name: 'Weekly times' });
    const rows = within(windows).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Monday, 07:00–11:00 · 60-minute sessions');
    expect(rows[1]).toHaveTextContent('Wednesday, 17:00–20:00 · 60-minute sessions');
    expect(screen.getByText('Wed, 25 Dec: off, all day')).toBeInTheDocument();
    expect(screen.getByText('SAMPLE festival')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Monday 07:00–11:00' }));
    expect(await screen.findByText('Removed. Sessions already booked stay booked.')).toBeInTheDocument();
    expect(calls('DELETE', '/admin/pt/availability/windows/tav_1')).toHaveLength(1);
    expectPhoneFriendly(container);
  });

  it('adds weekly times for the chosen trainer, and says when they overlap', async () => {
    const user = userEvent.setup();
    signInAs('branch_manager');
    let attempts = 0;
    serve({
      'POST /admin/pt/availability/windows': () => {
        attempts += 1;
        if (attempts === 1) throw new ApiError(409, { error: { code: 'CONFLICT', message: 'x', requestId: 'r', details: { code: 'PT_WINDOW_OVERLAP' } } } as never);
        return { window: {} };
      },
    });
    renderScreen('/pt?tab=availability', screens);
    const form = await screen.findByRole('form', { name: 'Add weekly times' });
    await user.selectOptions(within(form).getByLabelText('Day of the week'), 'Saturday');
    await user.clear(within(form).getByLabelText('From'));
    await user.type(within(form).getByLabelText('From'), '06:30');
    await user.clear(within(form).getByLabelText('Until'));
    await user.type(within(form).getByLabelText('Until'), '09:00');
    await user.selectOptions(within(form).getByLabelText('Session length'), '45 minutes');
    await user.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Those times overlap times this trainer already has.');
    await user.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(calls('POST', '/admin/pt/availability/windows')[0]![1]!.body).toEqual({ trainerId: 'stf_nikhil', branchId: 'br_kor', weekday: 5, startMinute: 390, endMinute: 540, slotMinutes: 45 });
  });

  it('adds extra times on a date, which need a start, an end and a length', async () => {
    const user = userEvent.setup();
    signInAs('branch_manager');
    serve();
    renderScreen('/pt?tab=availability', screens);
    const form = await screen.findByRole('form', { name: 'Add a day off or extra times' });
    await user.clear(within(form).getByLabelText('Date'));
    await user.type(within(form).getByLabelText('Date'), '2030-12-24');
    await user.click(within(form).getByRole('button', { name: 'Extra times' }));
    const add = within(form).getByRole('button', { name: 'Add' });
    expect(add).toBeDisabled();
    await user.type(within(form).getByLabelText('From'), '21:00');
    await user.type(within(form).getByLabelText('Until'), '22:00');
    await user.click(add);
    await waitFor(() => expect(calls('POST', '/admin/pt/availability/exceptions')).toHaveLength(1));
    expect(calls('POST', '/admin/pt/availability/exceptions')[0]![1]!.body).toEqual({
      trainerId: 'stf_nikhil', branchId: 'br_kor', onDate: '2030-12-24', kind: 'extra', startMinute: 1260, endMinute: 1320, slotMinutes: 60, reason: null,
    });
  });

  it('is read only when the server says this person may not change it', async () => {
    serve({ 'GET /admin/pt/availability': () => availability({ canEdit: false }) });
    renderScreen('/pt?tab=availability', screens);
    expect(await screen.findByText(/You can see these times/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('opens on the trainer’s own times', async () => {
    signInAs('trainer', { staffId: 'stf_priya' } as never);
    serve();
    renderScreen('/pt?tab=availability', screens);
    await screen.findByRole('region', { name: 'Weekly times' });
    expect(calls('GET', '/admin/pt/availability')[0]![0]).toBe('/admin/pt/availability?trainerId=stf_priya&branchId=br_kor');
  });

  it('reads and writes clock times exactly', () => {
    expect(minutesToClock(420)).toBe('07:00');
    expect(minutesToClock(1439)).toBe('23:59');
    expect(clockToMinutes('06:30')).toBe(390);
    expect(clockToMinutes('24:00')).toBe(1440);
    expect(clockToMinutes('24:30')).toBeNull();
    expect(clockToMinutes('7:00')).toBeNull();
    expect(clockToMinutes('07:75')).toBeNull();
  });
});

describe('Today: another day, and cancel', () => {
  const day = (date: string, ptSessions: PtBookingView[]): TrainerTodayView => ({
    date,
    timeZone: 'Asia/Kolkata',
    branchId: 'br_kor',
    classes: [],
    ptSessions,
    classesLicensed: true,
    ptLicensed: true,
  });

  it('moves to the next day and cancels a session there', async () => {
    const user = userEvent.setup();
    signInAs('trainer', { staffId: 'stf_priya' } as never);
    apiMock.mockImplementation((path: string, options?: Options) => {
      if (path === '/admin/trainer/today') return Promise.resolve(day('2030-12-19', []));
      if (path === '/admin/trainer/today?date=2030-12-20') return Promise.resolve(day('2030-12-20', [session]));
      if (path === '/admin/pt/bookings/apt_9/cancel' && options?.method === 'POST') return Promise.resolve({ booking: { ...session, state: 'cancelled' } });
      return Promise.resolve({});
    });
    renderScreen('/trainer', screens);
    expect(await screen.findByText('A clear day')).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Next day' });
    expect(next.className).toContain('min-h-11');
    await user.click(next);
    expect(await screen.findByText('SAMPLE Aman')).toBeInTheDocument();
    expect((screen.getByLabelText('Day') as HTMLInputElement).value).toBe('2030-12-20');
    await user.click(screen.getByRole('button', { name: 'Cancel the session with SAMPLE Aman' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(calls('POST', '/admin/pt/bookings/apt_9/cancel')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Cancel the session with SAMPLE Aman' }));
    await user.click(screen.getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByText('Cancelled. The member’s credit is back.')).toBeInTheDocument();
    expect(calls('POST', '/admin/pt/bookings/apt_9/cancel')[0]![1]).toEqual({ method: 'POST', body: { reason: null } });
    await user.click(screen.getByRole('button', { name: 'Back to today' }));
    expect(await screen.findByText('A clear day')).toBeInTheDocument();
  });

  it('picks a day from the date field, and offers no cancel on a session that has started', async () => {
    signInAs('trainer', { staffId: 'stf_priya' } as never);
    const started = { ...session, startsAt: new Date(Date.now() - 10 * 60_000).toISOString(), endsAt: new Date(Date.now() + 50 * 60_000).toISOString() };
    apiMock.mockImplementation((path: string) => Promise.resolve(path.includes('date=2030-12-20') ? day('2030-12-20', [started]) : day('2030-12-19', [])));
    renderScreen('/trainer', screens);
    const field = await screen.findByLabelText('Day');
    // A half-typed date changes nothing; a whole one moves the day.
    fireEvent.change(field, { target: { value: '' } });
    expect((field as HTMLInputElement).value).toBe('2030-12-19');
    fireEvent.change(field, { target: { value: '2030-12-20' } });
    expect(await screen.findByText('SAMPLE Aman')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cancel the session/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark the session with SAMPLE Aman attended' })).toBeInTheDocument();
  });
});

describe('Hindi (draft)', () => {
  it('shows the desk in Hindi', async () => {
    useLocale.setState({ locale: 'hi' } as never);
    serve();
    renderScreen('/pt', screens);
    expect(await screen.findByText('सदस्य के लिए PT बुक करें')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Priya के साथ 07:00 चुनें' })).toBeInTheDocument();
  });
});
