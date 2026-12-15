import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from '../../settings/__tests__/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { MemberPrivacyPanel } from '../MemberPrivacyPanel';

/* S11: a member under 18, the guardian's consent, and health notes that only
   the owner and the member's own trainer read (each read logged). SAMPLE data. */

const adult = { isChild: false, basis: 'dob', minorFlag: false, consent: null };
const childNoGuardian = { isChild: true, basis: 'dob', minorFlag: false, consent: null };
const childWithGuardian = {
  ...childNoGuardian,
  consent: { id: 'gdc_1', guardianName: 'SAMPLE Parent', relationship: 'Mother', method: 'in_person_id', recordedAt: '2026-12-01T00:00:00.000Z' },
};

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});

describe('member privacy panel', () => {
  it('shows an adult with no guardian section', async () => {
    api.mockImplementation(() => Promise.resolve(adult));
    renderPanel(<MemberPrivacyPanel memberId="mem_1" />);
    expect(await screen.findByText('Adult')).toBeInTheDocument();
    expect(screen.queryByText('No parent’s or guardian’s consent is on record.')).not.toBeInTheDocument();
    // The date of birth decides, so the desk mark is not offered.
    expect(screen.queryByRole('button', { name: 'Mark as under 18' })).not.toBeInTheDocument();
  });

  it('records a guardian’s consent for a child, with how the desk checked who they are', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) => Promise.resolve(options?.method ? childWithGuardian : childNoGuardian));
    renderPanel(<MemberPrivacyPanel memberId="mem_2" />);
    expect(await screen.findByText('Under 18')).toBeInTheDocument();
    expect(screen.getByText('No parent’s or guardian’s consent is on record.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Record a guardian’s consent' }));
    await user.type(screen.getByLabelText('Guardian’s name'), 'SAMPLE Parent');
    await user.type(screen.getByLabelText('Relationship'), 'Mother');
    await user.type(screen.getByLabelText('Phone or email'), '+910000000001');
    await user.selectOptions(screen.getByLabelText('How you checked who they are'), 'signed_form');
    await user.type(screen.getByLabelText('What you saw'), 'SAMPLE signed form, filed');
    await user.click(screen.getByRole('button', { name: 'Record the consent' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/members/mem_2/guardian', {
        method: 'POST',
        body: { guardianName: 'SAMPLE Parent', relationship: 'Mother', contact: '+910000000001', method: 'signed_form', note: 'SAMPLE signed form, filed' },
      }),
    );
    expect(await screen.findByText('The guardian’s consent is recorded.')).toBeInTheDocument();
    expect(screen.getByText(/^Consent from SAMPLE Parent \(Mother\)/)).toBeInTheDocument();
  });

  it('withdraws the guardian’s consent and says how many consents went with it', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) =>
      Promise.resolve(options?.method ? { ...childNoGuardian, consentsWithdrawn: ['photos', 'push'] } : childWithGuardian),
    );
    renderPanel(<MemberPrivacyPanel memberId="mem_3" />);
    await user.type(await screen.findByLabelText('Why it is withdrawn'), 'Parent asked at the desk');
    await user.click(screen.getByRole('button', { name: 'Withdraw the guardian’s consent' }));
    expect(await screen.findByText('Saved, and 2 optional consents were switched off.')).toBeInTheDocument();
  });

  it('lets the desk mark a member with no date of birth as under 18', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string, options?: { method?: string }) =>
      Promise.resolve(options?.method ? { isChild: true, basis: 'flag', minorFlag: true, consent: null, consentsWithdrawn: [] } : { ...adult, basis: 'none' }),
    );
    renderPanel(<MemberPrivacyPanel memberId="mem_4" />);
    expect(await screen.findByText('No date of birth on file.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as under 18' })).toBeDisabled();
    await user.type(screen.getByLabelText('Why (kept in the audit log)'), 'Told us at the desk');
    await user.click(screen.getByRole('button', { name: 'Mark as under 18' }));
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('/admin/privacy/members/mem_4/minor', { method: 'PUT', body: { minor: true, note: 'Told us at the desk' } }),
    );
    expect(await screen.findByRole('button', { name: 'Remove the under-18 mark' })).toBeInTheDocument();
  });

  it('shows loading and an error with a retry', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    const first = renderPanel(<MemberPrivacyPanel memberId="mem_5" />);
    expect(screen.getByLabelText('Loading personal-data status…')).toHaveAttribute('aria-busy', 'true');
    first.unmount();
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Down.', requestId: 'r' } })));
    renderPanel(<MemberPrivacyPanel memberId="mem_5" />);
    expect(await screen.findByText('Personal-data status could not be read')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('reads health notes only when asked, and only for those allowed', async () => {
    const user = userEvent.setup();
    api.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/health-notes')
          ? { notes: [{ id: 'hnt_1', kind: 'injury', body: 'SAMPLE: left knee, no deep squats.', createdAt: '2026-12-10T00:00:00.000Z', author: 'member' }] }
          : adult,
      ),
    );
    renderPanel(<MemberPrivacyPanel memberId="mem_6" />);
    await screen.findByText('Adult');
    expect(api).not.toHaveBeenCalledWith('/admin/privacy/members/mem_6/health-notes');
    await user.click(screen.getByRole('button', { name: 'Show health notes' }));
    expect(await screen.findByText('SAMPLE: left knee, no deep squats.')).toBeInTheDocument();
    expect(screen.getByText(/^Written by the member on/)).toBeInTheDocument();
  });

  it('tells a trainer who does not coach the member that the notes are not theirs', async () => {
    const user = userEvent.setup();
    signInAs('trainer');
    api.mockImplementation((path: string) =>
      path.endsWith('/health-notes')
        ? refuse(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'That member was not found.', requestId: 'r' } }))
        : Promise.resolve(adult),
    );
    renderPanel(<MemberPrivacyPanel memberId="mem_7" />);
    await user.click(await screen.findByRole('button', { name: 'Show health notes' }));
    expect(await screen.findByText('Only this member’s own trainer and the owner can read their health notes.')).toBeInTheDocument();
  });

  it('shows no health notes to a role without the permission', async () => {
    signInAs('reception');
    api.mockImplementation(() => Promise.resolve(adult));
    renderPanel(<MemberPrivacyPanel memberId="mem_8" />);
    await screen.findByText('Adult');
    expect(screen.queryByText('Health notes')).not.toBeInTheDocument();
  });
});
