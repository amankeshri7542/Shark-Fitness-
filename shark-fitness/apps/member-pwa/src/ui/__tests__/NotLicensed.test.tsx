import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { Viewer } from '@shark/contracts';

const router = vi.hoisted(() => ({ pathname: '/app/' }));
vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: router.pathname } }),
  Link: ({ to, children, className, ...rest }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className} {...rest}>
      {children}
    </a>
  ),
}));

import { api } from '../../lib/api';
import { clearLicenceRefusal, routeLicensed, useLicenceRefusal } from '../../lib/modules';
import { useSession } from '../../lib/store';
import { LicenceGate, NotLicensedState } from '../NotLicensed';
import { BottomNav } from '../shell';
import { MoreMenu } from '../MoreMenu';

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

/** A gym with the member app and training, and nothing else sold. */
const TRAINING_ONLY = ['core', 'member_app', 'training'];

function signIn(modules?: string[]) {
  useSession.setState({ viewer: modules ? { ...viewer, modules } : viewer, status: 'signed-in' } as never);
}

function visit(path: string) {
  router.pathname = `/app${path === '/' ? '/' : path}`;
  window.history.replaceState(null, '', router.pathname);
}

function reply(status: number, body: unknown): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as Response;
}

const notLicensed = (module: string) =>
  reply(403, {
    error: {
      code: 'MODULE_NOT_LICENSED',
      message: 'Engagement is not included in this gym’s plan.',
      requestId: 'req_test',
      details: { module },
    },
  });

function withQueries(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Stands in for a screen: asks its area's API and shows what came back. */
function AreaScreen({ path }: { path: string }) {
  const { data, isError } = useQuery({ queryKey: [path], queryFn: () => api<{ ok: boolean }>(path) });
  if (isError) return <p>Inline error</p>;
  return <p>{data ? 'Area screen' : 'Loading area'}</p>;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearLicenceRefusal();
  visit('/');
});
afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ viewer: null, status: 'signed-out' } as never);
});

describe('which routes a gym has', () => {
  it('maps a route to its module, and absent modules mean the server was not asked', () => {
    expect(routeLicensed(undefined, '/pack')).toBe(true);
    expect(routeLicensed(TRAINING_ONLY, '/train/exercise/ex_1')).toBe(true);
    expect(routeLicensed(TRAINING_ONLY, '/pack/challenge/chl_1')).toBe(false);
    expect(routeLicensed(TRAINING_ONLY, '/messages/new')).toBe(false);
    // Home and Profile need only the member app: there is always a way back.
    expect(routeLicensed(['core'], '/')).toBe(true);
    // An area also needs the member app itself.
    expect(routeLicensed(['core', 'training'], '/train')).toBe(false);
  });
});

