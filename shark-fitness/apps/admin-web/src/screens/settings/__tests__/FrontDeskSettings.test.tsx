import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import FrontDeskSettings from '../FrontDeskSettings';

const view = (overrides: Record<string, unknown> = {}) => ({
  guests: { waiverRequired: false, idCheckRequired: false },
  staffClock: { lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } },
  source: { guests: 'default', staffClock: 'default' },
  ...overrides,
});

beforeEach(() => {
  api.mockReset();
});

describe('Settings → guests and staff clock', () => {
  it('says the role cannot change it, and asks the server nothing', () => {
    renderPanel(<FrontDeskSettings canManage={false} />);
    expect(screen.getByText('Only the gym owner can change front desk settings.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a loading state, then the defaults: nothing required, lateness not marked', async () => {
    api.mockResolvedValue(view());
    renderPanel(<FrontDeskSettings canManage />);
    expect(screen.getByLabelText('Loading front desk settings…')).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: /signed waiver/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /check every guest’s ID/ })).not.toBeChecked();
    expect(screen.getByLabelText(/Mark a clock-in late/)).toHaveValue('');
    expect(screen.getAllByText('Shark’s default')).toHaveLength(2);
    expect(screen.getByText(/Clock-in by location is off/)).toBeInTheDocument();
  });

  it('saves the owner’s choices, keeping location clock-in as it was', async () => {
    api.mockImplementation((_path: string, options?: { method?: string; body?: unknown }) =>
      Promise.resolve(options?.method === 'PUT' ? view({ ...(options.body as object), source: { guests: 'tenant', staffClock: 'tenant' } }) : view()),
    );
    renderPanel(<FrontDeskSettings canManage />);
    await userEvent.click(await screen.findByRole('checkbox', { name: /signed waiver/ }));
    await userEvent.type(screen.getByLabelText(/Mark a clock-in late/), '10');
    await userEvent.click(screen.getByRole('button', { name: 'Save front desk settings' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    const put = api.mock.calls.find(([, options]) => options?.method === 'PUT')!;
    expect(put[0]).toBe('/admin/access/settings');
    expect(put[1].body).toEqual({
      guests: { waiverRequired: true, idCheckRequired: false },
      staffClock: { lateAfterMinutes: 10, geofence: { enabled: false, radiusMeters: 0 } },
    });
    expect(screen.getAllByText('Your setting')).toHaveLength(2);
  });

  it('refuses a late rule outside 0 to 240 minutes before asking the server', async () => {
    api.mockResolvedValue(view());
    renderPanel(<FrontDeskSettings canManage />);
    await userEvent.type(await screen.findByLabelText(/Mark a clock-in late/), '999');
    expect(screen.getByText('Enter whole minutes from 0 to 240, or leave it blank.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save front desk settings' })).toBeDisabled();
  });

  it('shows the server’s refusal and keeps the form', async () => {
    api.mockImplementation((_path: string, options?: { method?: string }) =>
      options?.method === 'PUT'
        ? refuse(new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Not allowed.', requestId: 'req_1' } } as never))
        : Promise.resolve(view()),
    );
    renderPanel(<FrontDeskSettings canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save front desk settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed.');
  });

  it('shows an error with a retry, and the plan line when the access module is not included', async () => {
    api.mockReturnValueOnce(refuse(new Error('down')));
    const first = renderPanel(<FrontDeskSettings canManage />);
    expect(await screen.findByText('Could not load front desk settings')).toBeInTheDocument();
    api.mockResolvedValue(view());
    await userEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /signed waiver/ })).toBeInTheDocument());
    first.unmount();

    api.mockReset();
    api.mockReturnValue(
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not in plan.', requestId: 'req_2', details: { module: 'access' } } } as never)),
    );
    renderPanel(<FrontDeskSettings canManage />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
