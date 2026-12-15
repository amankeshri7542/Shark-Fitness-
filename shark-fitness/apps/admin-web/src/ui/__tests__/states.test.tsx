import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ErrorCode } from '@shark/contracts';
import { ApiError, OfflineError } from '../../lib/api';
import { EmptyState, ErrorState, PermissionState, Panel, Skeleton, TableScroll, TabPanel, Tabs } from '../console';

/* S12: the shared states say what kind of failure it was (UX-ADM-009, UX-ADM-010,
   K-26), headings descend from the page's h1 (Lighthouse heading-order) and a tab
   only points at a panel that is on the page (UX-ADM-001, K-30). */

const refused = (status: number, code: ErrorCode, message: string) =>
  new ApiError(status, { error: { code, message, requestId: 'req_9' } });

describe('ErrorState', () => {
  it('keeps the screen’s own words when the server gave no answer', () => {
    render(<ErrorState title="Could not load billing" body="The API did not answer. Nothing has changed." error={refused(503, 'PROVIDER_UNAVAILABLE', 'Upstream down')} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Could not load billing' })).toBeInTheDocument();
    expect(screen.getByText('The API did not answer. Nothing has changed.')).toBeInTheDocument();
    // The request id comes from the error itself.
    expect(screen.getByText('Ref req_9')).toBeInTheDocument();
  });

  it('shows the server’s reason for a refusal that is not about the role', () => {
    render(<ErrorState title="Could not load billing" body="The API did not answer." error={refused(409, 'CONFLICT', 'The invoice was voided a moment ago.')} />);
    expect(screen.getByText('The invoice was voided a moment ago.')).toBeInTheDocument();
    expect(screen.queryByText('The API did not answer.')).toBeNull();
  });

  it('says plainly that there is no connection', () => {
    render(<ErrorState title="Could not load billing" body="The API did not answer." error={new OfflineError()} />);
    expect(screen.getByText(/No connection\. Nothing has changed\./)).toBeInTheDocument();
  });

  it('turns a 403 into a permission state with the server’s reason, and still retries', async () => {
    const retry = vi.fn();
    render(
      <ErrorState
        title="Could not load billing"
        body="The API did not answer."
        onRetry={retry}
        error={refused(403, 'FORBIDDEN', 'You do not have access to this branch.')}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Not available to your role' })).toBeInTheDocument();
    expect(screen.getByText('You do not have access to this branch.')).toBeInTheDocument();
    expect(screen.getByText(/an owner or regional manager can change it in Settings/)).toBeInTheDocument();
    expect(screen.queryByText('The API did not answer.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('leaves a module that is not in the plan to the licence gate, not to the role', () => {
    render(<ErrorState title="Could not load the store" body="The API did not answer." error={refused(403, 'MODULE_NOT_LICENSED', 'Not in your plan.')} />);
    expect(screen.queryByText('Not available to your role')).toBeNull();
  });
});

describe('PermissionState and EmptyState', () => {
  it('names the area that was refused', () => {
    render(<PermissionState what="Billing" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Not available to your role' })).toBeInTheDocument();
    expect(screen.getByText(/Billing is restricted\. An owner or regional manager/)).toBeInTheDocument();
  });

  it('puts an empty state’s title at h2, under the page’s h1', () => {
    render(<EmptyState title="No members yet" body="Add the first one." />);
    expect(screen.getByRole('heading', { level: 2, name: 'No members yet' })).toBeInTheDocument();
  });

  it('titles a panel with an h2 and names its region by it', () => {
    render(<Panel title="Today's classes">rows</Panel>);
    expect(screen.getByRole('heading', { level: 2, name: "Today's classes" })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: "Today's classes" })).toBeInTheDocument();
  });
});

describe('Tabs and TabPanel', () => {
  const items = [
    { key: 'day', label: 'Day' },
    { key: 'series', label: 'Series' },
  ];

  it('points no tab at a panel when the screen renders none', () => {
    render(<Tabs label="Schedule" items={items} active="day" onChange={() => undefined} />);
    for (const tab of screen.getAllByRole('tab')) expect(tab).not.toHaveAttribute('aria-controls');
  });

  it('points only the active tab at its panel, and the panel is named by the tab', () => {
    render(
      <>
        <Tabs panelled label="Schedule" items={items} active="series" onChange={() => undefined} />
        <TabPanel id="series">Series list</TabPanel>
      </>,
    );
    const active = screen.getByRole('tab', { name: 'Series' });
    expect(active).toHaveAttribute('aria-controls', 'panel-series');
    expect(screen.getByRole('tab', { name: 'Day' })).not.toHaveAttribute('aria-controls');
    expect(document.getElementById('panel-series')).not.toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Series' })).toHaveTextContent('Series list');
  });
});

describe('TableScroll', () => {
  it('adds no Tab stop while its table fits', () => {
    render(
      <TableScroll>
        <table aria-label="Visits">
          <tbody><tr><td>1</td></tr></tbody>
        </table>
      </TableScroll>,
    );
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('becomes a named, focusable region when its table overflows (UX-ADM-003)', async () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    try {
      render(
        <TableScroll className="max-h-64">
          <table aria-label="Visits by hour">
            <tbody><tr><td>1</td></tr></tbody>
          </table>
        </TableScroll>,
      );
      const region = await screen.findByRole('region', { name: 'Visits by hour' });
      expect(region).toHaveAttribute('tabindex', '0');
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('Skeleton (K-30)', () => {
  it('is decorative on its own', () => {
    const { container } = render(<Skeleton className="h-4" />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says what is loading when it stands in for a section', () => {
    render(<Skeleton className="h-64" label="Loading setup" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading setup');
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  });
});
