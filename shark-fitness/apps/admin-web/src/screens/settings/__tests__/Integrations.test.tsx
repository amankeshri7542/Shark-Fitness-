import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ApiKey, WebhookDelivery, WebhookEndpoint } from '@shark/contracts';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));
vi.mock('../../../lib/store', () => ({
  useBranchTimeZone: () => 'Asia/Kolkata',
  useAdmin: (select: (state: { branches: Array<{ id: string; name: string }> }) => unknown) =>
    select({ branches: [{ id: 'br_hsr', name: 'HSR Layout' }, { id: 'br_kor', name: 'Koramangala Depot' }] }),
}));

import { ApiError } from '../../../lib/api';
import Integrations from '../Integrations';

const endpoint = (overrides: Partial<WebhookEndpoint> = {}): WebhookEndpoint => ({
  id: 'whe_1', url: 'https://crm.example.com/hooks/shark', description: 'CRM sync', events: ['lead.created', 'member.created'], state: 'active',
  disabledReason: null, disabledAt: null, consecutiveFailures: 0, secretHint: 'a1b2', previousSecretExpiresAt: null,
  createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z', lastDelivery: { at: '2026-11-25T04:00:00.000Z', ok: true, statusCode: 200 }, ...overrides,
});
const delivery = (overrides: Partial<WebhookDelivery> = {}): WebhookDelivery => ({
  id: 'whd_1', endpointId: 'whe_1', eventId: 'evt_1', eventType: 'lead.created', state: 'failed', attempts: 7, nextAttemptAt: null,
  createdAt: '2026-11-24T00:00:00.000Z', completedAt: '2026-11-24T20:00:00.000Z', replayOf: null, test: false, lastStatusCode: 500, lastError: 'The receiver answered 500.',
  log: [{ attempt: 1, at: '2026-11-24T00:00:00.000Z', statusCode: 500, ok: false, latencyMs: 120, error: 'The receiver answered 500.', responseExcerpt: 'boom' }], ...overrides,
});

beforeEach(() => {
  api.mockReset();
});

it('is closed to roles with neither permission', () => {
  renderPanel(<Integrations canManage={false} canManageKeys={false} />);
  expect(screen.getByText('Not available to your role')).toBeInTheDocument();
});

it('starts empty, adds an endpoint and shows its secret once', async () => {
  const items: WebhookEndpoint[] = [];
  api.mockImplementation(async (path: string, options?: { method?: string; body?: Record<string, unknown> }) => {
    if (path === '/admin/integrations/webhooks' && !options?.method) return { items };
    if (path === '/admin/integrations/webhooks' && options?.method === 'POST') {
      items.push(endpoint({ url: String(options.body?.url) }));
      return { endpoint: items[0], secret: 'whsec_brandnewsecretvalue' };
    }
    throw new Error(path);
  });
  renderPanel(<Integrations canManage canManageKeys={false} />);
  expect(await screen.findByText('No endpoints yet')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Add endpoint' })[0]!);
  const dialog = screen.getByRole('dialog', { name: 'Add endpoint' });
  const submit = within(dialog).getByRole('button', { name: 'Add endpoint' });
  expect(submit).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Endpoint URL'), { target: { value: 'https://crm.example.com/hooks/shark' } });
  fireEvent.click(within(dialog).getByLabelText(/Lead created/));
  fireEvent.click(within(dialog).getByLabelText(/Payment received/));
  fireEvent.click(submit);
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/admin/integrations/webhooks', {
      method: 'POST',
      body: { url: 'https://crm.example.com/hooks/shark', description: '', events: ['lead.created', 'payment.succeeded'] },
    }),
  );
  expect(await screen.findByTestId('webhook-secret')).toHaveTextContent('whsec_brandnewsecretvalue');
  expect(screen.getByText(/Copy it now/)).toBeInTheDocument();
});

