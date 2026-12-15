import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PollView, StaffAnnouncement } from '@shark/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../lib/api';
import CommunityScreen from '../Community';
import { GymBoard } from '../community/GymBoard';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* S08: announcements and polls from the console (Community → Gym board). */

const announcement: StaffAnnouncement = {
  id: 'pst_1', body: 'Pool closed on Sunday.', branchId: 'br_kor', createdAt: '2026-12-10T04:30:00.000Z', reads: 3, audience: 40,
};
const poll: PollView & { audience: number } = {
  id: 'pol_1', question: 'Which extra class time?', branchId: 'br_kor', closesAt: '2030-12-20T12:00:00.000Z', state: 'open', withdrawn: false,
  options: [
    { id: 'pop_a', label: '6:00 am weekdays', votes: 1, percent: 25 },
    { id: 'pop_b', label: '9:00 pm weekdays', votes: 3, percent: 75 },
  ],
  myOptionId: null, resultsVisible: true, totalVotes: 4, audience: 40,
};

const boardScreens = [{ path: '/board', component: GymBoard }];

function answer(overrides: Record<string, unknown> = {}) {
  return (path: string, options?: { method?: string }) => {
    const key = `${options?.method ?? 'GET'} ${path}`;
    if (key in overrides) {
      const value = overrides[key];
      if (typeof value === 'function') return (value as (o: unknown) => unknown)(options);
      return value instanceof Error ? refuse(value) : Promise.resolve(value);
    }
    if (path === '/admin/community/announcements') return Promise.resolve({ items: [announcement] });
    if (path === '/admin/community/polls') return Promise.resolve({ items: [poll] });
    if (path.startsWith('/admin/community/reports')) return Promise.resolve({ items: [] });
    if (path === '/admin/community/approvals') return Promise.resolve({ approvalMode: false, items: [] });
    return Promise.resolve({ items: [] });
  };
}

beforeEach(() => {
  apiMock.mockReset();
  setOnline(true);
  signInAs('owner');
});
afterEach(() => setOnline(true));

describe('Gym board tab', () => {
  it('appears on Community for someone who may announce', async () => {
    apiMock.mockImplementation(answer());
    renderScreen('/community', [{ path: '/community', component: CommunityScreen }]);
    await userEvent.click(await screen.findByRole('tab', { name: /Gym board/ }));
    expect(await screen.findByText('Pool closed on Sunday.')).toBeInTheDocument();
  });

  it('is not offered to a role without the permission', async () => {
    signInAs('reception');
    renderScreen('/community', [{ path: '/community', component: CommunityScreen }]);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Gym board/ })).not.toBeInTheDocument();
  });
});

describe('announcements', () => {
  it('shows loading, then read counts against the audience', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockImplementation((path: string, options?: { method?: string }) =>
      path === '/admin/community/announcements' ? new Promise((r) => (resolve = r)) : answer()(path, options),
    );
    renderScreen('/board', boardScreens);
    expect(await screen.findByRole('status', { name: 'Loading announcements…' })).toBeInTheDocument();
    resolve({ items: [announcement] });
    expect(await screen.findByText('3 of 40 read')).toBeInTheDocument();
  });

  it('empty and failed boards are told apart', async () => {
    apiMock.mockImplementation(answer({ 'GET /admin/community/announcements': { items: [] }, 'GET /admin/community/polls': new Error('down') }));
    renderScreen('/board', boardScreens);
    expect(await screen.findByText('No announcements yet')).toBeInTheDocument();
    expect(await screen.findByText('Could not load the polls')).toBeInTheDocument();
  });

  it('posts to the active branch, or the whole gym', async () => {
    const post = vi.fn((_options: unknown) => Promise.resolve(announcement));
    apiMock.mockImplementation(answer({ 'POST /admin/community/announcements': post }));
    renderScreen('/board', boardScreens);
    const button = await screen.findByRole('button', { name: 'Post announcement' });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Announcement'), 'New racks are in.');
    await userEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]![0]).toMatchObject({ body: { body: 'New racks are in.', branchId: 'br_kor' } });
    expect(await screen.findByText('Announcement posted.')).toBeInTheDocument();
    const panel = screen.getByText('Announcements').closest('section') ?? document.body;
    await userEvent.selectOptions(within(panel).getAllByRole('combobox')[0]!, 'The whole gym');
    await userEvent.type(screen.getByLabelText('Announcement'), 'Gym-wide news.');
    await userEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]![0]).toMatchObject({ body: { branchId: null } });
  });

  it('a refusal shows the server sentence', async () => {
    const refusal = new ApiError(403, {
      error: { code: 'FORBIDDEN', message: 'Only someone who covers every branch can post to the whole gym. Choose your branch instead.', requestId: 'r' },
    });
    apiMock.mockImplementation(answer({ 'POST /admin/community/announcements': refusal }));
    renderScreen('/board', boardScreens);
    await userEvent.type(await screen.findByLabelText('Announcement'), 'Hello everyone.');
    await userEvent.click(screen.getByRole('button', { name: 'Post announcement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only someone who covers every branch');
  });
});

describe('polls', () => {
  it('starts a poll with two to six answers and a closing time', async () => {
    const create = vi.fn((_options: unknown) => Promise.resolve(poll));
    apiMock.mockImplementation(answer({ 'POST /admin/community/polls': create }));
    renderScreen('/board', boardScreens);
    const start = await screen.findByRole('button', { name: 'Start poll' });
    await userEvent.type(screen.getByLabelText('Question'), 'Best time?');
    await userEvent.type(screen.getByLabelText('Answer 1'), 'Morning');
    await userEvent.type(screen.getByLabelText('Answer 2'), 'Evening');
    await userEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
    await userEvent.type(screen.getByLabelText('Answer 3'), 'Night');
    await userEvent.click(screen.getByRole('button', { name: 'Remove answer 3' }));
    for (let i = 0; i < 4; i += 1) await userEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
    expect(screen.queryByRole('button', { name: 'Add an answer' })).not.toBeInTheDocument();
    for (let n = 6; n >= 3; n -= 1) await userEvent.click(screen.getByRole('button', { name: `Remove answer ${n}` }));
    await userEvent.click(start);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = (create.mock.calls[0]![0] as { body: { options: string[]; closesAt: string; branchId: string | null } }).body;
    expect(body.options).toEqual(['Morning', 'Evening']);
    expect(Date.parse(body.closesAt)).toBeGreaterThan(Date.now());
    expect(body.branchId).toBe('br_kor');
  });

  it('shows results and withdraws an open poll with a reason', async () => {
    const withdraw = vi.fn(() => Promise.resolve({ ...poll, withdrawn: true }));
    apiMock.mockImplementation(answer({ 'POST /admin/community/polls/pol_1/withdraw': withdraw }));
    renderScreen('/board', boardScreens);
    expect(await screen.findByText('9:00 pm weekdays: 75%')).toBeInTheDocument();
    expect(screen.getByText('4 votes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw poll' }));
    const confirm = screen.getByRole('button', { name: 'Withdraw' });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Why it is withdrawn'), 'Asked by mistake');
    await userEvent.click(confirm);
    await waitFor(() => expect(withdraw).toHaveBeenCalledWith(expect.objectContaining({ body: { reason: 'Asked by mistake' } })));
  });

  it('offline disables posting', async () => {
    setOnline(false);
    apiMock.mockImplementation(answer());
    renderScreen('/board', boardScreens);
    expect(await screen.findByText('Offline. Nothing can be posted until the connection is back.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Announcement'), 'Hello everyone.');
    expect(screen.getByRole('button', { name: 'Post announcement' })).toBeDisabled();
  });
});
