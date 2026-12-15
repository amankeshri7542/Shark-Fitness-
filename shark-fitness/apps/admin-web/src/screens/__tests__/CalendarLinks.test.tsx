import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ScheduleFeedsView } from '@shark/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../lib/api';
import { CalendarLinks, feedAddress } from '../exchange/CalendarLinks';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* Calendar links on Your account (S09): a staff member's own schedule and,
   for schedule managers, each branch's class timetable. The address is shown
   once, when it is made; a new link or Turn off stops the old one. */

const screens = [{ path: '/account', component: CalendarLinks }];
type Options = { method?: string; body?: unknown };

const off = { active: false, createdAt: null, lastUsedAt: null };
const feeds = (over: Partial<ScheduleFeedsView> = {}): ScheduleFeedsView => ({
  mine: off,
  branches: [{ branchId: 'br_kor', name: 'Koramangala', ...off }],
  ...over,
});

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, o]) => p === path && ((o as Options | undefined)?.method ?? 'GET') === method) as Array<[string, Options]>;

beforeEach(() => {
  apiMock.mockReset();
  setOnline(true);
  signInAs('owner');
});

describe('Calendar links', () => {
  it('is not offered to a role that cannot see the schedule', async () => {
    signInAs('accountant');
    renderScreen('/account', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('loads, then offers a link for my schedule and each branch timetable', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderScreen('/account', screens);
    expect(await screen.findByLabelText('Loading calendar links…')).toBeInTheDocument();
    resolve(feeds());
    expect(await screen.findByText('My schedule')).toBeInTheDocument();
    expect(screen.getByText('Class timetable for Koramangala')).toBeInTheDocument();
    expect(screen.getAllByText('Off.')).toHaveLength(2);
    expect(screen.getByText(/Links show no member names/)).toBeInTheDocument();
  });

  it('says when no link is open to the person', async () => {
    apiMock.mockResolvedValue(feeds({ mine: null, branches: [] }));
    renderScreen('/account', screens);
    expect(await screen.findByText('No calendar links are available to your role.')).toBeInTheDocument();
  });

  it('shows an error with retry, and the plan state when not licensed', async () => {
    apiMock.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'SAMPLE down', requestId: 'r' } } as never)));
    const first = renderScreen('/account', screens);
    expect(await screen.findByText('Could not load the calendar links')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'x', requestId: 'r', details: { module: 'classes' } } } as never)));
    renderScreen('/account', screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('shows the new address once, and turns a link off', async () => {
    const user = userEvent.setup();
    let state = feeds();
    apiMock.mockImplementation((path: string, options?: Options) => {
      if (path === '/admin/schedule/feeds/mine/reset') {
        state = feeds({ mine: { active: true, createdAt: '2030-12-15T04:30:00.000Z', lastUsedAt: null } });
        return Promise.resolve({ active: true, createdAt: '2030-12-15T04:30:00.000Z', lastUsedAt: null, path: '/v1/calendar/scf_SAMPLEtoken.ics' });
      }
      if (path === '/admin/schedule/feeds/mine' && options?.method === 'DELETE') {
        state = feeds();
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve(state);
    });
    renderScreen('/account', screens);
    const buttons = await screen.findAllByRole('button', { name: 'Make a link' });
    await user.click(buttons[0]!);
    const address = await screen.findByLabelText('Calendar address');
    expect(address).toHaveValue(feedAddress('/v1/calendar/scf_SAMPLEtoken.ics'));
    expect((address as HTMLInputElement).value).toMatch(/^https?:\/\/.+\/v1\/calendar\/scf_SAMPLEtoken\.ics$/);
    expect(screen.getByText(/shown once/)).toBeInTheDocument();
    expect(await screen.findByText(/^On since /)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New link' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls('DELETE', '/admin/schedule/feeds/mine')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByLabelText('Calendar address')).not.toBeInTheDocument());
    expect(calls('POST', '/admin/schedule/feeds/mine/reset')[0]![1]).toEqual({ method: 'POST', body: {} });
  });

  it('makes nothing while offline', async () => {
    setOnline(false);
    apiMock.mockResolvedValue(feeds());
    renderScreen('/account', screens);
    for (const button of await screen.findAllByRole('button', { name: 'Make a link' })) expect(button).toBeDisabled();
  });
});
