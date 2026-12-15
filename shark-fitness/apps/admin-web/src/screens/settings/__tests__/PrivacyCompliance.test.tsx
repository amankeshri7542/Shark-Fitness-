import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import PrivacyCompliance, { IncidentsPanel, PrivacyNotices, PrivacyOwnerSettings, RequestS11Actions, RetentionPanel, RequestTimer } from '../PrivacyCompliance';

/* S11 (DPDP Act 2023): the owner's timers and retention periods, the privacy
   notice, the retention dry run, breach records, and what S11 adds to an open
   request. SAMPLE data throughout. */

const UNSET = {
  slaDays: { access: null, export: null, correction: null, deletion: null, grievance: null, nomination: null },
  retentionDays: { former_member_profile: null, former_member_health: null, former_member_photos: null, unconverted_leads: null, privacy_packages: null },
  downloadLinkMinutes: 15,
  unset: ['sla.access', 'sla.export', 'sla.correction', 'sla.deletion', 'sla.grievance', 'sla.nomination', 'retention.former_member_profile', 'retention.former_member_health', 'retention.former_member_photos', 'retention.unconverted_leads', 'retention.privacy_packages'],
  updatedAt: null,
};

const notLicensed = () =>
  refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'core' } } }));
const serverDown = () => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Store down.', requestId: 'req_x' } }));

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});

