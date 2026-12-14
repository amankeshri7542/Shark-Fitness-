import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CreditNoteRecord } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { ApiError } from '../../../lib/api';
import CreditNotesScreen from '../CreditNotes';

const NOTE: CreditNoteRecord = {
  id: 'cn_1',
  number: 'SF-CN-2026-00001',
  kind: 'gst_credit_note',
  issuedOn: '2026-12-14',
  invoiceId: 'inv_1',
  invoiceNumber: 'SF-2026-00042',
  currency: 'INR',
  taxableMinor: 100000,
  taxRateBp: 1800,
  cgstMinor: 9000,
  sgstMinor: 9000,
  igstMinor: 0,
  taxMinor: 18000,
  totalMinor: 118000,
  reason: 'Plan changed to Depot Monthly',
};

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <CreditNotesScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => api.mockReset());

describe('Credit notes (member)', () => {
  it('lists each credit note with its invoice, tax and total', async () => {
    api.mockResolvedValue({ items: [NOTE] });
    show();
    expect(await screen.findByText('SF-CN-2026-00001')).toBeInTheDocument();
    expect(screen.getByText('₹1,180.00')).toBeInTheDocument();
    expect(screen.getByText('GST credit note · Against invoice SF-2026-00042, issued 14 Dec 2026')).toBeInTheDocument();
    expect(screen.getByText('₹1,000.00 before tax, ₹180.00 tax')).toBeInTheDocument();
    expect(screen.getByText(/It is not paid out automatically/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/member/billing/membership/credit-notes');
  });

  it('shows the empty state', async () => {
    api.mockResolvedValue({ items: [] });
    show();
    expect(await screen.findByText('No credit notes')).toBeInTheDocument();
  });

  it('shows a load error and retries', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom', requestId: 'req_cn' } }));
    api.mockResolvedValue({ items: [NOTE] });
    show();
    expect(await screen.findByText('Could not load your credit notes')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('SF-CN-2026-00001')).toBeInTheDocument();
  });
});
