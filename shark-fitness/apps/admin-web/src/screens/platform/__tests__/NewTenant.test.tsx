import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CreateTenantInput, CreateTenantResult, TenantDetail } from '@shark/contracts';
import { SELLABLE_MODULES } from '@shark/domain';
import { csrf } from '../../../lib/api';
import { StepUpDialog } from '../../../ui/SessionGuard';
import { renderPanel } from '../../store/__tests__/harness';
import NewTenantDialog, { ownerActivationLink, suggestSlug } from '../NewTenant';
import Tenants from '../Tenants';

/* Opening a new gym from the platform console (S03), against the real api()
   with a scripted fetch: the step-up re-check and the one-time activation
   link are about what crosses the wire. POST /v1/platform/tenants answers 201
   {tenant, activation} (routes/platform.ts); 409 when the slug is taken. */

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let respond: (call: Call) => Response;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const NOW = new Date('2026-12-14T06:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  calls = [];
  csrf.set('csrf-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call = { url: url.replace(/^.*\/v1/, ''), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) : undefined };
      calls.push(call);
      return respond(call);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  csrf.clear();
});

const created: CreateTenantResult = {
  tenant: { id: 'ten_tide', slug: 'tide-fitness', displayName: 'Tide Fitness' } as TenantDetail,
  activation: {
    activationId: 'otp_1',
    token: 'synthetic-token',
    expiresAt: '2026-12-15T06:00:00.000Z',
    tenantSlug: 'tide-fitness',
    email: 'owner@tide.test',
  },
};

const creates = () => calls.filter((call) => call.url === '/platform/tenants' && call.method === 'POST');

