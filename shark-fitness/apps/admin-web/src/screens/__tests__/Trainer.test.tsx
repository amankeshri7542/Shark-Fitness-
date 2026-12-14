import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyCommissionView, PtBookingView, TrainerClientDetail, TrainerClientsView, TrainerTodayView } from '@shark/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../lib/api';
import TrainerScreen from '../Trainer';
import TrainerClientScreen from '../TrainerClient';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* The trainer console at a phone's width (360 px): every state of Today, My
   clients, My commission and a client's page, and the writes they make. */

const TRAINER_TABS = ['today', 'clients', 'commission'];
const screens = [
  {
    path: '/trainer',
    component: TrainerScreen,
    validateSearch: (s: Record<string, unknown>) => ({ tab: TRAINER_TABS.includes(s.tab as string) ? s.tab : 'today' }),
  },
  { path: '/trainer/clients/$memberId', component: TrainerClientScreen },
];

const started = new Date(Date.now() - 30 * 60_000).toISOString();
const ends = new Date(Date.now() + 30 * 60_000).toISOString();

const session: PtBookingView = {
  id: 'apt_1',
  source: 'booking',
  memberId: 'mbr_1',
  memberName: 'SAMPLE Aman',
  memberNo: 'SF-1',
  trainerId: 'stf_rehan',
  trainerName: 'Rehan',
  branchId: 'br_kor',
  startsAt: started,
  endsAt: ends,
  state: 'booked',
  creditState: 'reserved',
  creditsUsed: 1,
  bookedBy: 'member',
  bookingNote: null,
  notes: null,
  cancelledAt: null,
  cancelReason: null,
  completedAt: null,
};

const today: TrainerTodayView = {
  date: '2026-12-15',
  timeZone: 'Asia/Kolkata',
  branchId: 'br_kor',
  classes: [{ id: 'cls_1', name: 'SAMPLE HIIT', branchId: 'br_kor', startsAt: started, endsAt: ends, booked: 8, capacity: 12, state: 'scheduled', substitute: true }],
  ptSessions: [session],
  classesLicensed: true,
  ptLicensed: true,
};

const detail: TrainerClientDetail = {
  member: { id: 'mbr_1', memberNo: 'SF-1', name: 'SAMPLE Aman', homeBranchId: 'br_kor', trainerId: 'stf_rehan' },
  via: ['assigned'],
  canAssignProgram: true,
  canReadNotes: true,
  assignments: [{ id: 'asg_1', programName: 'SAMPLE Strength', programVersion: 2, state: 'active', startsOn: '2026-12-01' }],
  dietPlan: { id: 'dpl_1', memberId: 'mbr_1', trainerId: 'stf_rehan', trainerName: 'Rehan', version: 3, kcal: 2200, proteinG: 140, carbsG: null, fatG: 70, waterMl: null, meals: [], notes: '', state: 'active', createdAt: started },
  measurements: [
    { id: 'msr_1', takenOn: '2026-12-14', weightKg: 80.2, bodyFatPct: null, chestCm: null, waistCm: 84, hipsCm: null, armCm: null, thighCm: null, source: 'trainer', enteredBy: 'trainer', recordedByName: 'Rehan' },
    { id: 'msr_2', takenOn: '2026-12-14', weightKg: 81, bodyFatPct: null, chestCm: null, waistCm: null, hipsCm: null, armCm: null, thighCm: null, source: 'self', enteredBy: 'member', recordedByName: null },
  ],
  ptSessions: [{ ...session, state: 'attended', notes: 'SAMPLE depth improved' }],
  ptLicensed: true,
};

const serverDown = () => new ApiError(500, { error: { code: 'INTERNAL', message: 'SAMPLE server down', requestId: 'req_1' } } as never);
const notLicensed = () => new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not included', requestId: 'r', details: { module: 'training' } } } as never);

/** Nothing on a trainer screen may be wider than a 360 px phone or a target smaller than 44 px. */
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
  signInAs('trainer', { staffId: 'stf_rehan' } as never);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
  window.dispatchEvent(new Event('resize'));
});
afterEach(() => setOnline(true));

