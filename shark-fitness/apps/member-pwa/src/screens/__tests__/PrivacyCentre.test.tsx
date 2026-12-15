import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivacyCentreView, PrivacyRequestView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ requestDeletionAndSignOut: vi.fn(() => Promise.resolve()) }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api, API_ORIGIN: '' }));
vi.mock('../../lib/session', () => session);
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink, useNavigate: () => navigate }));

import { OfflineError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import PrivacyScreen from '../Privacy';
import { forbidden, notLicensed, refusal, renderScreen, serverError, signIn } from './communityHarness';

/* S08: the member's privacy centre. S11 parts: PrivacyRights.test.tsx. */

const consents = {
  items: [
    { purpose: 'terms', granted: true, required: true, description: 'Terms of membership' },
    { purpose: 'community_visibility', granted: false, required: false, description: 'Show your name on gym leaderboards' },
    { purpose: 'future_purpose', granted: false, required: false, description: 'Something the server added later' },
  ],
};

const request = (over: Partial<PrivacyRequestView> = {}): PrivacyRequestView => ({
  id: 'prq_1', kind: 'export', state: 'completed', submittedAt: '2026-12-01T05:00:00.000Z', completedAt: '2026-12-03T05:00:00.000Z',
  outcomeNote: null, correctionField: null, correctionValue: null, downloadable: true,
  dueAt: null, overdue: false, nomineeName: null,
  ...over,
});

const centre = (over: Partial<PrivacyCentreView> = {}): PrivacyCentreView => ({
  privacyContact: 'privacy@sample-gym.test',
  requests: [
    request(),
    request({ id: 'prq_2', kind: 'correction', state: 'refused', completedAt: null, downloadable: false, correctionField: 'emergency_contact', outcomeNote: 'Please call the desk.' }),
  ],
  consentHistory: [{ purpose: 'community_visibility', granted: false, at: '2026-12-05T05:00:00.000Z' }],
  notice: { version: null, title: null, body: null, titleHi: null, bodyHi: null, acceptedVersion: null, acceptedAt: null, needsAcceptance: false },
  guardian: { isChild: false, consentRecorded: false, guardianName: null },
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function serve(input: { centre?: unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/me/consents') return consents;
    if (path === '/me/privacy') return input.centre ?? centre();
    if (path === '/me/sessions') return { items: [] };
    // S11: the member's own health notes (PrivacyRights.test.tsx covers them).
    if (path === '/me/privacy/health-notes') return { notes: [] };
    throw new Error(`unexpected ${path}`);
  });
}

beforeEach(() => signIn());
afterEach(() => {
  api.mockReset();
  session.requestDeletionAndSignOut.mockClear();
  navigate.mockClear();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('states', () => {
  it('shows a labelled loading state first', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderScreen(<PrivacyScreen />);
    expect(screen.getByRole('status', { name: 'Loading the privacy centre' })).toBeInTheDocument();
  });

  it('no requests and no history say so', async () => {
    serve({ centre: centre({ requests: [], consentHistory: [], privacyContact: null }) });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('You have not made any requests.')).toBeInTheDocument();
    expect(screen.getByText('No changes recorded yet.')).toBeInTheDocument();
    expect(screen.queryByText(/Privacy contact/)).not.toBeInTheDocument();
  });

  it('a failed load says nothing changed, and retries', async () => {
    api.mockRejectedValue(serverError());
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load the privacy centre' })).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Privacy contact: privacy@sample-gym.test')).toBeInTheDocument();
  });

  it('offline, no permission and no licence are each named', async () => {
    api.mockRejectedValue(new OfflineError());
    const a = renderScreen(<PrivacyScreen />);
    expect(await screen.findByRole('heading', { name: 'You are offline' })).toBeInTheDocument();
    a.unmount();
    api.mockRejectedValue(forbidden());
    const b = renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('Not available to you')).toBeInTheDocument();
    b.unmount();
    api.mockRejectedValue(notLicensed('member_app'));
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
  });
});

