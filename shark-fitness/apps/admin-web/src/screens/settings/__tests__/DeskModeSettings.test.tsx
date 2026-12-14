import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DeskModeSettingsView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import DeskModeSettings from '../DeskModeSettings';

function view(overrides: Partial<DeskModeSettingsView> = {}): DeskModeSettingsView {
  return {
    offline: { admitOnCachedPass: false, maxCaptureAgeHours: null },
    kiosk: { selfSearch: false, showRefusalReason: false },
    source: { offline: 'default', kiosk: 'default' },
    ...overrides,
  };
}

beforeEach(() => {
  api.mockReset();
});

describe('Settings → Front desk: offline desk and kiosk', () => {
  it('is for settings managers only: another role reads nothing', () => {
    renderPanel(<DeskModeSettings canManage={false} />);
    expect(screen.getByText('Not available for your role')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows that it is loading', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderPanel(<DeskModeSettings canManage />);
    expect(screen.getByLabelText('Loading front desk settings…')).toBeInTheDocument();
  });

  it('starts at the safest choices, marked as Shark defaults', async () => {
    api.mockResolvedValue(view());
    renderPanel(<DeskModeSettings canManage />);
    const admit = await screen.findByRole('checkbox', { name: /Let members in while offline/ });
    expect(admit).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /find themselves by name/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Tell a refused member why/ })).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: /How old an offline attempt may be/ })).toHaveValue('today');
    expect(screen.getByText('Shark default')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save front desk settings' })).toBeDisabled();
  });

  it('saves the owner’s choices', async () => {
    api.mockImplementation((_path: string, options?: { method?: string; body?: unknown }) =>
      options?.method === 'PUT'
        ? Promise.resolve({ ...(options.body as object), source: { offline: 'tenant', kiosk: 'tenant' } })
        : Promise.resolve(view()),
    );
    const user = userEvent.setup();
    renderPanel(<DeskModeSettings canManage />);
    await user.click(await screen.findByRole('checkbox', { name: /Let members in while offline/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: /How old an offline attempt may be/ }), '48');
    await user.click(screen.getByRole('checkbox', { name: /find themselves by name/ }));
    await user.click(screen.getByRole('button', { name: 'Save front desk settings' }));
    expect(api).toHaveBeenCalledWith('/admin/attendance/desk-settings', {
      method: 'PUT',
      body: { offline: { admitOnCachedPass: true, maxCaptureAgeHours: 48 }, kiosk: { selfSearch: true, showRefusalReason: false } },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(screen.getByText('Your setting')).toBeInTheDocument();
  });

  it('says so when a save fails', async () => {
    api.mockImplementation((_path: string, options?: { method?: string }) =>
      options?.method === 'PUT'
        ? refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Bad', requestId: 'r1' } }))
        : Promise.resolve(view()),
    );
    const user = userEvent.setup();
    renderPanel(<DeskModeSettings canManage />);
    await user.click(await screen.findByRole('checkbox', { name: /Tell a refused member why/ }));
    await user.click(screen.getByRole('button', { name: 'Save front desk settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved. Nothing changed.');
  });

  it('offers a retry when the settings cannot be read', async () => {
    api.mockImplementationOnce(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Down', requestId: 'r1' } })));
    api.mockResolvedValue(view());
    const user = userEvent.setup();
    renderPanel(<DeskModeSettings canManage />);
    expect(await screen.findByText('Could not load front desk settings')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByRole('checkbox', { name: /Let members in while offline/ })).toBeInTheDocument();
  });

  it('says access control is not in the plan', async () => {
    api.mockImplementation(() => refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'No', requestId: 'r1' } })));
    renderPanel(<DeskModeSettings canManage />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
