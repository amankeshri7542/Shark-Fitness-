import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import DltFields, { dltBody, type DltValues } from '../DltFields';

const blank: DltValues = { dltEntityId: '', dltTemplateId: '', senderId: '', dltApprovalState: 'draft' };

function Harness({ initial = blank, templateId = 'tpl_1', wordingChanged = false, ready = false }: { initial?: DltValues; templateId?: string | null; wordingChanged?: boolean; ready?: boolean }) {
  const [values, setValues] = useState(initial);
  return <DltFields values={values} onChange={setValues} templateId={templateId} wordingChanged={wordingChanged} ready={ready} />;
}

function renderFields(props: Parameters<typeof Harness>[0] = {}) {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Harness {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
});

describe('Automations → Messages: DLT details of an SMS template', () => {
  it('explains each field and starts as not submitted', () => {
    renderFields();
    expect(screen.getByText(/Shark does not register templates for you/)).toBeInTheDocument();
    expect(screen.getByText(/Six letters for service messages/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Registration' })).toHaveValue('draft');
    expect(screen.getByText('DLT not approved')).toBeInTheDocument();
  });

  it('will not save approved without all three identifiers', async () => {
    const user = userEvent.setup();
    renderFields();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Registration' }), 'approved');
    expect(screen.getByText('Approved needs all three: entity ID, template ID and header.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save DLT details' })).toBeDisabled();
  });

  it('saves the details of the saved wording, header in capitals', async () => {
    api.mockResolvedValue({ template: {} });
    const user = userEvent.setup();
    renderFields();
    await user.type(screen.getByRole('textbox', { name: /Principal entity ID/ }), '1201000000000000001');
    await user.type(screen.getByRole('textbox', { name: /DLT template ID/ }), '1207000000000000001');
    await user.type(screen.getByRole('textbox', { name: /Header/ }), 'smplft');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Registration' }), 'approved');
    await user.click(screen.getByRole('button', { name: 'Save DLT details' }));
    expect(api).toHaveBeenCalledWith('/admin/automations/templates/tpl_1/dlt', {
      method: 'PATCH',
      body: { dltEntityId: '1201000000000000001', dltTemplateId: '1207000000000000001', senderId: 'SMPLFT', dltApprovalState: 'approved' },
    });
    expect(await screen.findByText('DLT details saved. The wording did not change.')).toBeInTheDocument();
  });

  it('shows the server’s refusal', async () => {
    api.mockImplementation(() => refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'The DLT template ID must be digits.', requestId: 'req_v' } })));
    const user = userEvent.setup();
    renderFields();
    await user.click(screen.getByRole('button', { name: 'Save DLT details' }));
    expect(await screen.findByText('The DLT template ID must be digits.')).toBeInTheDocument();
  });

  it('sends changed wording with the new version instead of saving it separately', () => {
    renderFields({ wordingChanged: true });
    expect(screen.getByText(/Changed wording starts as not submitted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save DLT details' })).not.toBeInTheDocument();
  });

  it('sends blank fields as cleared', () => {
    expect(dltBody({ dltEntityId: ' ', dltTemplateId: '12', senderId: 'abcdef', dltApprovalState: 'submitted' })).toEqual({
      dltEntityId: null,
      dltTemplateId: '12',
      senderId: 'ABCDEF',
      dltApprovalState: 'submitted',
    });
  });
});
