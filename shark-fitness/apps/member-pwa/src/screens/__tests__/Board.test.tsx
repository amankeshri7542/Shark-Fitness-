import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberAnnouncementList, PollView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink }));

import { OfflineError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import BoardScreen from '../Board';
import { forbidden, notLicensed, refusal, renderScreen, serverError, signIn } from './communityHarness';

/* S08: the gym board — announcements with read tracking, polls. */

const announcements = (over: Partial<MemberAnnouncementList> = {}): MemberAnnouncementList => ({
  unread: 1,
  items: [
    { id: 'pst_1', body: 'Pool closed on Sunday for cleaning.', branchId: 'br_kor', createdAt: '2026-12-10T04:30:00.000Z', read: false },
    { id: 'pst_2', body: 'New squat racks are in.', branchId: null, createdAt: '2026-12-01T04:30:00.000Z', read: true },
  ],
  ...over,
});

const poll = (over: Partial<PollView> = {}): PollView => ({
  id: 'pol_1',
  question: 'Which extra class time?',
  branchId: 'br_kor',
  closesAt: '2030-12-20T12:00:00.000Z',
  state: 'open',
  withdrawn: false,
  options: [
    { id: 'pop_a', label: '6:00 am weekdays', votes: null, percent: null },
    { id: 'pop_b', label: '9:00 pm weekdays', votes: null, percent: null },
  ],
  myOptionId: null,
  resultsVisible: false,
  totalVotes: null,
  ...over,
});

const voted = poll({
  myOptionId: 'pop_b',
  resultsVisible: true,
  totalVotes: 4,
  options: [
    { id: 'pop_a', label: '6:00 am weekdays', votes: 1, percent: 25 },
    { id: 'pop_b', label: '9:00 pm weekdays', votes: 3, percent: 75 },
  ],
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function serve(input: { announcements?: unknown; polls?: unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/member/engagement/announcements') return input.announcements ?? announcements();
    if (path === '/member/engagement/polls') return input.polls ?? { items: [poll()] };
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
    renderScreen(<BoardScreen />);
    expect(screen.getByRole('status', { name: 'Loading the gym board' })).toBeInTheDocument();
  });

  it('says plainly when there is nothing on the board yet', async () => {
    serve({ announcements: { items: [], unread: 0 }, polls: { items: [] } });
    renderScreen(<BoardScreen />);
    expect(await screen.findByRole('heading', { name: 'No announcements yet' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'No polls right now' })).toBeInTheDocument();
  });

  it('a failed load explains itself and retries', async () => {
    api.mockRejectedValueOnce(serverError()).mockRejectedValueOnce(serverError());
    renderScreen(<BoardScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load the gym board' })).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Pool closed on Sunday for cleaning.')).toBeInTheDocument();
  });

  it('offline says so rather than calling it an error', async () => {
    api.mockRejectedValue(new OfflineError());
    renderScreen(<BoardScreen />);
    expect(await screen.findByRole('heading', { name: 'You are offline' })).toBeInTheDocument();
  });

  it('a refused account is told it is not available, not that the board is empty', async () => {
    api.mockRejectedValue(forbidden());
    renderScreen(<BoardScreen />);
    expect(await screen.findByText('Not available to you')).toBeInTheDocument();
    expect(screen.queryByText('No announcements yet')).not.toBeInTheDocument();
  });

  it('a gym without the engagement licence sees the not-included state', async () => {
    api.mockRejectedValue(notLicensed('engagement'));
    renderScreen(<BoardScreen />);
    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
  });
});

describe('announcements', () => {
  it('marks an unread announcement as read and drops the unread count', async () => {
    const markRead = vi.fn(() => ({ read: true, unread: 0 }));
    serve({ handlers: { 'POST /member/engagement/announcements/pst_1/read': markRead } });
    renderScreen(<BoardScreen />);
    expect(await screen.findByText('1 unread')).toBeInTheDocument();
    expect(screen.getByText('Your branch')).toBeInTheDocument();
    expect(screen.getByText('Whole gym')).toBeInTheDocument();
    // Only the unread one offers the button.
    expect(screen.getAllByRole('button', { name: 'Mark as read' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument());
    expect(screen.queryByText('1 unread')).not.toBeInTheDocument();
  });

  it('a failed mark says so and keeps the announcement unread', async () => {
    serve({ handlers: { 'POST /member/engagement/announcements/pst_1/read': () => Promise.reject(serverError()) } });
    renderScreen(<BoardScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as read' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not mark it as read');
    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeInTheDocument();
  });
});

describe('polls', () => {
  it('hides results before voting, then votes once and shows them', async () => {
    const vote = vi.fn(() => voted);
    serve({ handlers: { 'POST /member/engagement/polls/pol_1/vote': vote } });
    renderScreen(<BoardScreen />);
    expect(await screen.findByText('Results show after you vote or when the poll closes.')).toBeInTheDocument();
    const voteButton = screen.getByRole('button', { name: 'Vote' });
    expect(voteButton).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: '9:00 pm weekdays' }));
    fireEvent.click(voteButton);
    await waitFor(() => expect(vote).toHaveBeenCalledWith({ method: 'POST', body: { optionId: 'pop_b' } }));
    expect(await screen.findByText('Your vote is in.')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('4 votes')).toBeInTheDocument();
    expect(screen.getByText('Your vote')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('a vote can be changed until the poll closes', async () => {
    const vote = vi.fn(() => ({ ...voted, myOptionId: 'pop_a' }));
    serve({ polls: { items: [voted] }, handlers: { 'POST /member/engagement/polls/pol_1/vote': vote } });
    renderScreen(<BoardScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change my vote' }));
    expect(screen.getByRole('radio', { name: '9:00 pm weekdays' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: '6:00 am weekdays' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    await waitFor(() => expect(vote).toHaveBeenCalledWith({ method: 'POST', body: { optionId: 'pop_a' } }));
  });

  it('a closed poll shows its results and offers no vote', async () => {
    serve({ polls: { items: [{ ...voted, state: 'closed', myOptionId: null }] } });
    renderScreen(<BoardScreen />);
    expect(await screen.findByText(/^Closed /)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Vote' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change my vote' })).not.toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();
  });

  it('a refused vote names the refusal with the server sentence', async () => {
    serve({
      handlers: {
        'POST /member/engagement/polls/pol_1/vote': () =>
          Promise.reject(refusal(409, 'CONFLICT', 'This poll has closed. Your answer was not recorded.', { code: 'POLL_CLOSED' })),
      },
    });
    renderScreen(<BoardScreen />);
    fireEvent.click(await screen.findByRole('radio', { name: '6:00 am weekdays' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Your vote was not counted.')).toBeInTheDocument();
    expect(within(alert).getByText('This poll has closed. Your answer was not recorded.')).toBeInTheDocument();
  });

  it('reads in Hindi when the member chooses Hindi', async () => {
    serve();
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<BoardScreen />);
    expect(await screen.findByRole('heading', { name: 'जिम बोर्ड' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'वोट दें' })).toBeInTheDocument();
  });
});
