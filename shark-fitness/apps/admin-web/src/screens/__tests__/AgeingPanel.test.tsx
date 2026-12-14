import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgeingBucketKey, AgeingCell, AgeingRow, DuesAgeingReport } from '@shark/contracts';
import { ApiError } from '../../lib/api';
import { refuse } from '../../test/harness';
import { renderPanel } from '../settings/__tests__/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api };
});

import { AgeingPanel } from '../billing/AgeingPanel';

const KEYS: AgeingBucketKey[] = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
const cell = (count: number, amountMinor: number): AgeingCell => ({ count, amountMinor });
const buckets = (cells: Partial<Record<AgeingBucketKey, AgeingCell>>) =>
  Object.fromEntries(KEYS.map((key) => [key, cells[key] ?? cell(0, 0)])) as Record<AgeingBucketKey, AgeingCell>;

function row(branchId: string, branchName: string, cells: Partial<Record<AgeingBucketKey, AgeingCell>>): AgeingRow {
  const all = buckets(cells);
  return {
    branchId,
    branchName,
    asOf: '2026-12-14',
    buckets: all,
    total: Object.values(all).reduce((sum, c) => cell(sum.count + c.count, sum.amountMinor + c.amountMinor), cell(0, 0)),
  };
}

function report(rows: AgeingRow[]): DuesAgeingReport {
  const total = buckets({});
  for (const r of rows) for (const key of KEYS) total[key] = cell(total[key]!.count + r.buckets[key]!.count, total[key]!.amountMinor + r.buckets[key]!.amountMinor);
  return {
    currency: 'INR',
    buckets: [
      { key: 'current', fromDays: null, toDays: 0 },
      { key: 'd1_30', fromDays: 1, toDays: 30 },
      { key: 'd31_60', fromDays: 31, toDays: 60 },
      { key: 'd61_90', fromDays: 61, toDays: 90 },
      { key: 'd90_plus', fromDays: 91, toDays: null },
    ],
    branches: rows,
    total: { buckets: total, total: rows.reduce((sum, r) => cell(sum.count + r.total.count, sum.amountMinor + r.total.amountMinor), cell(0, 0)) },
  } as DuesAgeingReport;
}

const koramangala = row('br_kor', 'Koramangala Depot', { d1_30: cell(2, 450_000), d90_plus: cell(1, 12_345_600) });
const indiranagar = row('br_ind', 'Indiranagar Reef', { current: cell(1, 99_900) });

beforeEach(() => {
  api.mockReset();
});

describe('AgeingPanel', () => {
  it('tells a role without billing access what it cannot see, and reads nothing', () => {
    renderPanel(<AgeingPanel canView={false} />);
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a skeleton while loading, not an empty state', async () => {
    let resolve: (value: DuesAgeingReport) => void = () => undefined;
    api.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderPanel(<AgeingPanel canView />);
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/billing/ageing'));
    expect(screen.getByLabelText('Loading dues…')).toBeInTheDocument();
    expect(screen.queryByText('No dues')).not.toBeInTheDocument();
    resolve(report([koramangala]));
    expect(await screen.findByRole('table', { name: 'Dues by age' })).toBeInTheDocument();
  });

  it('says when nothing is owed', async () => {
    api.mockResolvedValue(report([row('br_kor', 'Koramangala Depot', {})]));
    renderPanel(<AgeingPanel canView />);
    expect(await screen.findByText('No dues')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says the dues could not be read, and recovers on retry', async () => {
    api.mockImplementationOnce(() =>
      refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Ledger unavailable.', requestId: 'req_a' } })),
    );
    renderPanel(<AgeingPanel canView />);
    expect(await screen.findByText('Dues could not be read')).toBeInTheDocument();
    expect(screen.getByText('Ledger unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Ref req_a')).toBeInTheDocument();

    api.mockResolvedValue(report([koramangala]));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Dues by age' })).toBeInTheDocument();
  });

  it('lays out every bucket per branch in rupees, with each branch’s date and a total row', async () => {
    api.mockResolvedValue(report([indiranagar, koramangala]));
    renderPanel(<AgeingPanel canView />);
    const table = await screen.findByRole('table', { name: 'Dues by age' });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Branch', 'Not yet due', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days', 'Total']);

    const rows = within(table).getAllByRole('row');
    const kor = rows.find((r) => r.textContent?.includes('Koramangala Depot'))!;
    expect(within(kor).getByText('₹4,500')).toBeInTheDocument();
    expect(within(kor).getByText('₹1,23,456')).toBeInTheDocument();
    expect(within(kor).getByText('₹1,27,956')).toBeInTheDocument();
    expect(within(kor).getByText('2 invoices')).toBeInTheDocument();
    expect(within(kor).getByText('As of 14 Dec 2026')).toBeInTheDocument();

    const all = rows.find((r) => r.textContent?.includes('All branches'))!;
    expect(within(all).getByText('₹1,28,955')).toBeInTheDocument();
    expect(within(all).getByText('4 invoices')).toBeInTheDocument();
  });

  it('leaves out the total row when there is one branch to show', async () => {
    api.mockResolvedValue(report([koramangala]));
    renderPanel(<AgeingPanel canView />);
    await screen.findByRole('table', { name: 'Dues by age' });
    expect(screen.queryByText('All branches')).not.toBeInTheDocument();
  });
});
