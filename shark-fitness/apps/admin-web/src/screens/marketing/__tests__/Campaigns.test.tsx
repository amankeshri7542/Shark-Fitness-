import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { refuse, setOnline, signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import Campaigns, { type CampaignList, type CampaignPreview, type CampaignRow } from '../Campaigns';

function renderPanel() {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Campaigns />
    </QueryClientProvider>,
  );
}

const template = { id: 'tpl_1', code: 'trial.offer', channel: 'sms' as const, version: 2, body: 'Hi {{firstName}}, come back.', dltReady: false };

function row(overrides: Partial<CampaignRow> = {}): CampaignRow {
  return {
    id: 'cmp_1',
    name: 'Spring trial follow-up',
    code: 'spring-trial',
    channel: 'sms',
    purpose: 'promotional',
    title: 'Come back',
    templateId: template.id,
    template: { id: template.id, code: template.code, version: 2, body: template.body, dltReady: false },
    audienceKind: 'leads',
    audience: { kind: 'leads', stages: ['new'] },
    branchIds: ['br_kor'],
    state: 'draft',
    scheduledAt: null,
    recipientCount: 12,
    excludedCount: 3,
    estimatedCostMinor: 0,
    approvalRequired: false,
    approved: false,
    lastDryRunAt: null,
    sentAt: null,
    createdRelative: '2 days ago',
    ...overrides,
  };
}

function preview(overrides: Partial<CampaignPreview> = {}): CampaignPreview {
  return {
    channel: 'sms',
    label: 'SMS',
    audienceSize: 7,
    recipients: 2,
    heldForQuietHours: 0,
    excluded: { no_consent: 1, opted_out: 1, converted: 1, duplicate: 1, no_destination: 1 },
    excludedTotal: 5,
    ratePerMessageMinor: 0,
    estimatedCostMinor: 0,
    approvalThreshold: 200,
    approvalRequired: false,
    approvedFor: null,
    dlt: { required: false, ready: false },
    smsQuota: { limit: null, used: 0, pending: 0, remaining: null, enough: true },
    ...overrides,
  };
}

function list(overrides: Partial<CampaignList> = {}): CampaignList {
  return {
    items: [row()],
    templates: [template],
    approvalThreshold: 200,
    channels: [{ channel: 'sms', label: 'SMS', available: true } as CampaignList['channels'][number]],
    settings: { requireDltForSms: false },
    ...overrides,
  };
}

const settings = { settings: { requireDltForSms: false }, smsQuota: { limit: 2000, used: 40, pending: 2 } };

type Handler = (path: string, options?: { method?: string; body?: unknown }) => Promise<unknown> | undefined;
function serve(extra: Handler = () => undefined, data: CampaignList = list(), detail: { campaign: CampaignRow; preview: CampaignPreview | null; report: null } = { campaign: row(), preview: preview(), report: null }) {
  api.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    const handled = extra(path, options);
    if (handled) return handled;
    if (path === '/admin/campaigns/settings') return Promise.resolve(settings);
    if (path === '/admin/campaigns') return Promise.resolve(data);
    if (path === '/admin/campaigns/cmp_1') return Promise.resolve(detail);
    return refuse(new Error(`unexpected ${path}`));
  });
}

