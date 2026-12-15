import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BranchOwnershipView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import Franchise from '../Franchise';

const companyOwned: BranchOwnershipView = {
  branchId: 'br_kor',
  branchName: 'Koramangala Depot',
  timeZone: 'Asia/Kolkata',
  ownershipType: 'company_owned',
  franchisee: null,
  currentRuleId: null,
  hasOpenRule: false,
};
const franchised: BranchOwnershipView = {
  branchId: 'br_hsr',
  branchName: 'HSR Trench',
  timeZone: 'Asia/Kolkata',
  ownershipType: 'franchise',
  franchisee: {
    legalName: 'SAMPLE Trench Fitness LLP',
    gstin: null,
    contactName: 'Sample Contact',
    contactPhone: '+919800000001',
    contactEmail: null,
    updatedAt: '2026-11-01T00:00:00.000Z',
  },
  currentRuleId: null,
  hasOpenRule: false,
};

type Call = { method?: string; body?: unknown };
function serve(items: BranchOwnershipView[] = [companyOwned, franchised], write?: (path: string, call: Call) => Promise<unknown>) {
  api.mockImplementation((path: string, call?: Call) => {
    if (!call?.method && path === '/admin/franchise/branches') return Promise.resolve({ items });
    if (!call?.method && path.endsWith('/royalty-rules')) return Promise.resolve({ branchId: 'br_hsr', noRuleSet: true, items: [] });
    if (call?.method && write) return write(path, call);
    return refuse(new Error(`unexpected ${call?.method ?? 'GET'} ${path}`));
  });
}
const writes = () => api.mock.calls.filter(([, call]) => (call as Call | undefined)?.method);

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Settings → Franchise: states', () => {
  it('tells anyone but the owner that ownership is the owner’s, and reads nothing', () => {
    signInAs('accountant');
    renderPanel(<Franchise />);
    expect(screen.getByText('Owner only')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows neither a table nor an error while loading', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    renderPanel(<Franchise />);
    expect(await screen.findByLabelText('Loading branch ownership…')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('Branch ownership could not be read')).not.toBeInTheDocument();
  });

  it('says the list could not be read, with the request id, and recovers on retry', async () => {
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Store down.', requestId: 'req_f' } })));
    renderPanel(<Franchise />);
    expect(await screen.findByText('Branch ownership could not be read')).toBeInTheDocument();
    expect(screen.getByText('Ref req_f')).toBeInTheDocument();
    serve();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Branch ownership' })).toBeInTheDocument();
  });

  it('says the module is not in the plan rather than showing an error', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } })),
    );
    renderPanel(<Franchise />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
    expect(screen.queryByText('Branch ownership could not be read')).not.toBeInTheDocument();
  });

  it('says there are no branches yet', async () => {
    serve([]);
    renderPanel(<Franchise />);
    expect(await screen.findByText('No branches yet')).toBeInTheDocument();
  });
});

describe('Settings → Franchise: ownership', () => {
  it('lists each branch’s ownership, and says a franchised branch with no rule has none set rather than a zero', async () => {
    serve();
    renderPanel(<Franchise />);
    const table = await screen.findByRole('table', { name: 'Branch ownership' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Koramangala Depot');
    expect(rows[1]).toHaveTextContent('Company-owned');
    expect(rows[2]).toHaveTextContent('SAMPLE Trench Fitness LLP');
    expect(rows[2]).toHaveTextContent('No royalty rule set');
    expect(within(rows[1]!).queryByRole('button', { name: /Royalty rules/ })).not.toBeInTheDocument();
  });

  it('marks a branch franchised with the franchisee’s details, sending only what was typed', async () => {
    const user = userEvent.setup();
    serve(undefined, (_path, call) => Promise.resolve({ ...companyOwned, ownershipType: 'franchise', franchisee: (call.body as { franchisee: unknown }).franchisee }));
    renderPanel(<Franchise />);
    await user.click(await screen.findByRole('button', { name: 'Edit: Koramangala Depot' }));
    await user.selectOptions(screen.getByLabelText('Ownership'), 'franchise');
    const save = screen.getByRole('button', { name: 'Save ownership' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Franchisee legal name'), 'Reef Partners LLP');
    await user.type(screen.getByLabelText('Contact name'), 'Asha');
    await user.type(screen.getByLabelText('Contact phone'), '+919811112222');
    await user.type(screen.getByLabelText('Franchisee GSTIN'), '29abcde1234f1z5');
    await user.click(save);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual([
      '/admin/franchise/branches/br_kor',
      {
        method: 'PUT',
        body: {
          ownershipType: 'franchise',
          franchisee: { legalName: 'Reef Partners LLP', gstin: '29ABCDE1234F1Z5', contactName: 'Asha', contactPhone: '+919811112222', contactEmail: null },
        },
      },
    ]);
    expect(await screen.findByText('Saved the ownership of Koramangala Depot.')).toBeInTheDocument();
  });

  it('shows the server’s GSTIN refusal beside the field', async () => {
    const user = userEvent.setup();
    serve(undefined, () =>
      refuse(
        new ApiError(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Check the franchisee details.',
            requestId: 'req_g',
            fields: [{ path: 'franchisee.gstin', code: 'invalid', message: 'That GSTIN’s check digit is wrong.' }],
          },
        }),
      ),
    );
    renderPanel(<Franchise />);
    await user.click(await screen.findByRole('button', { name: 'Edit: HSR Trench' }));
    await user.type(screen.getByLabelText('Franchisee GSTIN'), '29ABCDE1234F1Z4');
    await user.click(screen.getByRole('button', { name: 'Save ownership' }));
    expect(await screen.findByText('That GSTIN’s check digit is wrong.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Check the franchisee details.');
  });

  it('will not offer company-owned while a royalty rule is open', async () => {
    serve([{ ...franchised, hasOpenRule: true, currentRuleId: 'rrl_1' }]);
    renderPanel(<Franchise />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Edit: HSR Trench' }));
    expect(screen.getByRole('option', { name: 'Company-owned' })).toBeDisabled();
    expect(screen.getByText(/stays franchised until that rule is ended or withdrawn/)).toBeInTheDocument();
  });

  it('opens a franchised branch’s royalty rules', async () => {
    serve();
    renderPanel(<Franchise />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Royalty rules: HSR Trench' }));
    expect(await screen.findByRole('region', { name: 'Royalty rules for HSR Trench' })).toBeInTheDocument();
    expect(await screen.findByText(/owes no royalty until you add a rule/)).toBeInTheDocument();
  });
});
