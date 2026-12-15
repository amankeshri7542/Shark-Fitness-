import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, OfflineError } from '../../../lib/api';
import { renderPanel } from './harness';

const apiDownload = vi.hoisted(() => vi.fn());
const saveBlob = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api')>()),
  apiDownload,
  saveBlob,
}));

import DownloadButtons from '../DownloadButtons';

const request = { kind: 'revenue' as const, from: '2026-11-01', to: '2026-11-30' };

beforeEach(() => {
  apiDownload.mockReset();
  saveBlob.mockReset();
});

describe('report downloads', () => {
  it('offers CSV and Excel, and sends the report with the format', async () => {
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: 'shark-revenue-2026-11-01-to-2026-11-30.xlsx' });
    renderPanel(<DownloadButtons request={request} canExport />);
    expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Excel' }));
    expect(apiDownload).toHaveBeenCalledWith('/admin/reports/download', { body: { ...request, format: 'xlsx' }, branchId: null });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'shark-revenue-2026-11-01-to-2026-11-30.xlsx');
    expect(await screen.findByRole('status')).toHaveTextContent('recorded in the audit log');
  });

  it('can offer one format only', () => {
    renderPanel(<DownloadButtons request={request} canExport formats={['xlsx']} />);
    expect(screen.getByRole('button', { name: 'Excel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
  });

  it('says export is not permitted, and downloads nothing', () => {
    renderPanel(<DownloadButtons request={request} canExport={false} />);
    expect(screen.getByRole('button', { name: 'Export not permitted' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
  });

  it('is disabled while there is nothing to download', () => {
    renderPanel(<DownloadButtons request={request} canExport disabled />);
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Excel' })).toBeDisabled();
  });

  it('says a download did not run when the connection drops', async () => {
    apiDownload.mockRejectedValue(new OfflineError());
    renderPanel(<DownloadButtons request={request} canExport />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That download did not run.');
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('says reports are not in the plan when the licence has lapsed', async () => {
    apiDownload.mockRejectedValue(
      new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } }),
    );
    renderPanel(<DownloadButtons request={request} canExport />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Excel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reports');
    expect(screen.queryByText('Not licensed.')).not.toBeInTheDocument();
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