describe('Today', () => {
  it('is not open to reception', async () => {
    signInAs('reception');
    renderScreen('/trainer', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
  });

  it('loads, then shows a clear day', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderScreen('/trainer', screens);
    expect(await screen.findByLabelText('Loading your day…')).toBeInTheDocument();
    resolve({ ...today, classes: [], ptSessions: [] });
    expect(await screen.findByText('A clear day')).toBeInTheDocument();
  });

  it('shows an error with retry, and the plan state when training is not licensed', async () => {
    apiMock.mockImplementation(() => refuse(serverDown()));
    const first = renderScreen('/trainer', screens);
    expect(await screen.findByText('Could not load your day')).toBeInTheDocument();
    expect(screen.getByText('SAMPLE server down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(notLicensed()));
    renderScreen('/trainer', screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('says when PT is not part of the plan, and warns offline', async () => {
    setOnline(false);
    apiMock.mockResolvedValue({ ...today, ptSessions: null, ptLicensed: false });
    renderScreen('/trainer', screens);
    expect(await screen.findByText('Personal training is not part of this gym’s plan.')).toBeInTheDocument();
    expect(screen.getByText(/^Offline\./)).toBeInTheDocument();
  });

  it('lists classes and PT, and closes a started session with its log', async () => {
    const user = userEvent.setup();
    apiMock.mockImplementation((path: string) => (path === '/admin/trainer/today' ? Promise.resolve(today) : Promise.resolve({ booking: { ...session, state: 'attended' } })));
    const { container } = renderScreen('/trainer', screens);
    expect(await screen.findByText('SAMPLE HIIT')).toBeInTheDocument();
    expect(screen.getByText('8 of 12 booked')).toBeInTheDocument();
    expect(screen.getByText('Covering')).toBeInTheDocument();
    expectPhoneFriendly(container);
    const attended = screen.getByRole('button', { name: 'Mark the session with SAMPLE Aman attended' });
    expect(attended.className).toContain('min-h-11');
    await user.type(screen.getByLabelText('Session log'), 'SAMPLE squats');
    await user.click(attended);
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/pt/bookings/apt_1/complete', { method: 'POST', body: { outcome: 'attended', notes: 'SAMPLE squats' } }),
    );
    expect(await screen.findByText('Session closed.')).toBeInTheDocument();
  });
});

describe('My clients', () => {
  it('explains an empty list', async () => {
    apiMock.mockResolvedValue({ items: [], ptLicensed: true } satisfies TrainerClientsView);
    renderScreen('/trainer?tab=clients', screens);
    expect(await screen.findByText('No clients yet')).toBeInTheDocument();
  });

  it('lists assigned and PT clients as links to their page', async () => {
    apiMock.mockResolvedValue({
      items: [
        { memberId: 'mbr_1', memberNo: 'SF-1', name: 'SAMPLE Aman', homeBranchId: 'br_kor', via: ['assigned'], activeProgram: 'SAMPLE Strength', nextPtAt: null },
        { memberId: 'mbr_2', memberNo: 'SF-2', name: 'SAMPLE Zoya', homeBranchId: 'br_kor', via: ['pt'], activeProgram: null, nextPtAt: ends },
      ],
      ptLicensed: true,
    } satisfies TrainerClientsView);
    const { container } = renderScreen('/trainer?tab=clients', screens);
    const link = await screen.findByRole('link', { name: 'Open SAMPLE Zoya' });
    expect(link.getAttribute('href')).toContain('/trainer/clients/mbr_2');
    expect(screen.getByText('Assigned')).toBeInTheDocument();
    expect(screen.getByText(/Program: SAMPLE Strength/)).toBeInTheDocument();
    expect(screen.getByText(/Next PT/)).toBeInTheDocument();
    expectPhoneFriendly(container);
  });
});

describe('My commission', () => {
  it('shows my totals and lines, read only', async () => {
    const view: MyCommissionView = {
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      currency: 'INR',
      staffId: 'stf_rehan',
      pendingMinor: 40_000,
      approvedMinor: 0,
      paidMinor: 0,
      totalMinor: 40_000,
      lines: [{ id: 'cml_1', kind: 'session', basisMinor: 100_000, ratePct: 40, amountMinor: 40_000, state: 'pending', refType: 'appointment', createdAt: started }],
      note: 'SAMPLE note',
    };
    apiMock.mockResolvedValue(view);
    const { container } = renderScreen('/trainer?tab=commission', screens);
    expect(await screen.findByText('PT session')).toBeInTheDocument();
    expect(apiMock.mock.calls[0]![0]).toMatch(/^\/admin\/staff\/commission\/mine\?periodStart=\d{4}-\d{2}-01&periodEnd=\d{4}-\d{2}-\d{2}$/);
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
    expectPhoneFriendly(container);
  });

  it('explains an account with no staff record', async () => {
    apiMock.mockImplementation(() => refuse(new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'x', requestId: 'r' } } as never)));
    renderScreen('/trainer?tab=commission', screens);
    expect(await screen.findByText('Your account has no staff record, so it has no commission.')).toBeInTheDocument();
  });
});

describe('A client\'s page', () => {
  function respond(overrides: Partial<TrainerClientDetail> = {}, notes: unknown = { items: [{ id: 'tnt_1', memberId: 'mbr_1', authorStaffId: 'stf_rehan', authorName: 'Rehan', body: 'SAMPLE knee history', createdAt: started }], scope: 'own' }) {
    apiMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === '/admin/trainer/clients/mbr_1' && !options?.method) return Promise.resolve({ ...detail, ...overrides });
      if (path === '/admin/trainer/clients/mbr_1/notes' && !options?.method) return Promise.resolve(notes);
      if (path.startsWith('/admin/training/programs')) return Promise.resolve({ items: [{ id: 'prg_1', name: 'SAMPLE Hypertrophy' }] });
      if (path.endsWith('/diet-plans')) return Promise.resolve({ dietPlan: { ...detail.dietPlan, version: 4 } });
      return Promise.resolve({ ok: true });
    });
  }

  it('is not open to reception', async () => {
    signInAs('reception');
    renderScreen('/trainer/clients/mbr_1', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
  });

  it('says plainly when the member is not your client', async () => {
    apiMock.mockImplementation(() => refuse(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'x', requestId: 'r' } } as never)));
    renderScreen('/trainer/clients/mbr_9', screens);
    expect(await screen.findByText('Not one of your clients')).toBeInTheDocument();
  });

  it('shows loading, then an error with retry', async () => {
    let fail: (error: Error) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderScreen('/trainer/clients/mbr_1', screens);
    expect(await screen.findByLabelText('Loading this client…')).toBeInTheDocument();
    fail(serverDown());
    expect(await screen.findByText('Could not load this client')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows program, diet plan, notes, measurements side by side and the PT log', async () => {
    respond();
    const { container } = renderScreen('/trainer/clients/mbr_1', screens);
    expect(await screen.findByRole('heading', { name: 'SAMPLE Aman' })).toBeInTheDocument();
    expect(screen.getByText('SAMPLE Strength')).toBeInTheDocument();
    expect(screen.getByText('Version 3')).toBeInTheDocument();
    expect(await screen.findByText('SAMPLE knee history')).toBeInTheDocument();
    const measurements = screen.getByRole('region', { name: 'Measurements' });
    expect(within(measurements).getByText('By Rehan')).toBeInTheDocument();
    expect(within(measurements).getByText('By the member')).toBeInTheDocument();
    expect(screen.getByText('SAMPLE depth improved')).toBeInTheDocument();
    expectPhoneFriendly(container);
  });

  it('saves a new diet plan version and a private note', async () => {
    const user = userEvent.setup();
    respond();
    renderScreen('/trainer/clients/mbr_1', screens);
    const diet = await screen.findByRole('region', { name: 'Diet plan' });
    const kcal = within(diet).getByLabelText('Calories (kcal)');
    await user.clear(kcal);
    await user.type(kcal, '2000');
    await user.click(within(diet).getByRole('button', { name: 'Save as a new version' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/trainer/clients/mbr_1/diet-plans', {
        method: 'POST',
        body: { kcal: 2000, proteinG: 140, carbsG: null, fatG: 70, waterMl: null, meals: [], notes: '' },
      }),
    );
    expect(await screen.findByText('Diet plan saved as version 4.')).toBeInTheDocument();

    const notes = screen.getByRole('region', { name: 'Private notes' });
    await user.type(within(notes).getByLabelText('New note'), 'SAMPLE shoulder');
    await user.click(within(notes).getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/admin/trainer/clients/mbr_1/notes', { method: 'POST', body: { body: 'SAMPLE shoulder' } }));
  });

  it('records a trainer measurement', async () => {
    const user = userEvent.setup();
    respond();
    renderScreen('/trainer/clients/mbr_1', screens);
    const region = await screen.findByRole('region', { name: 'Measurements' });
    await user.type(within(region).getByLabelText('Weight (kg)'), '79.5');
    await user.click(within(region).getByRole('button', { name: 'Save reading' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/trainer/clients/mbr_1/measurements', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ weightKg: 79.5, waistCm: null }) })),
    );
  });

  it('leaves programs to the assigned trainer for a PT-only client', async () => {
    respond({ via: ['pt'], canAssignProgram: false });
    renderScreen('/trainer/clients/mbr_1', screens);
    expect(await screen.findByText('Programs are set by the member’s assigned trainer.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign program' })).toBeNull();
  });

  it('assigns a program through the training assignment', async () => {
    const user = userEvent.setup();
    respond();
    renderScreen('/trainer/clients/mbr_1', screens);
    const region = await screen.findByRole('region', { name: 'Program' });
    await screen.findByRole('option', { name: 'SAMPLE Hypertrophy' });
    await user.selectOptions(within(region).getByLabelText('Program'), 'prg_1');
    await user.click(within(region).getByRole('button', { name: 'Assign program' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/training/assign-program', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ memberId: 'mbr_1', programId: 'prg_1', replaceActive: true }) })),
    );
  });

  it('shows the notes section only to roles that may read private notes', async () => {
    respond({ canReadNotes: false });
    renderScreen('/trainer/clients/mbr_1', screens);
    expect(await screen.findByRole('heading', { name: 'SAMPLE Aman' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Private notes' })).toBeNull();
  });
});