describe('owner settings: nothing is decided for the gym', () => {
  it('shows every timer and period as not set, says how many, and suggests no number', async () => {
    api.mockImplementation(() => Promise.resolve(UNSET));
    renderPanel(<PrivacyOwnerSettings />);
    expect(await screen.findByText('11 settings are not set yet, so they show no due dates and delete nothing.')).toBeInTheDocument();
    const access = screen.getByLabelText('A summary of their data: days') as HTMLInputElement;
    expect(access.value).toBe('');
    expect(access.placeholder).toBe('Not set');
    expect((screen.getByLabelText('Former members: health data') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Save timers and retention' })).toBeDisabled();
  });

  it('saves a timer without sending retention, and sends retention only when it changed', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string; body?: Record<string, unknown> }) =>
      Promise.resolve(options?.method === 'PUT' ? { ...UNSET, slaDays: { ...UNSET.slaDays, grievance: 12 }, unset: UNSET.unset.slice(1) } : UNSET),
    );
    renderPanel(<PrivacyOwnerSettings />);
    await user.type(await screen.findByLabelText('A complaint: days'), '12');
    await user.click(screen.getByRole('button', { name: 'Save timers and retention' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/privacy/settings', expect.objectContaining({ method: 'PUT' })));
    const body = api.mock.calls.find(([, options]) => options?.method === 'PUT')![1].body as Record<string, unknown>;
    expect((body.slaDays as Record<string, unknown>).grievance).toBe(12);
    expect((body.slaDays as Record<string, unknown>).access).toBeNull();
    expect(body).not.toHaveProperty('retentionDays');
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('says why a save was refused', async () => {
    const user = userEvent.setup();
    api.mockImplementation((_path: string, options?: { method?: string }) =>
      options?.method === 'PUT'
        ? refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Days must be between 1 and 3650.', requestId: 'r' } }))
        : Promise.resolve(UNSET),
    );
    renderPanel(<PrivacyOwnerSettings />);
    await user.type(await screen.findByLabelText('Leads who never joined'), '5000');
    await user.click(screen.getByRole('button', { name: 'Save timers and retention' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Days must be between 1 and 3650.');
    const body = api.mock.calls.find(([, options]) => options?.method === 'PUT')![1].body as Record<string, unknown>;
    expect((body.retentionDays as Record<string, unknown>).unconverted_leads).toBe(5000);
  });

  it('shows loading, an error with a retry, and the plan state', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    const { unmount } = renderPanel(<PrivacyOwnerSettings />);
    expect(screen.getByLabelText('Loading privacy settings…')).toHaveAttribute('aria-busy', 'true');
    unmount();

    api.mockImplementation(serverDown);
    const second = renderPanel(<PrivacyOwnerSettings />);
    expect(await screen.findByText('Privacy settings could not be read')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    second.unmount();

    api.mockImplementation(notLicensed);
    renderPanel(<PrivacyOwnerSettings />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('reads and renders nothing for a role without settings access', () => {
    signInAs('branch_manager');
    const { container } = renderPanel(<PrivacyCompliance canManage={false} />);
    expect(container).toBeEmptyDOMElement();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('privacy notice', () => {
  const draft = { id: 'pnt_2', version: 2, state: 'draft', title: 'SAMPLE notice v2', body: 'SAMPLE body text for version two.', titleHi: null, bodyHi: null, publishedAt: null, acceptedCount: 0 };
  const live = { id: 'pnt_1', version: 1, state: 'published', title: 'SAMPLE notice v1', body: 'SAMPLE body text for version one.', titleHi: null, bodyHi: null, publishedAt: '2026-11-01T00:00:00.000Z', acceptedCount: 3 };

  it('says when there is no notice yet, and starts the first version', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? Promise.resolve({ ...draft, version: 1 }) : Promise.resolve({ notices: [] }),
    );
    renderPanel(<PrivacyNotices />);
    expect(await screen.findByText('No notice yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Write a new version' }));
    await user.type(screen.getByLabelText('Title'), 'SAMPLE privacy notice');
    await user.type(screen.getByLabelText('Notice'), 'SAMPLE text that is long enough to save.');
    await user.click(screen.getByRole('button', { name: 'Save the draft' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/notices', {
        method: 'POST',
        body: { title: 'SAMPLE privacy notice', body: 'SAMPLE text that is long enough to save.', titleHi: null, bodyHi: null },
      }),
    );
    expect(await screen.findByText('The draft is saved.')).toBeInTheDocument();
  });

  it('lists versions with who accepted them, and publishes the draft', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method === 'POST' ? Promise.resolve({ ...draft, state: 'published' }) : Promise.resolve({ notices: [draft, live] }),
    );
    renderPanel(<PrivacyNotices />);
    const table = await screen.findByRole('table', { name: 'Privacy notice versions' });
    expect(within(table).getByText('In force')).toBeInTheDocument();
    expect(within(table).getByText('Draft')).toBeInTheDocument();
    expect(within(table).getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Publishing freezes this text and asks every member to accept it.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Publish version 2' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/privacy/notices/pnt_2/publish', { method: 'POST' }));
    expect(await screen.findByText('Published, and members will be asked to accept it.')).toBeInTheDocument();
  });

  it('says it could not be read', async () => {
    api.mockImplementation(serverDown);
    renderPanel(<PrivacyNotices />);
    expect(await screen.findByText('The privacy notice could not be read')).toBeInTheDocument();
  });
});

describe('retention dry run', () => {
  it('has no runs at first, previews, and shows a period that is not set as not set', async () => {
    const user = userEvent.setup();
    const run = {
      runId: 'rtr_1',
      mode: 'dry_run',
      at: '2026-12-15T04:30:00.000Z',
      categories: [
        { category: 'former_member_profile', days: null, notSet: true, eligible: 0, skippedForLegalHold: 0, skippedForOpenRequest: 0, applied: 0 },
        { category: 'unconverted_leads', days: 30, notSet: false, eligible: 4, skippedForLegalHold: 1, skippedForOpenRequest: 0, applied: 0 },
      ],
    };
    let runs: unknown[] = [];
    api.mockImplementation((path: string, options?: { method?: string }) => {
      if (options?.method === 'POST') {
        runs = [run];
        return Promise.resolve(run);
      }
      return Promise.resolve({ runs });
    });
    renderPanel(<RetentionPanel />);
    expect(await screen.findByText('No runs yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Preview (dry run)' }));
    const table = await screen.findByRole('table', { name: 'What retention would remove' });
    expect(within(table).getByText('Not set')).toBeInTheDocument();
    expect(within(table).getByText('30 days')).toBeInTheDocument();
    expect(within(table).getByText('4')).toBeInTheDocument();
    expect(screen.getByText(/^Latest dry run:/)).toBeInTheDocument();
  });
});

describe('breach incidents', () => {
  const incident = {
    id: 'pin_1',
    title: 'SAMPLE lost laptop',
    description: 'SAMPLE: a desk laptop with a member list was left in a cab.',
    state: 'open',
    detectedAt: '2026-12-14T10:00:00.000Z',
    containedAt: null,
    boardNotifiedAt: null,
    peopleNotifiedAt: null,
    closedAt: null,
    affectedCount: null,
    dataCategories: ['contact details'],
    log: [{ at: '2026-12-14T10:05:00.000Z', note: 'Recorded.', state: 'open' }],
  };

  it('is the owner’s alone: a manager sees why, and nothing is read', () => {
    signInAs('branch_manager');
    renderPanel(<IncidentsPanel />);
    expect(screen.getByText('Breach records are the owner’s to keep.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('records a breach and moves it forward with a note', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method ? Promise.resolve(incident) : Promise.resolve({ incidents: [incident] }),
    );
    renderPanel(<IncidentsPanel />);
    expect(await screen.findByText('SAMPLE lost laptop')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Record a breach' }));
    const form = screen.getByRole('form', { name: 'Record a breach' });
    await user.type(within(form).getByLabelText('What happened, in a line'), 'SAMPLE wrong email');
    await user.type(within(form).getByLabelText('Details'), 'SAMPLE: a receipt went to the wrong member.');
    await user.type(within(form).getByLabelText('When you found out'), '2026-12-15T09:30');
    await user.type(within(form).getByLabelText('Kinds of data involved'), 'name, invoice');
    await user.click(within(form).getByRole('button', { name: 'Record it' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/privacy/incidents', expect.objectContaining({ method: 'POST' })));
    const body = api.mock.calls.find(([path, options]) => path === '/admin/privacy/incidents' && options?.method === 'POST')![1].body;
    expect(body).toMatchObject({ title: 'SAMPLE wrong email', dataCategories: ['name', 'invoice'], affectedCount: null });

    await user.click(screen.getByRole('button', { name: 'Open' }));
    const update = screen.getByRole('form', { name: 'Update the record' });
    await user.selectOptions(within(update).getByLabelText('Move to'), 'contained');
    await user.type(within(update).getByLabelText('What was done or decided'), 'SAMPLE: remote wipe confirmed.');
    await user.click(within(update).getByRole('button', { name: 'Add to the record' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/incidents/pin_1', { method: 'PATCH', body: { state: 'contained', note: 'SAMPLE: remote wipe confirmed.' } }),
    );
  });

  it('says when none is recorded', async () => {
    api.mockImplementation(() => Promise.resolve({ incidents: [] }));
    renderPanel(<IncidentsPanel />);
    expect(await screen.findByText('No breaches recorded')).toBeInTheDocument();
  });
});

describe('an open request', () => {
  it('shows the due date, the late flag, or that no timer is set', () => {
    const { rerender } = renderPanel(<RequestTimer row={{ dueAt: '2026-12-20T00:00:00.000Z', overdue: false, timerSet: true }} open />);
    expect(screen.getByText(/^Due /)).toBeInTheDocument();
    rerender(<RequestTimer row={{ dueAt: '2026-12-01T00:00:00.000Z', overdue: true, timerSet: true }} open />);
    expect(screen.getByText(/^Late since /)).toBeInTheDocument();
    rerender(<RequestTimer row={{ dueAt: null, overdue: false, timerSet: false }} open />);
    expect(screen.getByText('No timer set')).toBeInTheDocument();
    rerender(<RequestTimer row={{ dueAt: '2026-12-01T00:00:00.000Z', overdue: true, timerSet: true }} open={false} />);
    expect(screen.queryByText(/Late since/)).not.toBeInTheDocument();
  });

  it('asks how identity was checked before anything is released, then records it', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    api.mockImplementation(() => Promise.resolve({ identityVerifiedAt: '2026-12-15T00:00:00.000Z', method: 'call_back_on_file_number' }));
    renderPanel(
      <RequestS11Actions request={{ id: 'prq_9', kind: 'access', state: 'submitted', artifactId: null, identityConfirmed: false }} onDone={onDone} onError={vi.fn()} />,
    );
    expect(screen.getByText(/nothing is released until you record how you checked who asked/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Build the summary' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('How you checked'), 'call_back_on_file_number');
    await user.type(screen.getByLabelText('What you saw'), 'Called the number on file');
    await user.click(screen.getByRole('button', { name: 'Record the check' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/requests/prq_9/verify-identity', {
        method: 'POST',
        body: { method: 'call_back_on_file_number', note: 'Called the number on file' },
      }),
    );
    expect(onDone).toHaveBeenCalledWith('The identity check is recorded.');
  });

  it('builds the access summary and sends a written answer to a grievance', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    api.mockImplementation(() => Promise.resolve({ artifactId: 'pka_1', checksum: 'abc', state: 'completed' }));
    const { unmount } = renderPanel(
      <RequestS11Actions request={{ id: 'prq_a', kind: 'access', state: 'submitted', artifactId: null, identityConfirmed: true }} onDone={onDone} onError={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: 'Build the summary' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/privacy/requests/prq_a/summary', expect.objectContaining({ method: 'POST' })));
    unmount();

    renderPanel(
      <RequestS11Actions
        request={{ id: 'prq_g', kind: 'grievance', state: 'in_review', artifactId: null, identityConfirmed: true, reason: 'SAMPLE: my photo was on the board.' }}
        onDone={onDone}
        onError={vi.fn()}
      />,
    );
    expect(screen.getByText('SAMPLE: my photo was on the board.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send the answer' })).toBeDisabled();
    await user.type(screen.getByLabelText('Your answer'), 'SAMPLE: removed, and the board now asks first.');
    await user.click(screen.getByRole('button', { name: 'Send the answer' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/requests/prq_g/respond', {
        method: 'POST',
        body: { decision: 'completed', note: 'SAMPLE: removed, and the board now asks first.' },
      }),
    );
  });

  it('offers nothing on a closed request', () => {
    renderPanel(<RequestS11Actions request={{ id: 'prq_c', kind: 'nomination', state: 'completed', artifactId: null, identityConfirmed: true, nomineeName: 'SAMPLE Nominee', nomineeRelationship: 'Sister', nomineeContact: '+910000000000' }} onDone={vi.fn()} onError={vi.fn()} />);
    expect(screen.getByText('SAMPLE Nominee (Sister), reachable at +910000000000')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
