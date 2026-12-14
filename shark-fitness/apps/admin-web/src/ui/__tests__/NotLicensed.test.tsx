import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../../lib/api';
import { clearLicenceRefusal, useLicenceRefusal } from '../../lib/modules';
import { useAdmin } from '../../lib/store';
import { renderScreen, signInAs } from '../../test/harness';
import { LicenceGate, NotLicensedState } from '../NotLicensed';
import { CommandPalette, Rail } from '../shell';

/** A gym with billing and nothing else sold. */
const BILLING_ONLY = ['core', 'billing'];

function reply(status: number, body: unknown): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body), headers: new Headers() } as Response;
}

const refusedFor = (module: string, label: string) =>
  reply(403, {
    error: { code: 'MODULE_NOT_LICENSED', message: `${label} is not included in this gym’s plan.`, requestId: 'req_m', details: { module } },
  });

/** Stands in for a screen: asks its area's API and shows what came back. */
function AreaScreen({ path, name }: { path: string; name: string }) {
  const { data, isError } = useQuery({ queryKey: [path], queryFn: () => api<{ ok: boolean }>(path) });
  if (isError) return <p>{name}: inline error</p>;
  return (
    <div>
      <p>{data ? `${name} screen` : `Loading ${name}`}</p>
      <Link to="/members">Go to members</Link>
    </div>
  );
}

const gated = (path: string, name: string) => () => (
  <LicenceGate>
    <AreaScreen path={path} name={name} />
  </LicenceGate>
);

const SCREENS = [
  { path: '/', component: gated('/admin/dashboard', 'Command') },
  { path: '/leads', component: gated('/admin/leads', 'Leads') },
  { path: '/leads/$leadId', component: gated('/admin/leads/ld_1', 'Lead') },
  { path: '/reports', component: gated('/admin/reports/revenue', 'Reports') },
  { path: '/members', component: gated('/admin/billing/summary', 'Members') },
  { path: '/billing', component: gated('/admin/billing/invoices', 'Billing') },
];

const fetchMock = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  clearLicenceRefusal();
  useLicenceRefusal.setState({ path: '/' });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(reply(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAdmin.setState({ viewer: null, status: 'signed-out', paletteOpen: false });
});

describe('the not-included state', () => {
  it('names the module in plain words and leads back to Command', () => {
    signInAs('owner');
    renderScreen('/x', [{ path: '/x', component: () => <NotLicensedState module="crm" /> }]);
    const state = screen.getByRole('status');
    expect(within(state).getByRole('heading', { name: 'Not included in your plan' })).toBeInTheDocument();
    expect(within(state).getByText(/CRM is not part of this gym’s plan/)).toBeInTheDocument();
    expect(within(state).getByRole('link', { name: 'Back to Command' })).toHaveAttribute('href', '/');
  });
});

describe('a direct URL to an area the gym has not bought', () => {
  it('shows not-included instead of the screen, and asks the API nothing', async () => {
    signInAs('owner', { modules: BILLING_ONLY });
    renderScreen('/leads/ld_1', SCREENS);
    expect(await screen.findByRole('heading', { name: 'Not included in your plan' })).toBeInTheDocument();
    expect(screen.getByText(/CRM is not part of this gym’s plan/)).toBeInTheDocument();
    expect(screen.queryByText(/Lead screen|Loading Lead/)).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens a licensed area, a core area, and everything when the server sent no modules', async () => {
    signInAs('owner', { modules: BILLING_ONLY });
    const first = renderScreen('/billing', SCREENS);
    expect(await screen.findByText('Billing screen')).toBeInTheDocument();
    first.unmount();

    signInAs('owner');
    renderScreen('/leads', SCREENS);
    expect(await screen.findByText('Leads screen')).toBeInTheDocument();
  });
});