describe('tabs and menus', () => {
  it('hides a tab the gym has not bought and keeps the ones it has', () => {
    signIn(TRAINING_ONLY);
    render(withQueries(<BottomNav />));
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Today' })).toHaveAttribute('href', '/');
    expect(within(nav).getByRole('link', { name: 'Train' })).toHaveAttribute('href', '/train');
    expect(within(nav).getByRole('link', { name: 'Progress' })).toHaveAttribute('href', '/progress');
    expect(within(nav).queryByRole('link', { name: 'Pass' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Community' })).not.toBeInTheDocument();
    expect(within(nav).getAllByRole('link')).toHaveLength(3);
  });

  it('shows every tab when the server did not send modules', () => {
    signIn();
    render(withQueries(<BottomNav />));
    const links = within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/', '/pass', '/train', '/progress', '/pack']);
  });

  it('leaves billing and messages out of More when the gym has neither', () => {
    signIn(TRAINING_ONLY);
    render(<MoreMenu />);
    const menu = screen.getByRole('navigation', { name: 'More' });
    expect(within(menu).getByRole('link', { name: /Library/ })).toHaveAttribute('href', '/library');
    expect(within(menu).getByRole('link', { name: /Help/ })).toHaveAttribute('href', '/help');
    expect(within(menu).queryByRole('link', { name: /Billing/ })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('link', { name: /Messages/ })).not.toBeInTheDocument();
  });

  it('keeps billing and messages in More when modules are absent', () => {
    signIn();
    render(<MoreMenu />);
    const menu = screen.getByRole('navigation', { name: 'More' });
    expect(within(menu).getByRole('link', { name: /Billing/ })).toBeInTheDocument();
    expect(within(menu).getByRole('link', { name: /Messages/ })).toBeInTheDocument();
  });
});

describe('not included in your gym’s plan', () => {
  it('is a calm state with one way back to Home, not an error', () => {
    render(<NotLicensedState />);
    const state = screen.getByRole('status');
    expect(within(state).getByRole('heading', { level: 1, name: "Not included in your gym's plan" })).toBeInTheDocument();
    expect(state).toHaveTextContent("Your gym hasn't added this part of the app. Reception can tell you more.");
    expect(within(state).getByRole('link', { name: 'Back to Home' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('replaces a screen reached directly by a link to an area the gym has not bought', () => {
    signIn(TRAINING_ONLY);
    visit('/pack/challenge/chl_1');
    render(
      <LicenceGate>
        <p>Challenge screen</p>
      </LicenceGate>,
    );
    expect(screen.getByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
    expect(screen.queryByText('Challenge screen')).not.toBeInTheDocument();
  });

  it('covers the full-screen surfaces too: the entry pass without Access', () => {
    signIn(TRAINING_ONLY);
    visit('/pass');
    render(
      <LicenceGate fullPage>
        <p>Entry pass</p>
      </LicenceGate>,
    );
    expect(screen.getByRole('link', { name: 'Back to Home' })).toBeInTheDocument();
    expect(screen.queryByText('Entry pass')).not.toBeInTheDocument();
  });

  it('lets a licensed screen through, and every screen when modules are absent', () => {
    signIn(TRAINING_ONLY);
    visit('/train');
    const { unmount } = render(
      <LicenceGate>
        <p>Train screen</p>
      </LicenceGate>,
    );
    expect(screen.getByText('Train screen')).toBeInTheDocument();
    unmount();

    signIn();
    visit('/pack');
    render(
      <LicenceGate>
        <p>Pack screen</p>
      </LicenceGate>,
    );
    expect(screen.getByText('Pack screen')).toBeInTheDocument();
  });

  it('shows the state when the server refuses the screen with MODULE_NOT_LICENSED', async () => {
    // The server did not send modules, so the screen opens and asks.
    signIn();
    visit('/pack');
    const fetchMock = vi.fn(async () => notLicensed('engagement'));
    vi.stubGlobal('fetch', fetchMock);

    render(withQueries(<LicenceGate><AreaScreen path="/member/engagement/feed" /></LicenceGate>));

    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
    expect(screen.queryByText('Inline error')).not.toBeInTheDocument();
    expect(useLicenceRefusal.getState().refusal).toEqual({ path: '/pack', module: 'engagement' });
    // A licence refusal is final: no CSRF refresh and no second try.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves the screen in place when only another area was refused', async () => {
    signIn();
    visit('/');
    vi.stubGlobal('fetch', vi.fn(async () => notLicensed('classes')));

    render(withQueries(<LicenceGate><AreaScreen path="/member/schedule/next" /></LicenceGate>));

    expect(await screen.findByText('Inline error')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: "Not included in your gym's plan" })).not.toBeInTheDocument();
  });

  it('a refused write is not retried with a fresh CSRF token', async () => {
    signIn();
    visit('/messages');
    sessionStorage.setItem('shark.member.csrf', 'token');
    const fetchMock = vi.fn(async () => notLicensed('messaging'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/member/messages', { method: 'POST', body: { body: 'Hi' } })).rejects.toMatchObject({
      status: 403,
      code: 'MODULE_NOT_LICENSED',
      details: { module: 'messaging' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useLicenceRefusal.getState().refusal).toEqual({ path: '/messages', module: 'messaging' });
  });
});
