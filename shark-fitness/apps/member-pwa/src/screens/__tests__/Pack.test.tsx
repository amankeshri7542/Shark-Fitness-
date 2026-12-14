import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  api: apiMock,
}));

import PackScreen from '../Pack';
import { useLocale } from '../../lib/i18n';

const challenge = (id: string, name: string) => ({
  id,
  name,
  description: `${name} description`,
  metricLabel: 'sessions',
  fairnessNote: 'Scores are checked fairly.',
  daysLeft: 7,
  teamMode: false,
  teamName: null,
  teamTarget: null,
  teamProgress: null,
  teamShort: null,
  teamProgressPct: null,
  participantCount: 2,
  joined: true,
  anonymous: false,
  myScore: 3,
  myRank: 1,
  rewardLabel: null,
  lateJoinNote: null,
  board: [],
});

function renderPack() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><PackScreen /></QueryClientProvider>);
}

describe('Pack challenges', () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      if (path === '/member/engagement') {
        return Promise.resolve({
          level: { level: 1, name: 'Mako', progressPct: 0, xpIntoLevel: 0, xpForNextLevel: 100, nextName: 'Tiger' },
          streak: { current: 0, longest: 0, thisWeek: 0, weeklyTarget: 4, week: [], restNote: '' },
          achievements: [], achievementsEarned: 0, achievementsTotal: 0,
          challenges: [challenge('chl_one', 'First challenge'), challenge('chl_two', 'Second challenge')],
          referral: { code: 'PACK-1', target: null, invited: 0, joined: 0, pendingRewardMinor: 0, earnedRewardMinor: 0, reward: null, gymName: 'Shark Fitness', branchName: 'Koramangala Depot', shareMessage: '', rewardNote: '', invitees: [] },
        });
      }
      if (path === '/member/engagement/invitations') return Promise.resolve({ invitations: [] });
      if (path === '/member/engagement/feed') return Promise.resolve({ items: [] });
      return Promise.resolve({});
    });
  });

  it('renders every visible active challenge rather than only the first response item', async () => {
    renderPack();
    expect(await screen.findByText('First challenge')).toBeInTheDocument();
    expect(screen.getByText('Second challenge')).toBeInTheDocument();
    expect(screen.getByText('2 active')).toBeInTheDocument();
  });
});

/* K-56: the referral card promises only what the gym's own rule gives. */
describe('Pack referral card', () => {
  const base = { level: { level: 1, name: 'Mako', progressPct: 0, xpIntoLevel: 0, xpForNextLevel: 100, nextName: 'Tiger' },
    streak: { current: 0, longest: 0, thisWeek: 0, weeklyTarget: 4, week: [], restNote: '' },
    achievements: [], achievementsEarned: 0, achievementsTotal: 0, challenges: [] };
  const referral = { code: 'AMAN-77', target: null, invited: 2, joined: 2, pendingRewardMinor: 50_000, earnedRewardMinor: 50_000,
    gymName: 'Shark Fitness', branchName: 'Koramangala Depot', reward: null, shareMessage: 'server copy', rewardNote: 'server copy', invitees: [] };

  function serve(overrides: Record<string, unknown>) {
    apiMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      if (path === '/member/engagement') return Promise.resolve({ ...base, referral: { ...referral, ...overrides } });
      if (path === '/member/engagement/feed') return Promise.resolve({ items: [] });
      return Promise.resolve({});
    });
  }

  const writeText = vi.fn(() => Promise.resolve());
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  afterEach(() => act(() => useLocale.setState({ locale: 'en' })));

  async function card() {
    renderPack();
    return within(await screen.findByRole('region', { name: 'Refer a friend' }));
  }

  it('with no reward rule: no target, no progress bar, no money, and no promise in the note or the shared message', async () => {
    serve({});
    const region = await card();
    expect(region.getByText('2 friends joined')).toBeInTheDocument();
    expect(region.queryByRole('progressbar')).toBeNull();
    expect(region.queryByText(/of 3|₹|pending/)).toBeNull();
    expect(region.getByText(/not offering a referral reward right now/)).toBeInTheDocument();
    expect(region.queryByText(/credit/i)).toBeNull();
    expect(region.getByLabelText('Your referral code')).toHaveTextContent('AMAN-77');

    region.getByRole('button', { name: 'Copy' }).click();
    expect(writeText).toHaveBeenCalledWith('Train with me at Shark Fitness Koramangala Depot. Use my code AMAN-77 when you join.');
  });

  it('treats an older server that sends no rule as no reward', async () => {
    serve({ reward: undefined, gymName: undefined, branchName: undefined });
    const region = await card();
    expect(region.getByText(/not offering a referral reward right now/)).toBeInTheDocument();
    region.getByRole('button', { name: 'Copy' }).click();
    expect(writeText).toHaveBeenCalledWith('Train with me. Use my code AMAN-77 when you join.');
  });

  it('with a reward rule: says what the referrer gets, that approval is needed, and that the friend gets nothing', async () => {
    serve({ reward: { kind: 'class', units: 2, validDays: 90, requiresApproval: true } });
    const region = await card();
    const note = region.getByText(/You get 2 class credits for each friend who joins with your code, /);
    expect(note).toHaveTextContent('after they become a member and your gym approves it.');
    expect(note).toHaveTextContent('Your friend gets no reward.');
    expect(note).toHaveTextContent('Credits last 90 days.');
    expect(note).toHaveTextContent('Unusual referrals are held for staff to check.');
    expect(region.queryByRole('progressbar')).toBeNull();

    region.getByRole('button', { name: 'Copy' }).click();
    expect(writeText).toHaveBeenCalledWith(expect.not.stringMatching(/credit|both/i));
  });

  it('words an automatic PT reward with no expiry, and shows a bar only when a target is given', async () => {
    serve({ target: 4, joined: 1, reward: { kind: 'pt', units: 1, validDays: null, requiresApproval: false } });
    const region = await card();
    const note = region.getByText(/You get 1 PT session credit for each friend/);
    expect(note).toHaveTextContent('for each friend who joins with your code, once they become a member.');
    expect(note).toHaveTextContent('Credits do not expire.');
    expect(note).not.toHaveTextContent('approves');
    expect(region.getByText('1 of 4 friends joined')).toBeInTheDocument();
    expect(region.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  it('is in Hindi when the member reads Hindi', async () => {
    act(() => useLocale.setState({ locale: 'hi' }));
    serve({ reward: { kind: 'class', units: 2, validDays: null, requiresApproval: true } });
    renderPack();
    const region = within(await screen.findByRole('region', { name: 'दोस्त को बुलाएँ' }));
    expect(region.getByText('2 दोस्त जुड़े')).toBeInTheDocument();
    expect(region.getByText(/आपको 2 क्लास क्रेडिट मिलते हैं/)).toHaveTextContent('दोस्त को इनाम नहीं मिलता');
    expect(region.getByRole('button', { name: 'कॉपी करें' })).toBeInTheDocument();
  });
});
