import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Viewer } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { ApiError, OfflineError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../lib/store';
import PtScreen from '../Pt';

/* S07 (K-66): the member books personal training. */

const viewer = {
  userId: 'usr_m', tenantId: 'ten_shark', memberId: 'mbr_m', staffId: null, name: 'Sample Member', initials: 'SM', email: null,
  role: 'member', accountState: 'active', homeBranchId: 'br_kor', permittedBranchIds: ['br_kor'], permissions: [],
  preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false },
  modules: ['member_app', 'classes', 'pt', 'training'],
} as unknown as Viewer;

const branches = [{ id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' }];

const trainers = { branchId: 'br_kor', items: [{ trainerId: 'stf_priya', name: 'Priya Shah' }, { trainerId: 'stf_rehan', name: 'Rehan Ali' }] };

/** 07:00 and 08:00 IST on 16 December, 06:00 IST on 17 December. The test machine runs in UTC. */
const availability = (trainerId = 'stf_priya', trainerName = 'Priya Shah') => ({
  trainerId,
  trainerName,
  branchId: 'br_kor',
  timeZone: 'Asia/Kolkata',
  days: [
    { date: '2030-12-16', slots: [{ startsAt: '2030-12-16T01:30:00.000Z', endsAt: '2030-12-16T02:30:00.000Z' }, { startsAt: '2030-12-16T02:30:00.000Z', endsAt: '2030-12-16T03:30:00.000Z' }] },
    { date: '2030-12-17', slots: [{ startsAt: '2030-12-17T00:30:00.000Z', endsAt: '2030-12-17T01:30:00.000Z' }] },
    { date: '2030-12-18', slots: [] },
  ],
});

const booking = (over: Record<string, unknown> = {}) => ({
  id: 'apt_1', source: 'booking', memberId: 'mbr_m', memberName: 'Sample Member', memberNo: 'SF-1', trainerId: 'stf_priya', trainerName: 'Priya Shah',
  branchId: 'br_kor', startsAt: '2030-12-20T12:30:00.000Z', endsAt: '2030-12-20T13:30:00.000Z', state: 'booked', creditState: 'reserved', creditsUsed: 1,
  bookedBy: 'member', bookingNote: null, notes: null, cancelledAt: null, cancelReason: null, completedAt: null,
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown; idempotencyKey?: string }) => unknown;

function serve(input: { mine?: unknown; trainers?: unknown; slots?: (trainerId: string) => unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown; idempotencyKey?: string }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path.split('?')[0]}`];
    if (handler) return handler(options);
    if (path.startsWith('/member/pt/trainers')) return input.trainers ?? trainers;
    if (path.startsWith('/member/pt/availability')) {
      const trainerId = new URLSearchParams(path.split('?')[1]).get('trainerId')!;
      return input.slots ? input.slots(trainerId) : availability(trainerId, trainerId === 'stf_rehan' ? 'Rehan Ali' : 'Priya Shah');
    }
    if (path === '/member/pt/bookings') return input.mine ?? { items: [], credits: { usable: 3, byTrainer: [{ trainerId: null, usable: 3 }] } };
    throw new Error(`unexpected ${path}`);
  });
}

const renderPt = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PtScreen />
    </QueryClientProvider>,
  );

beforeEach(() => {
  useSession.setState({ viewer, status: 'signed-in', branches, activeBranchId: 'br_kor' } as never);
});
afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
  vi.restoreAllMocks();
});

describe('states', () => {
  it('shows a labelled loading state first', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderPt();
    expect(screen.getByRole('status', { name: 'Loading personal training' })).toBeInTheDocument();
  });

  it('shows an error with a retry that asks again', async () => {
    let fail = true;
    serve({ handlers: { 'GET /member/pt/bookings': () => {
      if (fail) throw new ApiError(500, { error: { code: 'INTERNAL', message: 'x', requestId: 'r' } });
      return { items: [], credits: { usable: 0, byTrainer: [] } };
    } } });
    renderPt();
    expect(await screen.findByText('Could not load personal training')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Your sessions')).toBeInTheDocument();
  });

  it('says it is offline when there is no connection', async () => {
    api.mockRejectedValue(new OfflineError());
    renderPt();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    expect(screen.getByText(/Open times and booking need a connection/)).toBeInTheDocument();
  });

  it('shows the not-licensed state when the gym does not hold personal training', async () => {
    api.mockRejectedValue(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed', requestId: 'r', details: { module: 'pt' } } }));
    renderPt();
    expect(await screen.findByRole('link', { name: /home/i })).toBeInTheDocument();
    expect(screen.queryByText('Choose a trainer')).not.toBeInTheDocument();
  });

  it('says when no trainer has open times', async () => {
    serve({ trainers: { branchId: 'br_kor', items: [] } });
    renderPt();
    expect(await screen.findByText('No trainers to book yet')).toBeInTheDocument();
    expect(screen.getByText('No PT sessions booked.')).toBeInTheDocument();
  });

  it('keeps sessions on screen offline and stops booking and cancelling', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    serve({ mine: { items: [booking()], credits: { usable: 2, byTrainer: [{ trainerId: null, usable: 2 }] } } });
    renderPt();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cancel the session/ })).not.toBeInTheDocument();
    const slot = await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' });
    expect(slot).toBeDisabled();
  });
});

describe('credits', () => {
  it('shows usable credits, those for any trainer and those bound to one trainer', async () => {
    serve({ mine: { items: [], credits: { usable: 5, byTrainer: [{ trainerId: null, usable: 2 }, { trainerId: 'stf_rehan', usable: 3 }] } } });
    renderPt();
    expect(await screen.findByText('5 credits to use')).toBeInTheDocument();
    expect(screen.getByText('2 for any trainer')).toBeInTheDocument();
    expect(screen.getByText('3 for Rehan Ali only')).toBeInTheDocument();
  });

  it('with no credit, says a pack is needed and offers no time to book', async () => {
    serve({ mine: { items: [], credits: { usable: 0, byTrainer: [] } } });
    renderPt();
    expect(await screen.findByText('0 credits to use')).toBeInTheDocument();
    expect(screen.getAllByText(/A PT pack is needed before a session can be booked/).length).toBeGreaterThan(0);
    expect(await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' })).toBeDisabled();
  });

  it('credits bound to another trainer do not open this trainer’s times, and do open their own', async () => {
    serve({ mine: { items: [], credits: { usable: 3, byTrainer: [{ trainerId: 'stf_rehan', usable: 3 }] } } });
    renderPt();
    expect(await screen.findByText(/Your PT credits are for another trainer, not Priya Shah/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Rehan Ali' }));
    expect(await screen.findByRole('button', { name: 'Book 07:00 with Rehan Ali' })).toBeEnabled();
    expect(screen.queryByText(/Your PT credits are for another trainer/)).not.toBeInTheDocument();
  });
});

describe('booking', () => {
  it('shows open times in the branch’s clock, by day, with 44 px targets', async () => {
    serve();
    renderPt();
    const group = await screen.findByRole('group', { name: 'Open times with Priya Shah' });
    // 01:30 UTC is 07:00 in India: the branch's time, not the device's.
    const slots = within(group).getAllByRole('button');
    expect(slots.map((slot) => slot.textContent)).toEqual(['07:00', '08:00']);
    for (const slot of slots) expect(slot.className).toContain('min-h-11');
    expect(screen.getByText('Times are branch time (Asia/Kolkata).')).toBeInTheDocument();
    const days = screen.getByRole('group', { name: 'Choose a day' });
    expect(within(days).getByRole('button', { name: /^Monday, 16 Dec, 2 open times$/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(days).getByRole('button', { name: /^Wednesday, 18 Dec, no open times$/ }));
    expect(await screen.findByText('No open times with Priya Shah on this day. Try another day.')).toBeInTheDocument();
    fireEvent.click(within(days).getByRole('button', { name: /^Tuesday, 17 Dec, 1 open time$/ }));
    expect(within(screen.getByRole('group', { name: 'Open times with Priya Shah' })).getByRole('button').textContent).toBe('06:00');
  });

  it('books after a confirmation, with one request key per confirmation and the note', async () => {
    const posts: Array<{ body: unknown; idempotencyKey?: string }> = [];
    serve({
      handlers: {
        'POST /member/pt/bookings': (options) => {
          posts.push({ body: options?.body, idempotencyKey: options?.idempotencyKey });
          return { booking: booking({ startsAt: '2030-12-16T01:30:00.000Z' }), replayed: false };
        },
      },
    });
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' }));
    const sheet = await screen.findByRole('dialog', { name: 'Book a PT session' });
    expect(sheet).toHaveTextContent('Monday, 16 Dec at 07:00 with Priya Shah.');
    expect(sheet).toHaveTextContent('One PT credit is held for it now.');
    fireEvent.change(within(sheet).getByLabelText('Note for your trainer (optional)'), { target: { value: 'SAMPLE knee' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Book session' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Booked: Mon, 16 Dec at 07:00 with Priya Shah.');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ trainerId: 'stf_priya', branchId: 'br_kor', startsAt: '2030-12-16T01:30:00.000Z', note: 'SAMPLE knee' });
    expect(posts[0]!.idempotencyKey).toMatch(/^pt:stf_priya:/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['PT_SLOT_UNAVAILABLE', 409, 'That time is no longer open', 'That slot is not open any more. Choose another time.'],
    ['PT_TRAINER_DOUBLE_BOOKED', 409, 'That time is no longer open', 'Priya Shah was booked for that time a moment ago.'],
    ['PT_NO_CREDIT', 402, 'No PT credit to use', 'There are no personal training credits to book with.'],
    ['PT_CREDIT_EXPIRES_BEFORE_SESSION', 402, 'Your credits expire before this session', 'The PT credits that could pay for this session expire before it.'],
    ['PT_CREDIT_BOUND_TO_OTHER_TRAINER', 402, 'Your credits are for another trainer', 'The PT credits held are for another trainer.'],
    ['PT_MEMBER_DOUBLE_BOOKED', 409, 'You already have a session then', 'This member already has a PT session at that time.'],
  ])('names the refusal %s and keeps the server’s sentence', async (code, status, title, message) => {
    serve({
      handlers: {
        'POST /member/pt/bookings': () => {
          throw new ApiError(status, { error: { code: status === 402 ? 'ENTITLEMENT_MISSING' : 'CONFLICT', message, requestId: 'r', details: { code } } });
        },
      },
    });
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Book session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent(message);
    // The open times are asked for again, so a taken time drops off.
    await waitFor(() => expect(api.mock.calls.filter(([path]) => String(path).startsWith('/member/pt/availability')).length).toBeGreaterThan(1));
  });

  it('says nothing was booked when the connection drops mid-booking', async () => {
    serve({ handlers: { 'POST /member/pt/bookings': () => { throw new OfflineError(); } } });
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: 'Book 08:00 with Priya Shah' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Book session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are offline. Nothing was booked.');
  });

  it('"Not now" books nothing', async () => {
    serve();
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: 'Book 07:00 with Priya Shah' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.mock.calls.some(([, options]) => (options as { method?: string } | undefined)?.method === 'POST')).toBe(false);
  });
});

describe('my sessions', () => {
  it('lists an upcoming session in branch time and cancels it with the credit back', async () => {
    const cancels: unknown[] = [];
    serve({
      mine: { items: [booking(), booking({ id: 'apt_old', startsAt: '2020-01-01T03:30:00.000Z', endsAt: '2020-01-01T04:30:00.000Z', state: 'attended', creditState: 'spent', notes: 'SAMPLE good squat depth' })], credits: { usable: 1, byTrainer: [{ trainerId: null, usable: 1 }] } },
      handlers: {
        'POST /member/pt/bookings/apt_1/cancel': (options) => {
          cancels.push(options?.body);
          return { booking: booking({ state: 'cancelled', creditState: 'refunded' }) };
        },
      },
    });
    renderPt();
    // 12:30 UTC is 18:00 in India.
    const cancel = await screen.findByRole('button', { name: 'Cancel the session on Fri, 20 Dec at 18:00' });
    expect(screen.getByText('Fri, 20 Dec · 18:00')).toBeInTheDocument();
    expect(screen.getByText('Session log: SAMPLE good squat depth')).toBeInTheDocument();
    fireEvent.click(cancel);
    const sheet = await screen.findByRole('dialog', { name: 'Cancel a PT session' });
    fireEvent.change(within(sheet).getByLabelText('Reason (optional)'), { target: { value: 'SAMPLE travel' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cancelled. The credit is back.');
    expect(cancels).toEqual([{ reason: 'SAMPLE travel' }]);
  });

  it('says when a late cancellation keeps the credit', async () => {
    serve({
      mine: { items: [booking()], credits: { usable: 0, byTrainer: [] } },
      handlers: { 'POST /member/pt/bookings/apt_1/cancel': () => ({ booking: booking({ state: 'late_cancelled', creditState: 'forfeited' }) }) },
    });
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel the session on/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel session' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cancelled inside the late-cancellation window, so the credit is used.');
  });

  it('a refused cancellation says so and keeps the server’s reason', async () => {
    serve({
      mine: { items: [booking()], credits: { usable: 0, byTrainer: [] } },
      handlers: {
        'POST /member/pt/bookings/apt_1/cancel': () => {
          throw new ApiError(409, { error: { code: 'CONFLICT', message: 'Only a booked session that has not happened can be cancelled.', requestId: 'r', details: { code: 'PT_NOT_CANCELLABLE' } } });
        },
      },
    });
    renderPt();
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel the session on/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The session was not cancelled.');
    expect(alert).toHaveTextContent('Only a booked session that has not happened can be cancelled.');
  });
});

describe('Hindi (draft)', () => {
  it('shows the screen in Hindi when the member reads Hindi', async () => {
    await act(() => useLocale.getState().setLocale('hi'));
    serve();
    renderPt();
    expect(await screen.findByText('पर्सनल ट्रेनिंग')).toBeInTheDocument();
    expect(screen.getByText('आपके सेशन')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Priya Shah के साथ 07:00 बुक करें' })).toBeInTheDocument();
  });
});