it('shows a refused URL in the form', async () => {
  api.mockImplementation(async (_path: string, options?: { method?: string }) => {
    if (!options?.method) return { items: [] };
    throw new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Refused', requestId: 'r', fields: [{ path: 'url', code: 'unsafe_url', message: 'That address points at a private, link-local or reserved address, which webhooks may not reach.' }] } });
  });
  renderPanel(<Integrations canManage canManageKeys={false} />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Add endpoint' }))[0]!);
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Endpoint URL'), { target: { value: 'https://10.0.0.1/hook' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Select all' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add endpoint' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('private, link-local or reserved');
});

it('says plainly when the product turned an endpoint off, and lists, logs and replays deliveries', async () => {
  api.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path === '/admin/integrations/webhooks') return { items: [endpoint({ state: 'disabled', disabledReason: 'Disabled after 15 failed deliveries in a row. Fix the receiver, then turn the endpoint back on.' })] };
    if (path === '/admin/integrations/webhooks/whe_1/deliveries') return { items: [delivery()] };
    if (path === '/admin/integrations/webhooks/deliveries/whd_1/replay' && options?.method === 'POST') return { delivery: delivery({ id: 'whd_2', state: 'succeeded' }) };
    if (path === '/admin/integrations/webhooks/whe_1' && options?.method === 'PATCH') return { endpoint: endpoint() };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage canManageKeys={false} />);
  expect(await screen.findByText('Turned off')).toBeInTheDocument();
  expect(screen.getByText(/15 failed deliveries in a row/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send test event' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Deliveries' }));
  const table = await screen.findByRole('table', { name: 'Recent deliveries' });
  expect(within(table).getByText('Gave up')).toBeInTheDocument();
  fireEvent.click(within(table).getByRole('button', { name: 'Log' }));
  expect(screen.getByRole('list', { name: 'Attempts' })).toHaveTextContent('#1');
  fireEvent.click(within(table).getByRole('button', { name: 'Replay' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/integrations/webhooks/deliveries/whd_1/replay', { method: 'POST' }));

  fireEvent.click(screen.getByRole('button', { name: 'Turn back on' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/integrations/webhooks/whe_1', { method: 'PATCH', body: { state: 'active' } }));
});

it('reports a test send result', async () => {
  api.mockImplementation(async (path: string) => {
    if (path === '/admin/integrations/webhooks') return { items: [endpoint()] };
    if (path === '/admin/integrations/webhooks/whe_1/test') return { delivery: delivery({ test: true, eventType: 'webhook.test', log: [{ attempt: 1, at: '2026-11-25T04:00:00.000Z', statusCode: 204, ok: true, latencyMs: 85, error: null, responseExcerpt: null }] }) };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage canManageKeys={false} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Send test event' }));
  expect(await screen.findByText('Test delivered with 204 in 85 ms.')).toBeInTheDocument();
});

it('shows a load failure', async () => {
  api.mockRejectedValue(new Error('down'));
  renderPanel(<Integrations canManage canManageKeys={false} />);
  expect(await screen.findByText('Could not load the webhooks')).toBeInTheDocument();
});

/* — API keys (S09) ——————————————————————————————————————————————————— */

const SCOPES = ['members:read', 'contacts:read', 'memberships:read', 'attendance:read', 'classes:read', 'billing:read', 'leads:read', 'leads:write'];
const apiKey = (overrides: Partial<ApiKey> = {}): ApiKey => ({
  id: 'apk_1', name: 'CRM sync', prefix: 'shk_test_SAMPLE1', scopes: ['members:read', 'leads:write'], branchId: 'br_kor', state: 'active',
  createdAt: '2026-12-01T04:00:00.000Z', createdByName: 'Aman Owner', expiresAt: null, revokedAt: null,
  lastUsedAt: '2026-12-10T05:30:00.000Z', lastUsedIp: '203.0.113.9', previousKeyValidUntil: null, ...overrides,
});
const SAMPLE_SECRET = 'shk_test_SAMPLEsampleSAMPLEsampleSAMPLEsample00';

function keysOnly(handler: (path: string, options?: { method?: string; body?: Record<string, unknown> }) => unknown) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: Record<string, unknown> }) => handler(path, options));
}

it('hides API keys from a role without integrations.manage while webhooks still work', async () => {
  keysOnly((path) => {
    if (path === '/admin/integrations/webhooks') return { items: [] };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage canManageKeys={false} />);
  expect(screen.getByText('Only the owner can create, rotate or revoke API keys.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
  expect(await screen.findByText('No endpoints yet')).toBeInTheDocument();
  expect(api).not.toHaveBeenCalledWith('/admin/integrations/api-keys');
});

it('shows loading, then the empty state that says the API is off until a key exists', async () => {
  let release: (value: unknown) => void = () => undefined;
  keysOnly((path) => {
    if (path === '/admin/integrations/api-keys') return new Promise((resolve) => (release = resolve));
    throw new Error(path);
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  expect(screen.getByLabelText('Loading API keys…')).toHaveAttribute('aria-busy', 'true');
  release({ items: [], scopes: SCOPES });
  expect(await screen.findByText('No API keys')).toBeInTheDocument();
  expect(screen.getByText(/The API is off until you create a key/)).toBeInTheDocument();
  expect(screen.getByText('Webhooks need the Settings permission. An owner or regional manager can set them up.')).toBeInTheDocument();
});

it('shows a load failure for API keys with a retry', async () => {
  keysOnly(() => {
    throw new ApiError(500, { error: { code: 'INTERNAL', message: 'Something broke on our side.', requestId: 'req_k1' } });
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  expect(await screen.findByText('Could not load the API keys')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});

it('says the module is not included when integrations is not licensed', async () => {
  keysOnly(() => {
    throw new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed', requestId: 'req_l1' } });
  });
  renderPanel(<Integrations canManage canManageKeys />);
  expect(await screen.findByRole('status')).toHaveTextContent(/Integrations/);
  expect(screen.queryByRole('button', { name: 'Create API key' })).not.toBeInTheDocument();
});

it('lists keys with prefix, scopes, branch and last use, never a secret', async () => {
  keysOnly((path) => {
    if (path === '/admin/integrations/api-keys') return { items: [apiKey(), apiKey({ id: 'apk_2', name: 'Old export', state: 'revoked', branchId: null, lastUsedAt: null, lastUsedIp: null })], scopes: SCOPES };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  const table = await screen.findByRole('table', { name: 'API keys' });
  expect(within(table).getAllByText('shk_test_SAMPLE1…')).toHaveLength(2);
  expect(within(table).getAllByText('Read members, Add leads')).toHaveLength(2);
  expect(within(table).getByText('Koramangala Depot')).toBeInTheDocument();
  expect(within(table).getByText('All branches')).toBeInTheDocument();
  expect(within(table).getByText(/from 203\.0\.113\.9/)).toBeInTheDocument();
  expect(within(table).getByText('Never')).toBeInTheDocument();
  expect(within(table).getByText('Revoked')).toBeInTheDocument();
  expect(within(table).getAllByRole('button', { name: /^Revoke/ })).toHaveLength(1);
  expect(table.textContent).not.toMatch(/shk_test_[A-Za-z0-9]{40}/);
});

it('creates a key with scopes and a branch, and shows the secret once with copy', async () => {
  const items: ApiKey[] = [];
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  keysOnly((path, options) => {
    if (path === '/admin/integrations/api-keys' && !options?.method) return { items, scopes: SCOPES };
    if (path === '/admin/integrations/api-keys' && options?.method === 'POST') {
      items.push(apiKey({ name: String(options.body?.name) }));
      return { key: items[0], secret: SAMPLE_SECRET };
    }
    throw new Error(path);
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Create API key' }))[0]!);
  const dialog = screen.getByRole('dialog', { name: 'Create API key' });
  const submit = within(dialog).getByRole('button', { name: 'Create key' });
  expect(submit).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'CRM sync' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Add leads/ }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Read members(?!hip)/ }));
  fireEvent.change(within(dialog).getByLabelText('Branch'), { target: { value: 'br_kor' } });
  fireEvent.click(submit);
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/admin/integrations/api-keys', {
      method: 'POST',
      body: { name: 'CRM sync', scopes: ['members:read', 'leads:write'], branchId: 'br_kor', expiresAt: null },
    }),
  );
  expect(await screen.findByTestId('api-key-secret')).toHaveTextContent(SAMPLE_SECRET);
  expect(screen.getByText(/This is the only time the key is shown/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copy key' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SAMPLE_SECRET));
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByTestId('api-key-secret')).not.toBeInTheDocument());
  expect(await screen.findByRole('table', { name: 'API keys' })).toBeInTheDocument();
});

it('shows a refused create in the form', async () => {
  keysOnly((path, options) => {
    if (!options?.method) return { items: [], scopes: SCOPES };
    throw new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Refused', requestId: 'r', fields: [{ path: 'expiresAt', code: 'custom', message: 'The end date must be in the future.' }] } });
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Create API key' }))[0]!);
  const dialog = screen.getByRole('dialog', { name: 'Create API key' });
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Late key' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Read members(?!hip)/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create key' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('The end date must be in the future.');
});

it('rotates a key, choosing to stop the old one now, and shows the new secret', async () => {
  keysOnly((path, options) => {
    if (path === '/admin/integrations/api-keys' && !options?.method) return { items: [apiKey()], scopes: SCOPES };
    if (path === '/admin/integrations/api-keys/apk_1/rotate') return { key: apiKey(), secret: SAMPLE_SECRET };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  fireEvent.click(await screen.findByRole('button', { name: 'Rotate CRM sync' }));
  const dialog = screen.getByRole('dialog', { name: 'Rotate CRM sync?' });
  expect(within(dialog).getByLabelText(/Keep the old key working for one hour/)).toBeChecked();
  fireEvent.click(within(dialog).getByLabelText(/Stop the old key now/));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate key' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith('/admin/integrations/api-keys/apk_1/rotate', { method: 'POST', body: { previousKeyValidFor: 'none' } }),
  );
  expect(await screen.findByTestId('api-key-secret')).toHaveTextContent(SAMPLE_SECRET);
  expect(screen.getByRole('dialog', { name: 'New key for CRM sync' })).toBeInTheDocument();
});

it('revokes a key after confirmation', async () => {
  keysOnly((path, options) => {
    if (path === '/admin/integrations/api-keys' && !options?.method) return { items: [apiKey()], scopes: SCOPES };
    if (path === '/admin/integrations/api-keys/apk_1/revoke') return { key: apiKey({ state: 'revoked' }) };
    throw new Error(path);
  });
  renderPanel(<Integrations canManage={false} canManageKeys />);
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke CRM sync' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Revoke CRM sync?' });
  expect(dialog).toHaveTextContent('This cannot be undone.');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/integrations/api-keys/apk_1/revoke', { method: 'POST' }));
});