describe('consents and history', () => {
  it('a required consent cannot be withdrawn; an optional one can be given', async () => {
    const put = vi.fn(() => ({ ok: true }));
    serve({ handlers: { 'PUT /me/consents': put } });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByRole('checkbox', { name: /Terms of membership/ })).toBeDisabled();
    // A purpose this app does not know yet shows the server's words.
    expect(screen.getByRole('checkbox', { name: 'Something the server added later' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show your name on gym leaderboards' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ method: 'PUT', body: { purpose: 'community_visibility', granted: true } }));
    expect(screen.getByText('Withdrew: Show your name on gym leaderboards')).toBeInTheDocument();
  });
});

describe('requests', () => {
  it('lists my requests with their state; a ready export downloads my own package', async () => {
    const issue = vi.fn(() => ({ grantId: 'pdg_1', url: '/v1/me/privacy/downloads/pdg_1?token=SAMPLEtokenSAMPLEtoken', expiresAt: '2026-12-03T05:15:00.000Z' }));
    serve({ handlers: { 'POST /me/privacy/requests/prq_1/download-link': issue } });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download my data' }));
    const link = await screen.findByRole('link', { name: 'Save the file' });
    expect(link).toHaveAttribute('href', '/v1/me/privacy/downloads/pdg_1?token=SAMPLEtokenSAMPLEtoken');
    expect(link).toHaveAttribute('download');
    expect(screen.getByText(/This link works once, until/)).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Refused')).toBeInTheDocument();
    expect(screen.getByText('Detail: Emergency contact')).toBeInTheDocument();
    expect(screen.getByText('Note from the gym: Please call the desk.')).toBeInTheDocument();
    // Only the built export offers a download.
    expect(screen.queryAllByRole('button', { name: 'Download my data' })).toHaveLength(0);
  });

  it('asks for a copy of my data', async () => {
    const ask = vi.fn(() => ({ requestId: 'prq_9' }));
    serve({ handlers: { 'POST /me/data-export': ask } });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for a copy of my data' }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Your request is recorded.')).toBeInTheDocument();
  });

  it('asks for a correction, refusing an empty one on the phone', async () => {
    const correct = vi.fn(() => ({ request: request({ kind: 'correction' }), created: true }));
    serve({ handlers: { 'POST /me/privacy/corrections': correct } });
    renderScreen(<PrivacyScreen />);
    const submit = await screen.findByRole('button', { name: 'Ask for a correction' });
    fireEvent.click(submit);
    expect(screen.getByText('Write at least 2 characters.')).toBeInTheDocument();
    expect(correct).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Which detail' }), { target: { value: 'phone' } });
    fireEvent.change(screen.getByLabelText('What it should say'), { target: { value: '  +91 98450 00000 ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ method: 'POST', body: { field: 'phone', correction: '+91 98450 00000' } }));
    expect(await screen.findByText('Your correction request is recorded.')).toBeInTheDocument();
  });

  it('a repeated correction says the earlier one is still open; a refusal shows the server sentence', async () => {
    let calls = 0;
    serve({
      handlers: {
        'POST /me/privacy/corrections': () => {
          calls += 1;
          if (calls === 1) return { request: request({ kind: 'correction' }), created: false };
          return Promise.reject(refusal(403, 'FORBIDDEN', 'A support session cannot file a correction for the account it is using.'));
        },
      },
    });
    renderScreen(<PrivacyScreen />);
    fireEvent.change(await screen.findByLabelText('What it should say'), { target: { value: 'Asha Kumar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a correction' }));
    expect(await screen.findByText('You already asked about this detail. That request is still open.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('What it should say'), { target: { value: 'Asha Kumar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a correction' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('A support session cannot file a correction for the account it is using.')).toBeInTheDocument();
  });

  it('deletion asks twice, then signs out through the shared wipe', async () => {
    serve();
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request account deletion' }));
    expect(session.requestDeletionAndSignOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Request deletion' }));
    await waitFor(() => expect(session.requestDeletionAndSignOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/sign-in' }));
  });

  it('a failed deletion keeps me signed in and says so', async () => {
    session.requestDeletionAndSignOut.mockImplementationOnce(() => Promise.reject(new OfflineError()));
    serve();
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request account deletion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Request deletion' }));
    expect(await screen.findByText('Your deletion request was not recorded. You are still signed in.')).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('reads in Hindi', async () => {
    serve();
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByRole('heading', { name: 'प्राइवेसी सेंटर' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'मेरा डेटा डाउनलोड करें' })).toBeInTheDocument();
  });
});
