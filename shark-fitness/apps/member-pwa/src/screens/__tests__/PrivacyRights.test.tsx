import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivacyCentreView, PrivacyRequestView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api, API_ORIGIN: '' }));
vi.mock('../../lib/session', () => ({ requestDeletionAndSignOut: vi.fn(() => Promise.resolve()) }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink, useNavigate: () => vi.fn() }));

import { useLocale } from '../../lib/i18n';
import PrivacyScreen from '../Privacy';
import { GuardianSection } from '../PrivacyRights';
import { communityTranslator } from '../../lib/i18n-community';
import { refusal, renderScreen, signIn } from './communityHarness';

/* S11 (DPDP Act 2023) parts of the member's privacy centre: the notice, a
   member under 18, requests for a summary, a complaint or a nominee, timers,
   the one-time download and signed-in devices. SAMPLE data throughout. */

const consents = { items: [{ purpose: 'terms', granted: true, required: true, description: 'Terms of membership' }] };

const request = (over: Partial<PrivacyRequestView> = {}): PrivacyRequestView => ({
  id: 'prq_1', kind: 'export', state: 'submitted', submittedAt: '2026-12-01T05:00:00.000Z', completedAt: null,
  outcomeNote: null, correctionField: null, correctionValue: null, downloadable: false, dueAt: null, overdue: false, nomineeName: null,
  ...over,
});

const NO_NOTICE: PrivacyCentreView['notice'] = { version: null, title: null, body: null, titleHi: null, bodyHi: null, acceptedVersion: null, acceptedAt: null, needsAcceptance: false };
const NOTICE: PrivacyCentreView['notice'] = {
  version: 2,
  title: 'SAMPLE privacy notice',
  body: 'SAMPLE: what the gym collects and why.',
  titleHi: 'SAMPLE प्राइवेसी सूचना',
  bodyHi: 'SAMPLE: जिम क्या जानकारी लेता है।',
  acceptedVersion: null,
  acceptedAt: null,
  needsAcceptance: true,
};

const centre = (over: Partial<PrivacyCentreView> = {}): PrivacyCentreView => ({
  privacyContact: null,
  requests: [],
  consentHistory: [],
  notice: NO_NOTICE,
  guardian: { isChild: false, consentRecorded: false, guardianName: null },
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function serve(input: { centre?: PrivacyCentreView; sessions?: unknown; healthNotes?: unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/me/consents') return consents;
    if (path === '/me/privacy') return input.centre ?? centre();
    if (path === '/me/sessions') return input.sessions ?? { items: [] };
    if (path === '/me/privacy/health-notes') return input.healthNotes ?? { notes: [] };
    throw new Error(`unexpected ${options?.method ?? 'GET'} ${path}`);
  });
}

beforeEach(() => signIn());
afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('privacy notice', () => {
  it('says when the gym has not published one', async () => {
    serve();
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText(/Your gym has not published its privacy notice yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'I have read this notice' })).not.toBeInTheDocument();
  });

  it('asks for acceptance of the version in force and sends that version', async () => {
    const accept = vi.fn(() => ({}));
    serve({ centre: centre({ notice: NOTICE }), handlers: { 'POST /me/privacy/notice/accept': accept } });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('SAMPLE privacy notice')).toBeInTheDocument();
    expect(screen.getByText('Version 2')).toBeInTheDocument();
    expect(screen.getByText('Please read this notice and accept it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I have read this notice' }));
    await waitFor(() => expect(accept).toHaveBeenCalledWith({ method: 'POST', body: { version: 2 } }));
    expect(await screen.findByText('Thank you. Your acceptance is recorded.')).toBeInTheDocument();
  });

  it('asks again after the gym publishes a new version, and shows when it was accepted otherwise', async () => {
    serve({ centre: centre({ notice: { ...NOTICE, acceptedVersion: 1, acceptedAt: '2026-11-01T05:00:00.000Z' } }) });
    const first = renderScreen(<PrivacyScreen />);
    expect(await screen.findByText(/since you accepted version 1/)).toBeInTheDocument();
    first.unmount();
    serve({ centre: centre({ notice: { ...NOTICE, acceptedVersion: 2, acceptedAt: '2026-12-02T05:00:00.000Z', needsAcceptance: false } }) });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText(/You accepted version 2 on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'I have read this notice' })).not.toBeInTheDocument();
  });

  it('shows the gym’s Hindi draft in Hindi, marked as a draft', async () => {
    serve({ centre: centre({ notice: NOTICE }) });
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('SAMPLE प्राइवेसी सूचना')).toBeInTheDocument();
    expect(screen.getByText('यह हिंदी पाठ आपके जिम का मसौदा अनुवाद है।')).toBeInTheDocument();
  });

  it('a refused acceptance shows the server’s sentence', async () => {
    serve({
      centre: centre({ notice: NOTICE }),
      handlers: { 'POST /me/privacy/notice/accept': () => Promise.reject(refusal(412, 'PRECONDITION_FAILED', 'That is not the notice in force.')) },
    });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'I have read this notice' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('That is not the notice in force.')).toBeInTheDocument();
  });
});