describe('the server refusing a module', () => {
  it('replaces the screen when its own module is refused (a licence that lapsed after sign-in)', async () => {
    // The viewer still lists reports; the server has the final word.
    signInAs('owner', { modules: ['core', 'billing', 'reports'] });
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('/admin/reports/') ? refusedFor('reports', 'Reports') : reply(200, { ok: true })));
    renderScreen('/reports', SCREENS);
    expect(await screen.findByRole('heading', { name: 'Not included in your plan' })).toBeInTheDocument();
    expect(screen.getByText(/Reports is not part of this gym’s plan/)).toBeInTheDocument();
    expect(screen.queryByText('Reports: inline error')).not.toBeInTheDocument();
  });

  it('leaves a core screen in place when a panel on it is refused, and forgets a refusal on leaving', async () => {
    const user = userEvent.setup();
    signInAs('owner', { modules: ['core', 'reports'] });
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/admin/reports/')) return refusedFor('reports', 'Reports');
      if (String(url).includes('/admin/billing/')) return refusedFor('billing', 'Billing');
      return reply(200, { ok: true });
    });
    renderScreen('/reports', SCREENS);
    expect(await screen.findByRole('heading', { name: 'Not included in your plan' })).toBeInTheDocument();

    // Leaving the refused screen forgets the refusal.
    await user.click(screen.getByRole('link', { name: 'Back to Command' }));
    expect(await screen.findByText('Command screen')).toBeInTheDocument();
    await waitFor(() => expect(useLicenceRefusal.getState().refusal).toBeNull());
    // The refused screen was not let back in (and asked again) on the way out.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/admin/reports/'))).toHaveLength(1);

    // Members is core: its billing panel shows its own error and Members stays.
    await user.click(screen.getByRole('link', { name: 'Go to members' }));
    expect(await screen.findByText('Members: inline error')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Not included in your plan' })).not.toBeInTheDocument();
  });
});

describe('navigation', () => {
  const railLinks = () => within(screen.getByRole('navigation', { name: 'Modules' })).getAllByRole('link').map((link) => link.getAttribute('aria-label'));

  it('hides rail items outside the gym’s plan and keeps the core ones', async () => {
    signInAs('owner', { modules: BILLING_ONLY });
    renderScreen('/', [{ path: '/', component: () => <Rail /> }]);
    await screen.findByRole('navigation', { name: 'Modules' });
    const links = railLinks();
    expect(links).toEqual(expect.arrayContaining(['Command', 'Members', 'Plans', 'Billing', 'Staff', 'Settings']));
    for (const hidden of ['Inbox', 'Leads', 'Floor', 'Schedule', 'Training', 'Store', 'Equipment', 'Reports', 'Support', 'Marketing', 'Automations']) {
      expect(links).not.toContain(hidden);
    }
  });

  it('shows every permitted rail item when the server sent no modules', async () => {
    signInAs('owner');
    renderScreen('/', [{ path: '/', component: () => <Rail /> }]);
    await screen.findByRole('navigation', { name: 'Modules' });
    expect(railLinks()).toEqual(expect.arrayContaining(['Leads', 'Reports', 'Store']));
  });

  it('leaves unlicensed areas and their actions out of the command palette', async () => {
    const user = userEvent.setup();
    signInAs('owner', { modules: ['core', 'billing'] });
    useAdmin.setState({ paletteOpen: true });
    renderScreen('/', [{ path: '/', component: () => <CommandPalette /> }]);
    const list = await screen.findByRole('listbox', { name: 'Results' });
    const options = () => within(list).getAllByRole('option').map((option) => option.textContent ?? '');
    expect(options().some((text) => text.includes('Record payment'))).toBe(true);
    expect(options().some((text) => text.includes('Check in member'))).toBe(false);
    expect(options().some((text) => text.includes('Create class'))).toBe(false);

    await user.type(screen.getByRole('combobox', { name: 'Search and commands' }), 're');
    await waitFor(() => expect(options().some((text) => text.includes('Reports'))).toBe(false));
    expect(options().some((text) => text.includes('Record payment'))).toBe(true);
  });
});
