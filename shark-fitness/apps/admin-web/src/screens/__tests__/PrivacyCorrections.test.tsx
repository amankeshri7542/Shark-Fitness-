import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../lib/api';
import Privacy from '../settings/Privacy';
import { CorrectionDecision } from '../settings/CorrectionDecision';
import { refuse, renderScreen, signInAs } from '../../test/harness';

/* S08: a member's correction request, decided from the privacy queue. */

const request = {
  id: 'dsr_c1',
  kind: 'correction',
  state: 'submitted',
  subjectUserId: 'usr_m1',
  subjectName: 'Asha Rao',
  submittedAt: Date.parse('2026-12-10T05:00:00Z'),
  reviewedAt: null,
  completedAt: null,
  outcomeNote: null,
  artifactId: null,
  onLegalHold: false,
  correctionField: 'emergency_contact',
  correctionValue: 'Ravi Rao, +91 90000 00000',
};
const detail = {
  request,
  legalHold: null,
  retention: { retentionDays: 1095, jurisdiction: null, retainUntil: null, relationshipEndedOn: null, withinRetentionWindow: true, preserved: [] },
  plan: null,
  artifact: null,
};

function answer(overrides: Record<string, unknown> = {}) {
  return (path: string, options?: { method?: string }) => {
    const key = `${options?.method ?? 'GET'} ${path}`;
    if (key in overrides) {
      const value = overrides[key];
      if (typeof value === 'function') return (value as (o: unknown) => unknown)(options);
      return value instanceof Error ? refuse(value) : Promise.resolve(value);
    }
    if (path === '/admin/settings/business') return Promise.resolve({ dataProcessing: null, slug: 'g', plan: 'p', status: 'active' });
    if (path === '/admin/privacy/requests') return Promise.resolve({ requests: [request], deliveryNote: 'Handed over by a person.' });
    if (path === '/admin/privacy/requests/dsr_c1') return Promise.resolve(detail);
    return Promise.resolve({});
  };
}

const queue = [{ path: '/settings', component: () => <Privacy canManage /> }];

beforeEach(() => {
  apiMock.mockReset();
  signInAs('owner');
});

describe('correction requests in the privacy queue', () => {
  it('lists a correction and shows what the member asked for, with no export or erase buttons', async () => {
    apiMock.mockImplementation(answer());
    renderScreen('/settings', queue);
    expect(await screen.findByText('Correct a detail')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('emergency contact')).toBeInTheDocument();
    expect(screen.getByText('Ravi Rao, +91 90000 00000')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Build package|Apply erasure/ })).not.toBeInTheDocument();
  });

  it('needs a note before either decision, then records it', async () => {
    const decide = vi.fn(() => Promise.resolve({ state: 'completed' }));
    apiMock.mockImplementation(answer({ 'POST /admin/privacy/requests/dsr_c1/correction': decide }));
    renderScreen('/settings', queue);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const corrected = await screen.findByRole('button', { name: 'Mark as corrected' });
    expect(corrected).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuse' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Note to the member'), 'abc');
    expect(corrected).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Note to the member'), 'd updated');
    await userEvent.click(corrected);
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', body: { decision: 'corrected', note: 'abcd updated' } })),
    );
    expect(await screen.findByText('Decision recorded.')).toBeInTheDocument();
  });

  it('a refusal from the server is shown, not swallowed', async () => {
    const conflict = new ApiError(409, { error: { code: 'CONFLICT', message: 'This request was already decided.', requestId: 'r' } });
    apiMock.mockImplementation(answer({ 'POST /admin/privacy/requests/dsr_c1/correction': conflict }));
    renderScreen('/settings', queue);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Note to the member'), 'Not ours to change');
    await userEvent.click(screen.getByRole('button', { name: 'Refuse' }));
    expect(await screen.findByText('This request was already decided.')).toBeInTheDocument();
  });

  it('staff without settings.manage see no queue at all', async () => {
    apiMock.mockImplementation(answer());
    renderScreen('/settings', [{ path: '/settings', component: () => <Privacy canManage={false} /> }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Correct a detail')).not.toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

describe('CorrectionDecision', () => {
  it('a closed request shows no decision buttons, and an erased value says so', async () => {
    renderScreen('/c', [
      {
        path: '/c',
        component: () => <CorrectionDecision requestId="dsr_x" field="name" value={null} open={false} onDone={() => undefined} onError={() => undefined} />,
      },
    ]);
    expect(await screen.findByText('This request is closed.')).toBeInTheDocument();
    expect(screen.getByText('Removed when the account was erased.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refuse' })).not.toBeInTheDocument();
  });
});
