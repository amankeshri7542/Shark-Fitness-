import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeaderboardView, PrBoardView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink }));

import { useLocale } from '../../lib/i18n';
import LeaderboardsScreen from '../Leaderboards';
import { forbidden, notLicensed, renderScreen, serverError, signIn } from './communityHarness';

/* S08: opt-in leaderboards and the PR board. */

const board = (over: Partial<LeaderboardView> = {}): LeaderboardView => ({
  metric: 'visits',
  scope: 'branch',
  month: '2026-12',
  entries: [
    { rank: 1, name: 'Asha K', initials: 'AK', score: 12, me: false },
    { rank: 2, name: 'Sample Member', initials: 'SM', score: 9, me: true },
  ],
  me: { optedIn: true, minor: false, score: 9, rank: 2 },
  fairnessNote: 'server text',
  ...over,
});

const prs = (over: Partial<PrBoardView> = {}): PrBoardView => ({
  exercises: [{ id: 'ex_squat', name: 'Back squat' }],
  exerciseId: null,
  entries: [
    {
      recordId: 'pr_1', name: 'Asha K', initials: 'AK', exerciseId: 'ex_squat', exerciseName: 'Back squat', display: '100 kg × 5',
      previousDisplay: '95 kg × 5', achievedAt: '2026-12-09T12:00:00.000Z', highFives: 2, highFivedByMe: false, me: false,
    },
    {
      recordId: 'pr_2', name: 'Sample Member', initials: 'SM', exerciseId: 'ex_squat', exerciseName: 'Back squat', display: '80 kg × 5',
      previousDisplay: null, achievedAt: '2026-12-08T12:00:00.000Z', highFives: 0, highFivedByMe: false, me: true,
    },
  ],
  me: { optedIn: true, minor: false },
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function serve(input: { board?: (path: string) => unknown; prs?: (path: string) => unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const bare = path.split('?')[0];
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${bare}`];
    if (handler) return handler(options);
    if (bare === '/member/engagement/leaderboards') return input.board ? input.board(path) : board();
    if (bare === '/member/engagement/pr-board') return input.prs ? input.prs(path) : prs();
    throw new Error(`unexpected ${path}`);
  });
}

beforeEach(() => signIn());
afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('states', () => {
  it('shows a labelled loading state first', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderScreen(<LeaderboardsScreen />);
    expect(screen.getByRole('status', { name: 'Loading the leaderboards' })).toBeInTheDocument();
  });

  it('an empty board and an empty PR board say so', async () => {
    serve({ board: () => board({ entries: [], me: { optedIn: false, minor: false, score: 3, rank: null } }), prs: () => prs({ entries: [], exercises: [] }) });
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: 'Nobody is on this board yet' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No records shared yet' })).toBeInTheDocument();
    expect(screen.getByText('You are not ranked yet. This month so far: 3 visits.')).toBeInTheDocument();
  });

  it('a failed load retries', async () => {
    api.mockRejectedValue(serverError());
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load the leaderboards' })).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Asha K', { selector: '.break-words.text-\\[14px\\]' })).toBeInTheDocument();
  });

  it('no permission and no licence are told apart', async () => {
    api.mockRejectedValue(forbidden());
    const first = renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByText('Not available to you')).toBeInTheDocument();
    first.unmount();
    api.mockRejectedValue(notLicensed('engagement'));
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
  });
});

describe('privacy first', () => {
  it('a member who has not opted in is asked, and opting in records the consent', async () => {
    const consent = vi.fn(() => ({ ok: true }));
    serve({
      board: () => board({ entries: [], me: { optedIn: false, minor: false, score: 4, rank: null } }),
      handlers: { 'PUT /me/consents': consent },
    });
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: 'Your name is hidden' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show my name' }));
    await waitFor(() => expect(consent).toHaveBeenCalledWith({ method: 'PUT', body: { purpose: 'community_visibility', granted: true } }));
  });

  it('an opted-in member can hide their name again', async () => {
    const consent = vi.fn(() => ({ ok: true }));
    serve({ handlers: { 'PUT /me/consents': consent } });
    renderScreen(<LeaderboardsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide my name' }));
    await waitFor(() => expect(consent).toHaveBeenCalledWith({ method: 'PUT', body: { purpose: 'community_visibility', granted: false } }));
  });

  it('a minor is told they are never shown, and is offered no opt-in', async () => {
    serve({ board: () => board({ entries: [], me: { optedIn: false, minor: true, score: 2, rank: null } }) });
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByText('Members under 18 are never shown on leaderboards or the PR board.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show my name' })).not.toBeInTheDocument();
  });
});

describe('boards', () => {
  it('ranks by visits, marks me, and switches metric and scope through the query', async () => {
    serve({ board: (path) => (path.includes('metric=workouts') ? board({ metric: 'workouts', entries: [{ rank: 1, name: 'Ravi P', initials: 'RP', score: 7, me: false }] }) : board()) });
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByText('Your place, seen only by you: rank 2, 9 visits.')).toBeInTheDocument();
    expect(screen.getByText('12 visits')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Workouts' }));
    expect(await screen.findByText('7 workouts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Whole gym' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/member/engagement/leaderboards?metric=workouts&scope=gym'));
    expect(api).toHaveBeenCalledWith('/member/engagement/pr-board?scope=gym');
  });

  it('high-fives someone else’s record, never my own, and can take it back', async () => {
    const on = vi.fn(() => ({ highFives: 3, highFivedByMe: true }));
    const off = vi.fn(() => ({ highFives: 2, highFivedByMe: false }));
    serve({ handlers: { 'POST /member/engagement/pr-board/pr_1/high-five': on, 'DELETE /member/engagement/pr-board/pr_1/high-five': off } });
    renderScreen(<LeaderboardsScreen />);
    const button = await screen.findByRole('button', { name: 'High five Asha K for Back squat' });
    expect(screen.getAllByRole('button', { name: /^High five/ })).toHaveLength(1);
    expect(screen.getByText('Was 95 kg × 5')).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(on).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('3 high fives')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take back your high five for Asha K' }));
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  });

  it('filters the PR board by exercise', async () => {
    serve();
    renderScreen(<LeaderboardsScreen />);
    const select = await screen.findByRole('combobox', { name: 'Exercise' });
    fireEvent.change(select, { target: { value: 'ex_squat' } });
    await waitFor(() => expect(api).toHaveBeenCalledWith('/member/engagement/pr-board?scope=branch&exerciseId=ex_squat'));
  });

  it('a PR board that fails to load fails on its own, under a working leaderboard', async () => {
    serve({ prs: () => Promise.reject(serverError()) });
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load the PR board.' })).toBeInTheDocument();
    expect(screen.getByText('12 visits')).toBeInTheDocument();
  });

  it('reads in Hindi', async () => {
    serve();
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<LeaderboardsScreen />);
    expect(await screen.findByRole('heading', { name: 'लीडरबोर्ड' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'वर्कआउट' })).toBeInTheDocument();
    expect(screen.getByText(/^इस महीने: /)).toBeInTheDocument();
  });
});