describe('members under 18', () => {
  it('says nothing for an adult', async () => {
    serve();
    renderScreen(<PrivacyScreen />);
    await screen.findByText('You have not made any requests.');
    expect(screen.queryByText('Members under 18')).not.toBeInTheDocument();
  });

  it('tells a child what is off, and whether a guardian’s consent is on record', async () => {
    serve({ centre: centre({ guardian: { isChild: true, consentRecorded: false, guardianName: null } }) });
    const a = renderScreen(<PrivacyScreen />);
    expect(await screen.findByText(/offers, news and leaderboards are never switched on for you/)).toBeInTheDocument();
    expect(screen.getByText(/No parent or guardian’s consent is on record yet/)).toBeInTheDocument();
    a.unmount();
    serve({ centre: centre({ guardian: { isChild: true, consentRecorded: true, guardianName: 'SAMPLE Parent' } }) });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('Your parent or guardian’s consent is on record (SAMPLE Parent).')).toBeInTheDocument();
  });
});

describe('requests', () => {
  it('shows the date the gym set, a late request, and a named nominee', async () => {
    serve({
      centre: centre({
        requests: [
          request({ id: 'prq_a', kind: 'access', dueAt: '2026-12-08T05:00:00.000Z' }),
          request({ id: 'prq_g', kind: 'grievance', dueAt: '2026-11-20T05:00:00.000Z', overdue: true }),
          request({ id: 'prq_n', kind: 'nomination', nomineeName: 'SAMPLE Nominee' }),
        ],
      }),
    });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('What the gym holds about me')).toBeInTheDocument();
    expect(screen.getAllByText(/The gym aims to answer by/)).toHaveLength(2);
    expect(screen.getByText('Past the date the gym set')).toBeInTheDocument();
    expect(screen.getByText('Named: SAMPLE Nominee')).toBeInTheDocument();
  });

  it('asks for a summary, and says when one is already open', async () => {
    let created = true;
    const ask = vi.fn(() => ({ request: request({ kind: 'access' }), created }));
    serve({ handlers: { 'POST /me/privacy/requests': ask } });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask what the gym holds about me' }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith({ method: 'POST', body: { kind: 'access' } }));
    expect(await screen.findByText('Your request for a summary is recorded.')).toBeInTheDocument();
    created = false;
    fireEvent.click(screen.getByRole('button', { name: 'Ask what the gym holds about me' }));
    expect(await screen.findByText('You already have one of these open. Follow it under Your requests.')).toBeInTheDocument();
  });

  it('raises a complaint, refusing a too-short one on the phone', async () => {
    const ask = vi.fn(() => ({ request: request({ kind: 'grievance' }), created: true }));
    serve({ handlers: { 'POST /me/privacy/requests': ask } });
    renderScreen(<PrivacyScreen />);
    fireEvent.change(await screen.findByLabelText('What happened'), { target: { value: 'Rude' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send the complaint' }));
    expect(screen.getByText('Write at least 10 characters.')).toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: '  My photo was shown on the desk screen.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send the complaint' }));
    await waitFor(() =>
      expect(ask).toHaveBeenCalledWith({ method: 'POST', body: { kind: 'grievance', reason: 'My photo was shown on the desk screen.' } }),
    );
    expect(await screen.findByText('Your complaint is recorded.')).toBeInTheDocument();
  });

  it('names a nominee only with all three details', async () => {
    const ask = vi.fn(() => ({ request: request({ kind: 'nomination' }), created: true }));
    serve({ handlers: { 'POST /me/privacy/requests': ask } });
    renderScreen(<PrivacyScreen />);
    fireEvent.change(await screen.findByLabelText('Their name'), { target: { value: 'SAMPLE Nominee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Name this person' }));
    expect(screen.getByText('Fill in all three details.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('How to reach them'), { target: { value: 'sample@example.test' } });
    fireEvent.change(screen.getByLabelText('How you know them'), { target: { value: 'Sibling' } });
    fireEvent.click(screen.getByRole('button', { name: 'Name this person' }));
    await waitFor(() =>
      expect(ask).toHaveBeenCalledWith({
        method: 'POST',
        body: { kind: 'nomination', nomineeName: 'SAMPLE Nominee', nomineeContact: 'sample@example.test', nomineeRelationship: 'Sibling' },
      }),
    );
    expect(await screen.findByText('Your nominee is recorded.')).toBeInTheDocument();
  });
});

describe('download', () => {
  it('asks the member to sign in again when the server wants proof it is them', async () => {
    serve({
      centre: centre({ requests: [request({ state: 'in_review', downloadable: true })] }),
      handlers: { 'POST /me/privacy/requests/prq_1/download-link': () => Promise.reject(refusal(401, 'STEP_UP_REQUIRED', 'Sign in again.')) },
    });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download my data' }));
    expect(await screen.findByText(/sign out and sign in again, then download within 15 minutes/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Save the file' })).not.toBeInTheDocument();
  });

  it('a removed package shows the server’s reason', async () => {
    serve({
      centre: centre({ requests: [request({ downloadable: true })] }),
      handlers: { 'POST /me/privacy/requests/prq_1/download-link': () => Promise.reject(refusal(412, 'PRECONDITION_FAILED', 'That package was removed under the gym’s retention policy.')) },
    });
    renderScreen(<PrivacyScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download my data' }));
    expect(await screen.findByText('That package was removed under the gym’s retention policy.')).toBeInTheDocument();
  });
});

describe('devices', () => {
  it('lists signed-in devices and signs another one out', async () => {
    const revoke = vi.fn(() => ({ ok: true }));
    serve({
      sessions: { items: [
        { id: 'ses_here', userAgent: 'SAMPLE phone', ip: '10.0.0.1', current: true },
        { id: 'ses_old', userAgent: 'SAMPLE laptop', ip: '10.0.0.2', current: false },
      ] },
      handlers: { 'DELETE /me/sessions/ses_old': revoke },
    });
    renderScreen(<PrivacyScreen />);
    const devices = await screen.findByRole('region', { name: 'Signed-in devices' });
    expect(await within(devices).findByText('SAMPLE laptop')).toBeInTheDocument();
    expect(within(devices).getByText('This device')).toBeInTheDocument();
    fireEvent.click(within(devices).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith({ method: 'DELETE' }));
    expect(await screen.findByText('That device is signed out.')).toBeInTheDocument();
  });

  it('says so when the device list cannot load', async () => {
    serve({ handlers: { 'GET /me/sessions': () => Promise.reject(refusal(500, 'INTERNAL', 'Broken')) } });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('Could not load your devices.')).toBeInTheDocument();
  });
});

describe('health notes', () => {
  const note = { id: 'hnt_1', kind: 'injury' as const, body: 'SAMPLE: left knee, no deep squats.', createdAt: '2026-12-10T05:00:00.000Z', author: 'member' as const };
  const staffNote = { id: 'hnt_2', kind: 'medication' as const, body: 'SAMPLE: inhaler before cardio.', createdAt: '2026-12-11T05:00:00.000Z', author: 'staff' as const };

  it('says who can read them, and when there are none', async () => {
    serve();
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('You have not added any health notes.')).toBeInTheDocument();
    expect(screen.getByText(/Only you, your own trainer and the gym owner can read them/)).toBeInTheDocument();
  });

  it('adds a note, refusing an empty one on the phone', async () => {
    const add = vi.fn(() => ({ ...note, id: 'hnt_9' }));
    serve({ handlers: { 'POST /me/privacy/health-notes': add } });
    renderScreen(<PrivacyScreen />);
    const section = within(await screen.findByRole('region', { name: 'Health notes' }));
    fireEvent.click(section.getByRole('button', { name: 'Add note' }));
    expect(section.getByText('Write at least two characters.')).toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
    fireEvent.change(section.getByLabelText('Kind'), { target: { value: 'condition' } });
    fireEvent.change(section.getByLabelText('Note'), { target: { value: '  SAMPLE: asthma  ' } });
    fireEvent.click(section.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(add).toHaveBeenCalledWith({ method: 'POST', body: { kind: 'condition', body: 'SAMPLE: asthma' } }));
    expect(await screen.findByText('Your note is saved.')).toBeInTheDocument();
  });

  it('lists notes, lets the member delete their own but not one staff wrote', async () => {
    const remove = vi.fn(() => ({ ok: true }));
    serve({ healthNotes: { notes: [note, staffNote] }, handlers: { 'DELETE /me/privacy/health-notes/hnt_1': remove } });
    renderScreen(<PrivacyScreen />);
    const section = within(await screen.findByRole('region', { name: 'Health notes' }));
    expect(await section.findByText('SAMPLE: left knee, no deep squats.')).toBeInTheDocument();
    expect(section.getByText('SAMPLE: inhaler before cardio.')).toBeInTheDocument();
    expect(section.getByText(/^Added by staff on/)).toBeInTheDocument();
    const deletes = section.getAllByRole('button', { name: 'Delete' });
    expect(deletes).toHaveLength(1);
    fireEvent.click(deletes[0]!);
    await waitFor(() => expect(remove).toHaveBeenCalled());
    expect(await screen.findByText('The note is deleted.')).toBeInTheDocument();
  });

  it('says so when the notes cannot load, with a retry', async () => {
    serve({ handlers: { 'GET /me/privacy/health-notes': () => { throw refusal(500, 'INTERNAL', 'Down.'); } } });
    renderScreen(<PrivacyScreen />);
    expect(await screen.findByText('Could not load your health notes.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('the guardian section on its own', () => {
  const t = communityTranslator('en');

  it('shows nothing for an adult', () => {
    const { container } = renderScreen(<GuardianSection t={t} guardian={{ isChild: false, consentRecorded: false, guardianName: null }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the guardian on record for a child, and says when none is recorded', () => {
    const { unmount } = renderScreen(<GuardianSection t={t} guardian={{ isChild: true, consentRecorded: true, guardianName: 'SAMPLE Parent' }} />);
    expect(screen.getByRole('region', { name: t('privacyCentre.guardian.title') })).toBeInTheDocument();
    expect(screen.getByText(t('privacyCentre.guardian.recorded', { name: 'SAMPLE Parent' }))).toBeInTheDocument();
    unmount();
    renderScreen(<GuardianSection t={t} guardian={{ isChild: true, consentRecorded: false, guardianName: null }} />);
    expect(screen.getByText(t('privacyCentre.guardian.missing'))).toBeInTheDocument();
  });
});
