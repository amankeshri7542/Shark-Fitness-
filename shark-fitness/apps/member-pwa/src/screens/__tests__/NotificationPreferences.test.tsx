import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationPreferencesView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink }));

import { OfflineError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import NotificationPreferencesScreen from '../NotificationPreferences';
import { forbidden, notLicensed, refusal, renderScreen, serverError, signIn } from './communityHarness';

/* S08: notification settings per category and channel, and quiet hours. */

const on = { push: true, email: true, sms: true, whatsapp: true };
const view = (over: Partial<NotificationPreferencesView> = {}): NotificationPreferencesView => ({
  matrix: { operational: { ...on }, coaching: { ...on }, community: { ...on }, marketing: { push: false, email: true, sms: false, whatsapp: false } },
  quietHours: null,
  branchQuietHours: { from: '22:00', to: '06:00' },
  marketingConsent: { email: false, sms: false, whatsapp: false },
  availableChannels: ['push', 'email'],
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function serve(input: { view?: () => unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/me/notification-preferences') return input.view ? input.view() : view();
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
    renderScreen(<NotificationPreferencesScreen />);
    expect(screen.getByRole('status', { name: 'Loading notification settings' })).toBeInTheDocument();
  });

  it('a gym with no outside channels says so instead of an empty grid', async () => {
    serve({ view: () => view({ availableChannels: [], branchQuietHours: null }) });
    renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByText('Your gym does not send notifications outside the app yet.')).toBeInTheDocument();
    expect(screen.getByText('Your branch has no quiet hours.')).toBeInTheDocument();
  });

  it('a failed load retries', async () => {
    api.mockRejectedValue(serverError());
    renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load notification settings' })).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('checkbox', { name: 'Coaching by Phone' })).toBeInTheDocument();
  });

  it('offline, no permission and no licence are each named', async () => {
    api.mockRejectedValue(new OfflineError());
    const a = renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByRole('heading', { name: 'You are offline' })).toBeInTheDocument();
    a.unmount();
    api.mockRejectedValue(forbidden());
    const b = renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByText('Not available to you')).toBeInTheDocument();
    b.unmount();
    api.mockRejectedValue(notLicensed('member_app'));
    renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
  });
});

describe('settings', () => {
  it('shows only the channels the gym can send on, and says what cannot be turned off', async () => {
    serve();
    renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByRole('checkbox', { name: 'Classes and bookings by Email' })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /by SMS/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Receipts, payment problems, safety messages/)).toBeInTheDocument();
    // Marketing by email is on, but the email consent is not given.
    expect(screen.getByText('Offers by Email also need your agreement in the privacy centre.')).toBeInTheDocument();
    expect(screen.getByText('Your branch’s quiet hours: 22:00 to 06:00.')).toBeInTheDocument();
  });

  it('saves a switched-off pair and my own quiet hours in one request', async () => {
    const put = vi.fn((options?: { body?: unknown }) => {
      const body = options?.body as { matrix: NotificationPreferencesView['matrix']; quietHours: unknown };
      return view({ matrix: body.matrix, quietHours: body.quietHours as never });
    });
    serve({ handlers: { 'PUT /me/notification-preferences': put } });
    renderScreen(<NotificationPreferencesScreen />);
    const save = await screen.findByRole('button', { name: 'Save settings' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Gym community by Phone' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add my own quiet hours' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '21:30' } });
    fireEvent.click(save);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const body = put.mock.calls[0]![0]!.body as { matrix: NotificationPreferencesView['matrix']; quietHours: unknown };
    expect(body.matrix.community.push).toBe(false);
    expect(body.matrix.operational.push).toBe(true);
    expect(body.quietHours).toEqual({ from: '21:30', to: '07:00' });
    expect(await screen.findByText('Your settings are saved.')).toBeInTheDocument();
  });

  it('quiet hours that start and end together are stopped on the phone', async () => {
    serve();
    renderScreen(<NotificationPreferencesScreen />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Add my own quiet hours' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '07:00' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Choose two different times.');
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
  });

  it('a refused save shows the server sentence', async () => {
    serve({
      handlers: {
        'PUT /me/notification-preferences': () =>
          Promise.reject(refusal(403, 'FORBIDDEN', 'A support session cannot change the notification settings of the account it is using.')),
      },
    });
    renderScreen(<NotificationPreferencesScreen />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Coaching by Email' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your settings were not saved.');
    expect(screen.getByRole('alert')).toHaveTextContent('A support session cannot change');
  });

  it('reads in Hindi', async () => {
    serve();
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<NotificationPreferencesScreen />);
    expect(await screen.findByRole('heading', { name: 'सूचना सेटिंग' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'फ़ोन से कोचिंग' })).toBeInTheDocument();
  });
});