const refusal = (code: string, details: Record<string, unknown> = {}) =>
  refuse(new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_r', details: { code, ...details } } }));

beforeEach(() => {
  api.mockReset();
  setOnline(true);
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Marketing → Campaigns', () => {
  it('needs broadcast.send: reception reads nothing', () => {
    signInAs('reception');
    renderPanel();
    expect(screen.getByText(/Campaigns/)).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows that it is loading', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderPanel();
    expect(screen.getByLabelText('Loading campaigns…')).toBeInTheDocument();
  });

  it('says when messaging is not in the plan', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'messaging' } } })),
    );
    renderPanel();
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('says it could not load, and offers a retry', async () => {
    serve((path) => (path === '/admin/campaigns' ? refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Something broke.', requestId: 'req_x' } })) : undefined));
    renderPanel();
    expect(await screen.findByText('Could not load campaigns')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again|Retry/ })).toBeInTheDocument();
  });

  it('starts empty, and says where templates come from', async () => {
    serve(undefined, list({ items: [] }));
    renderPanel();
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument();
  });

  it('lists campaigns with their reach, and the month’s SMS allowance', async () => {
    serve();
    renderPanel();
    const item = (await screen.findByText('Spring trial follow-up')).closest('button')!;
    expect(within(item).getByText('12 people')).toBeInTheDocument();
    expect(within(item).getByText('Draft')).toBeInTheDocument();
    expect(await screen.findByText('SMS this month: 40 sent and 2 waiting, of 2000.')).toBeInTheDocument();
  });

  it('lets the owner turn the DLT rule on; a manager only reads it', async () => {
    serve((path, options) => (path === '/admin/campaigns/settings' && options?.method === 'PUT' ? Promise.resolve(settings) : undefined));
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(await screen.findByRole('checkbox', { name: /approved DLT registration/ }));
    expect(api).toHaveBeenCalledWith('/admin/campaigns/settings', { method: 'PUT', body: { requireDltForSms: true } });
    unmount();

    signInAs('branch_manager');
    renderPanel();
    expect(await screen.findByText('SMS does not need a DLT template here.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /approved DLT registration/ })).not.toBeInTheDocument();
  });

  it('checks who a new campaign reaches and why people are left out', async () => {
    serve((path) =>
      path === '/admin/campaigns/preview'
        ? Promise.resolve(preview({ dlt: { required: true, ready: false }, smsQuota: { limit: 10, used: 9, pending: 0, remaining: 1, enough: false } }))
        : undefined,
    );
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: 'New campaign' }));
    await user.type(screen.getByRole('textbox', { name: 'Name (staff only)' }), 'Spring trial');
    await user.type(screen.getByRole('textbox', { name: /Campaign code/ }), 'Spring-Trial');
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Come back');
    await user.click(screen.getByRole('button', { name: 'Check who it reaches' }));

    const panel = await screen.findByRole('region', { name: 'Who it reaches' });
    expect(within(panel).getByText('2 of 7 will get it by SMS.')).toBeInTheDocument();
    expect(within(panel).getByText('1 left out: have not agreed to marketing on this channel')).toBeInTheDocument();
    expect(within(panel).getByText('1 left out: have already joined as members')).toBeInTheDocument();
    expect(within(panel).getByText(/requires an approved DLT template/)).toBeInTheDocument();
    expect(within(panel).getByText('Not enough SMS left this month: 1 left, 2 needed.')).toBeInTheDocument();
    const body = api.mock.calls.find(([p]) => p === '/admin/campaigns/preview')![1].body;
    expect(body).toMatchObject({ code: 'spring-trial', channel: 'sms', purpose: 'promotional', templateId: 'tpl_1', audience: { kind: 'leads', stages: ['new', 'contacted'] } });
  });

  it('explains a send refused for DLT or for the SMS allowance', async () => {
    let refusals = [refusal('DLT_TEMPLATE_REQUIRED'), refusal('SMS_QUOTA_EXCEEDED', { needed: 2, remaining: 1 })];
    serve((path) => (path === '/admin/campaigns/cmp_1/send' ? refusals.shift() : undefined));
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByText('Spring trial follow-up'));
    await user.click(await screen.findByRole('button', { name: 'Send' }));
    expect(screen.getByText(/2 people get “Come back” by SMS/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText(/Not sent: your gym requires an approved DLT template/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText('Not sent: it needs 2 SMS and 1 are left this month.')).toBeInTheDocument();
    refusals = [];
  });

  it('asks an owner to approve a large campaign; a manager waits for one', async () => {
    const big = row({ approvalRequired: true });
    const detail = { campaign: big, preview: preview({ approvalRequired: true, approvalThreshold: 1 }), report: null };
    serve((path) => (path === '/admin/campaigns/cmp_1/approve' ? Promise.resolve({}) : undefined), list({ items: [big] }), detail);
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(await screen.findByText('Spring trial follow-up'));
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(api).toHaveBeenCalledWith('/admin/campaigns/cmp_1/approve', { method: 'POST', body: {} });
    unmount();

    signInAs('branch_manager');
    renderPanel();
    await user.click(await screen.findByText('Spring trial follow-up'));
    expect(await screen.findByText(/Waiting for an owner to approve it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('sends nothing while offline', async () => {
    setOnline(false);
    serve();
    renderPanel();
    expect(await screen.findByText(/Offline. Nothing can be checked or sent/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New campaign' })).toBeDisabled();
  });
});
