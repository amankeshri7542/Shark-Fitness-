import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DunningSchedule } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import BillingSettings from '../BillingSettings';

function schedule(overrides: Partial<DunningSchedule> = {}): DunningSchedule {
  return {
    offsetsDays: [0, 3, 7, 14],
    source: 'default',
    defaultOffsetsDays: [0, 3, 7, 14],
    maxSteps: 6,
    maxOffsetDays: 60,
    openCases: 2,
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown };
function respond(current: DunningSchedule, write?: (body: unknown) => Promise<unknown>) {
  api.mockImplementation((path: string, options?: Call) => {
    if (path !== '/admin/billing/dunning-schedule') return Promise.reject(new Error(`unexpected ${path}`));
    if (!options?.method) return Promise.resolve(current);
    return write ? write(options.body) : Promise.reject(new Error('unexpected write'));
  });
}

const step = (n: number) => screen.getByLabelText(`Reminder ${n}: days after the failed payment`);
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

beforeEach(() => {
  api.mockReset();
});

describe('Settings → Billing: payment reminders', () => {
  it('is the owner’s: another role reads nothing', () => {
    renderPanel(<BillingSettings canManage={false} />);
    expect(screen.getByText('Only the gym owner can change the reminder schedule.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows the shipped default, and says running cases keep their schedule', async () => {
    respond(schedule());
    renderPanel(<BillingSettings canManage />);
    expect(await screen.findByText('Shark’s default')).toBeInTheDocument();
    expect(step(1)).toHaveValue(0);
    expect(step(4)).toHaveValue(14);
    expect(screen.getByText(/The 2 cases running now keep the schedule they started with/)).toBeInTheDocument();
    // Nothing changed yet: nothing to save.
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeDisabled();
  });

  it('says the schedule could not be read, and recovers on retry', async () => {
    api.mockImplementationOnce(() =>
      refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Policy store unavailable.', requestId: 'req_d' } })),
    );
    renderPanel(<BillingSettings canManage />);
    expect(await screen.findByText('The reminder schedule could not be read')).toBeInTheDocument();
    expect(screen.getByText('Ref req_d')).toBeInTheDocument();
    respond(schedule());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Shark’s default')).toBeInTheDocument();
  });

  it('refuses a schedule out of order or out of range before it is sent', async () => {
    respond(schedule());
    const user = userEvent.setup();
    renderPanel(<BillingSettings canManage />);
    await screen.findByText('Shark’s default');

    await user.clear(step(2));
    await user.type(step(2), '9');
    expect(screen.getByRole('alert')).toHaveTextContent('Each reminder must come on a later day than the one before it.');
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeDisabled();

    await user.clear(step(2));
    await user.type(step(2), '61');
    expect(screen.getByRole('alert')).toHaveTextContent('Use whole days from 0 to 60.');
    expect(writes()).toHaveLength(0);
  });

  it('caps the number of reminders', async () => {
    respond(schedule({ offsetsDays: [0, 1, 2, 3, 4, 5], source: 'tenant' }));
    renderPanel(<BillingSettings canManage />);
    await screen.findByText('Set by the owner');
    expect(screen.getByRole('button', { name: 'Add a reminder' })).toBeDisabled();
  });

  it('keeps at least one reminder', async () => {
    respond(schedule({ offsetsDays: [2], source: 'tenant' }));
    renderPanel(<BillingSettings canManage />);
    await screen.findByText('Set by the owner');
    expect(screen.getByRole('button', { name: 'Remove reminder 1' })).toBeDisabled();
  });

  it('saves the owner’s schedule and says it applies to new cases', async () => {
    let sent: unknown = null;
    respond(schedule(), (body) => {
      sent = body;
      return Promise.resolve(schedule({ offsetsDays: [1, 5, 10], source: 'tenant' }));
    });
    const user = userEvent.setup();
    renderPanel(<BillingSettings canManage />);
    await screen.findByText('Shark’s default');

    await user.click(screen.getByRole('button', { name: 'Remove reminder 4' }));
    await user.clear(step(1));
    await user.type(step(1), '1');
    await user.clear(step(2));
    await user.type(step(2), '5');
    await user.clear(step(3));
    await user.type(step(3), '10');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved. Cases opened from now on follow the new schedule.');
    expect(sent).toEqual({ offsetsDays: [1, 5, 10] });
    expect(writes()[0]![1]).toMatchObject({ method: 'PUT' });
    expect(screen.getByText('Set by the owner')).toBeInTheDocument();
    expect(step(3)).toHaveValue(10);
  });

  it('shows the server’s refusal as written and keeps the draft', async () => {
    respond(schedule(), () =>
      refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Each reminder must come on a later day than the one before it.', requestId: 'req_v' } })),
    );
    const user = userEvent.setup();
    renderPanel(<BillingSettings canManage />);
    await screen.findByText('Shark’s default');
    await user.click(screen.getByRole('button', { name: 'Add a reminder' }));
    expect(screen.getByLabelText('Reminder 5: days after the failed payment')).toHaveValue(15);
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Each reminder must come on a later day'));
    expect(step(5)).toHaveValue(15);
  });

  it('puts the shipped default back in one click', async () => {
    respond(schedule({ offsetsDays: [1, 5], source: 'tenant', openCases: 0 }));
    const user = userEvent.setup();
    renderPanel(<BillingSettings canManage />);
    expect(await screen.findByText('Set by the owner')).toBeInTheDocument();
    expect(screen.getByText(/No case is running now/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use the default (0, 3, 7, 14)' }));
    expect(step(4)).toHaveValue(14);
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeEnabled();
  });
});
