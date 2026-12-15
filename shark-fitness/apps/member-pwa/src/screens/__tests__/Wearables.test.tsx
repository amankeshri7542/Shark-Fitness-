import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WearableImportView, WearablesView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink }));

import { OfflineError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import WearablesScreen from '../Wearables';
import { forbidden, notLicensed, refusal, renderScreen, serverError, signIn } from './communityHarness';

/* S08: steps and sleep imported from a phone's health export. */

const MB = 1024 * 1024;

const imported = (over: Partial<WearableImportView> = {}): WearableImportView => ({
  id: 'wim_1', source: 'apple_health', state: 'completed', errorCode: null, createdAt: '2026-12-10T05:00:00.000Z',
  daysFound: 3, created: 2, updated: 1, unchanged: 0, kept: 0, rejected: 0, outOfRange: 0, firstDate: '2026-12-07', lastDate: '2026-12-09',
  ...over,
});

const view = (over: Partial<WearablesView> = {}): WearablesView => ({
  consentGranted: true,
  maxUploadBytes: 20 * MB,
  windowDays: 365,
  imports: [imported(), imported({ id: 'wim_0', source: 'health_connect', state: 'failed', errorCode: 'WRONG_FILE' })],
  days: [
    { date: '2026-12-09', steps: 8123, sleepMin: 432, source: 'apple_health' },
    { date: '2026-12-08', steps: null, sleepMin: 401, source: 'apple_health' },
  ],
  ...over,
});

type Handler = (options?: { method?: string; body?: unknown; form?: FormData }) => unknown;

function serve(input: { view?: () => unknown; handlers?: Record<string, Handler> } = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown; form?: FormData }) => {
    const handler = input.handlers?.[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/member/progress/wearables') return input.view ? input.view() : view();
    throw new Error(`unexpected ${path}`);
  });
}

const zip = (size = 1024) => new File([new Uint8Array(size)], 'export.zip', { type: 'application/zip' });

function choose(file: File) {
  fireEvent.change(screen.getByLabelText('Export file'), { target: { files: [file] } });
}

beforeEach(() => signIn());
afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('states', () => {
  it('shows a labelled loading state first', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderScreen(<WearablesScreen />);
    expect(screen.getByRole('status', { name: 'Loading steps and sleep' })).toBeInTheDocument();
  });

  it('nothing imported yet is an invitation, not an error', async () => {
    serve({ view: () => view({ imports: [], days: [] }) });
    renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: 'Nothing imported yet' })).toBeInTheDocument();
    expect(screen.getByText('No imports yet.')).toBeInTheDocument();
  });

  it('a failed load retries; offline is named as offline', async () => {
    api.mockRejectedValue(serverError());
    const first = renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: 'Could not load steps and sleep' })).toBeInTheDocument();
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('8,123 steps')).toBeInTheDocument();
    first.unmount();
    api.mockReset();
    api.mockRejectedValue(new OfflineError());
    renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: 'You are offline' })).toBeInTheDocument();
  });

  it('no permission and no licence are told apart', async () => {
    api.mockRejectedValue(forbidden());
    const first = renderScreen(<WearablesScreen />);
    expect(await screen.findByText('Not available to you')).toBeInTheDocument();
    first.unmount();
    api.mockRejectedValue(notLicensed('training'));
    renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: "Not included in your gym's plan" })).toBeInTheDocument();
  });
});

describe('consent', () => {
  it('without the health consent, offers to allow it and no upload', async () => {
    const consent = vi.fn(() => ({ ok: true }));
    serve({ view: () => view({ consentGranted: false }), handlers: { 'PUT /me/consents': consent } });
    renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: 'Allow steps and sleep first' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Export file')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Allow steps and sleep import' }));
    await waitFor(() => expect(consent).toHaveBeenCalledWith({ method: 'PUT', body: { purpose: 'health_data', granted: true } }));
  });
});

describe('import', () => {
  it('sends the file with its source and reports what changed', async () => {
    const upload = vi.fn((options?: { form?: FormData }) => {
      expect(options?.form?.get('source')).toBe('apple_health');
      expect((options?.form?.get('file') as File).name).toBe('export.zip');
      return { import: imported({ daysFound: 5, created: 4, updated: 1 }), repeated: false, collisions: 2 };
    });
    serve({ handlers: { 'POST /member/progress/wearables/imports': upload } });
    renderScreen(<WearablesScreen />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Apple Health (iPhone)' }));
    expect(screen.getByText(/Export All Health Data/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Import' });
    expect(button).toBeDisabled();
    choose(zip());
    fireEvent.click(button);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('5 days read: 4 new, 1 updated.');
    expect(status).toHaveTextContent('2 days already had different numbers from another app; those were kept.');
  });

  it('a file imported before is reported as unchanged', async () => {
    serve({ handlers: { 'POST /member/progress/wearables/imports': () => ({ import: imported(), repeated: true, collisions: 0 }) } });
    renderScreen(<WearablesScreen />);
    await screen.findByLabelText('Export file');
    choose(zip());
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('This file was already imported. Nothing changed.')).toBeInTheDocument();
  });

  it('a file over the limit is stopped before it is sent', async () => {
    serve();
    renderScreen(<WearablesScreen />);
    await screen.findByLabelText('Export file');
    choose(zip(21 * MB));
    expect(screen.getByText('That file is larger than 20 MB.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it.each([
    [refusal(422, 'VALIDATION_FAILED', 'That archive has no export.xml in it.', { code: 'WRONG_FILE', importId: 'wim_9' }), 'That file is not an export from the app you chose.'],
    [refusal(422, 'VALIDATION_FAILED', 'Entities are not read.', { code: 'UNSAFE_XML' }), 'That file contains parts that are not read, for safety.'],
    [refusal(413, 'PAYLOAD_TOO_LARGE', 'Too large.'), 'That file is too large to import.'],
    [refusal(412, 'PRECONDITION_FAILED', 'Turn it on first.', { code: 'HEALTH_CONSENT_REQUIRED' }), 'Allow steps and sleep import first.'],
    [refusal(429, 'RATE_LIMITED', 'Too many attempts.'), 'Too many imports in an hour. Try again later.'],
    [new OfflineError(), 'You are offline. The file was not sent.'],
  ])('names a refusal in the member’s words (%#)', async (error, words) => {
    serve({ handlers: { 'POST /member/progress/wearables/imports': () => Promise.reject(error) } });
    renderScreen(<WearablesScreen />);
    await screen.findByLabelText('Export file');
    choose(zip());
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(within(await screen.findByRole('alert')).getByText(words)).toBeInTheDocument();
  });

  it('lists recent days and past imports, refused ones included', async () => {
    serve();
    renderScreen(<WearablesScreen />);
    expect(await screen.findByText('7 h 12 min sleep')).toBeInTheDocument();
    expect(screen.getByText('No steps')).toBeInTheDocument();
    expect(screen.getByText('Not imported')).toBeInTheDocument();
    expect(screen.getAllByText('That file is not an export from the app you chose.')).toHaveLength(1);
    expect(screen.getByText('3 days: 2 new, 1 updated, 0 kept.')).toBeInTheDocument();
  });

  it('reads in Hindi', async () => {
    serve();
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<WearablesScreen />);
    expect(await screen.findByRole('heading', { name: 'क़दम और नींद' })).toBeInTheDocument();
  });
});