/** Everything the server needs, typed the way an operator would. */
function fill(over: Partial<Record<string, string>> = {}) {
  const values: Record<string, string> = {
    'Name members see': 'Tide Fitness',
    'Legal name': 'Tide Fitness Private Limited',
    'Owner’s name': 'Meera Rao',
    'Owner’s email': 'owner@tide.test',
    'Branch name': 'Indiranagar',
    Address: '12 100 Feet Road',
    City: 'Bengaluru',
    Capacity: '80',
    'Opens at': '06:00',
    'Closes at': '22:00',
    'Why this gym is being opened': 'Signed order form, ticket SAL-204',
    ...over,
  };
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

function openDialog() {
  const onClose = vi.fn();
  renderPanel(
    <>
      <NewTenantDialog onClose={onClose} />
      <StepUpDialog />
    </>,
  );
  return { onClose, dialog: screen.getByRole('dialog', { name: 'Open a new gym' }) };
}

describe('New gym', () => {
  it('opens a gym with every module ticked and shows the owner’s link once', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    respond = () => json(201, created);
    const { dialog, onClose } = openDialog();

    fill();
    // Web address names follow the names until somebody types their own.
    expect(screen.getByLabelText('Web address name')).toHaveValue('tide-fitness');
    expect(screen.getByLabelText('Branch code')).toHaveValue('indiranagar');
    expect(screen.getByLabelText('Time zone')).toHaveValue('Asia/Kolkata');
    for (const box of within(dialog).getAllByRole('checkbox')) expect(box).toBeChecked();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    fireEvent.change(screen.getByLabelText('Staff seats limit'), { target: { value: '20' } });
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    const link = await screen.findByLabelText('Owner’s activation link');
    expect(link).toHaveValue(`${window.location.origin}/admin/sign-in#activationId=otp_1&activationToken=synthetic-token&gym=tide-fitness`);
    expect(screen.getByText('Tide Fitness is open.')).toBeInTheDocument();
    expect(screen.getByText(/This link is shown once\./)).toBeInTheDocument();
    expect(screen.getByText('For owner@tide.test. Expires 15 Dec 2026, 11:30.')).toBeInTheDocument();

    const [create] = creates();
    const body = create!.body as CreateTenantInput;
    expect(body).toEqual({
      slug: 'tide-fitness',
      legalName: 'Tide Fitness Private Limited',
      displayName: 'Tide Fitness',
      timezone: 'Asia/Kolkata',
      owner: { name: 'Meera Rao', email: 'owner@tide.test' },
      branch: { name: 'Indiranagar', slug: 'indiranagar', addressLine: '12 100 Feet Road', city: 'Bengaluru', capacity: 80, opensAt: '06:00', closesAt: '22:00' },
      status: 'active',
      licences: SELLABLE_MODULES.map((module) => ({ module, status: 'active', trialEndsAt: null, expiresAt: null })),
      limits: { staffSeats: 20 },
      reason: 'Signed order form, ticket SAL-204',
    });

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith((link as HTMLInputElement).value);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('forgets the link once the dialog is closed', async () => {
    const user = userEvent.setup();
    respond = (call) => {
      if (call.url === '/platform/tenants' && call.method === 'GET') return json(200, { items: [] });
      if (call.url === '/platform/tenants' && call.method === 'POST') return json(201, created);
      throw new Error(`unexpected ${call.method} ${call.url}`);
    };
    renderPanel(<Tenants canAdminister />);
    await user.click(await screen.findByRole('button', { name: 'New gym' }));
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    expect(await screen.findByLabelText('Owner’s activation link')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: 'New gym' }));
    expect(screen.getByRole('dialog', { name: 'Open a new gym' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Owner’s activation link')).toBeNull();
    expect(screen.queryByText(/synthetic-token/)).toBeNull();
    expect(screen.getByLabelText('Name members see')).toHaveValue('');
  });

  it('puts every module on the same trial, and will not send a trial without its end', async () => {
    const user = userEvent.setup();
    respond = () => json(201, created);
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'trial');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    expect(screen.getByLabelText('Trial ends on')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('A trial needs the day it ends.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Some fields need attention before the gym can be opened.');
    expect(creates()).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Trial ends on'), { target: { value: '2027-01-13' } });
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    await screen.findByLabelText('Owner’s activation link');
    const body = creates()[0]!.body as CreateTenantInput;
    expect(body.status).toBe('trial');
    const ends = body.licences[0]!.trialEndsAt!;
    expect(new Date(ends).getDate()).toBe(13);
    expect(body.licences.every((l) => l.status === 'trial' && l.trialEndsAt === ends)).toBe(true);
  });

  it('warns about a module left without what it needs, and sends nothing', async () => {
    const user = userEvent.setup();
    respond = () => json(201, created);
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('checkbox', { name: 'Classes' }));
    expect(screen.getByText('Personal training needs Classes to work.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    expect(creates()).toHaveLength(0);

    await user.click(screen.getByRole('checkbox', { name: /Personal training/ }));
    expect(screen.queryByText('Personal training needs Classes to work.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    await screen.findByLabelText('Owner’s activation link');
    const modules = (creates()[0]!.body as CreateTenantInput).licences.map((l) => l.module);
    expect(modules).not.toContain('classes');
    expect(modules).not.toContain('pt');
    expect(modules).toHaveLength(SELLABLE_MODULES.length - 2);
  });

  it('says a taken web address name on that field and keeps everything typed', async () => {
    const user = userEvent.setup();
    respond = () => json(409, { error: { code: 'CONFLICT', message: 'Another gym already uses that web address name.', requestId: 'req_1' } });
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    const slug = screen.getByLabelText('Web address name');
    expect(await screen.findByText('Another gym already uses that web address name.')).toBeInTheDocument();
    expect(slug).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Legal name')).toHaveValue('Tide Fitness Private Limited');
    expect(screen.queryByLabelText('Owner’s activation link')).toBeNull();

    // Typing a new name clears the server's word on the old one.
    fireEvent.change(slug, { target: { value: 'tide-fitness-hsr' } });
    expect(slug).not.toHaveAttribute('aria-invalid');
  });

  it('shows a refusal under the field it names, or plainly when it names none', async () => {
    const user = userEvent.setup();
    respond = () =>
      json(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Check the owner’s email.',
          requestId: 'req_2',
          fields: [{ path: 'owner.email', code: 'invalid_string', message: 'Invalid email' }],
        },
      });
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    expect(await screen.findByText('Invalid email')).toBeInTheDocument();
    expect(screen.getByLabelText('Owner’s email')).toHaveAttribute('aria-invalid', 'true');

    respond = () => json(422, { error: { code: 'VALIDATION_FAILED', message: 'Use an IANA time zone, such as Asia/Kolkata.', requestId: 'req_3' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'India/Bangalore' } });
    await user.click(screen.getByRole('button', { name: 'Open gym' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use an IANA time zone, such as Asia/Kolkata.');
  });

  it('asks for a fresh sign-in, then sends the same request once more', async () => {
    const user = userEvent.setup();
    let asked = false;
    respond = (call) => {
      if (call.url === '/auth/step-up') return json(200, { ok: true });
      if (!asked) {
        asked = true;
        return json(401, { error: { code: 'STEP_UP_REQUIRED', message: 'For your security, confirm it’s you before doing this.', requestId: 'r1', details: { mfa: true, action: 'platform.tenant.create' } } });
      }
      return json(201, created);
    };
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    const check = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    fireEvent.change(within(check).getByLabelText('Password'), { target: { value: 'operator-password' } });
    fireEvent.change(within(check).getByLabelText('Authenticator code'), { target: { value: '123456' } });
    await user.click(within(check).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByLabelText('Owner’s activation link')).toBeInTheDocument();
    const [first, second] = creates();
    expect(creates()).toHaveLength(2);
    expect(second!.body).toEqual(first!.body);
    expect(calls.find((call) => call.url === '/auth/step-up')!.body).toEqual({ password: 'operator-password', code: '123456' });
  });

  it('says nothing was created when the fresh sign-in is dismissed', async () => {
    const user = userEvent.setup();
    respond = () =>
      json(401, { error: { code: 'STEP_UP_REQUIRED', message: 'For your security, confirm it’s you before doing this.', requestId: 'r1', details: { mfa: false, action: 'platform.tenant.create' } } });
    openDialog();
    fill();
    await user.selectOptions(screen.getByLabelText('Start as'), 'active');
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    const check = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    await user.click(within(check).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Opening a gym needs you to confirm it’s you. Nothing was created');
    expect(creates()).toHaveLength(1);
    expect(screen.queryByLabelText('Owner’s activation link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open gym' })).toBeEnabled();
  });

  it('checks the form before sending anything', async () => {
    const user = userEvent.setup();
    respond = () => json(201, created);
    openDialog();
    fill({ 'Owner’s email': 'meera', Capacity: 'lots', 'Opens at': '23:00', 'Closes at': '06:00', 'Why this gym is being opened': '' });
    fireEvent.change(screen.getByLabelText('Web address name'), { target: { value: 'Tide Fitness' } });
    fireEvent.change(screen.getByLabelText('Branches limit'), { target: { value: '0' } });
    await user.click(screen.getByRole('button', { name: 'Open gym' }));

    expect(screen.getByText('Use 2 to 64 lowercase letters, numbers and single hyphens.')).toBeInTheDocument();
    expect(screen.getByText('Enter an email address.')).toBeInTheDocument();
    expect(screen.getByText('Use a whole number from 1 to 10,000.')).toBeInTheDocument();
    expect(screen.getByText('Close after it opens. For a site open past midnight, close at 24:00.')).toBeInTheDocument();
    expect(screen.getByText('Use a whole number from 1 to 1,000, or leave it blank.')).toBeInTheDocument();
    expect(screen.getByText('Say why in a few words.')).toBeInTheDocument();
    expect(screen.getAllByText('Required.')).toHaveLength(1); // "Start as"
    expect(creates()).toHaveLength(0);
  });
});

describe('new gym helpers', () => {
  it('suggests a web address name a gym can use', () => {
    expect(suggestSlug('  Tide Fitness — HSR Layout! ', 64)).toBe('tide-fitness-hsr-layout');
    expect(suggestSlug('Café Fit', 64)).toBe('cafe-fit');
    expect(suggestSlug('a'.repeat(70), 64)).toHaveLength(64);
  });

  it('builds the owner link like every other staff activation link', () => {
    expect(ownerActivationLink(created.activation, 'https://console.example')).toBe(
      'https://console.example/admin/sign-in#activationId=otp_1&activationToken=synthetic-token&gym=tide-fitness',
    );
  });
});
