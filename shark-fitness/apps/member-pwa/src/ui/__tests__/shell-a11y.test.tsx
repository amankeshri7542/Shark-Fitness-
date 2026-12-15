import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ScreenBody, SkipLink } from '../shell';
import { Bar, Button, ErrorState, buttonClass } from '../primitives';
import { ApiError } from '../../lib/api';

/** S12 member findings UX-MEM-002, -004, -007, -013, -015. */
describe('shell accessibility (S12)', () => {
  it('the skip link is the first Tab stop and moves focus into the main region', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <SkipLink />
        <header>
          <a href="/app/notifications">Notifications</a>
        </header>
        <ScreenBody>
          <button type="button">First control</button>
        </ScreenBody>
      </div>,
    );
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    // The main region is not a Tab stop of its own: the next one is the screen's first control.
    await user.tab();
    expect(screen.getByRole('button', { name: 'First control' })).toHaveFocus();
  });

  it('a screen with no visible title names itself with one h1', () => {
    render(
      <ScreenBody title="Billing">
        <p>Body</p>
      </ScreenBody>,
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Billing' })).toBeInTheDocument();
  });

  it('a body with nothing focusable can still be scrolled from the keyboard', () => {
    render(
      <ScreenBody scrollFocusable>
        <p>Summary</p>
      </ScreenBody>,
    );
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '0');
  });

  it('a progress bar is named when it carries a label and hidden when it is only drawing', () => {
    render(
      <>
        <Bar value={1} max={4} label="1 of 4 friends joined" />
        <Bar value={50} />
      </>,
    );
    const bars = screen.getAllByRole('progressbar');
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveAccessibleName('1 of 4 friends joined');
    expect(bars[0]).toHaveAttribute('aria-valuenow', '25');
  });
});

describe('a refused request reads as a refusal (S12, UX-MEM-012)', () => {
  const refused = (code: 'FORBIDDEN' | 'INTERNAL' | 'MODULE_NOT_LICENSED') => new ApiError(403, { error: { code, message: 'Forbidden', requestId: 'req_403' } });

  it('a 403 says access is not available and who can help, with no retry', () => {
    render(<ErrorState title="Could not load billing" body="Try again." onRetry={() => undefined} error={refused('FORBIDDEN')} />);
    expect(screen.getByRole('heading', { name: 'Not available to you' })).toBeInTheDocument();
    expect(screen.getByText(/do not have access to this right now\. The front desk can tell you why/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Could not load billing')).toBeNull();
    expect(screen.getByText(/req_403/)).toBeInTheDocument();
  });

  it('any other failure keeps its own words and its retry', () => {
    render(<ErrorState title="Could not load billing" body="Try again." onRetry={() => undefined} error={new ApiError(500, { error: { code: 'INTERNAL', message: 'x', requestId: 'r' } })} />);
    expect(screen.getByText('Could not load billing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('a module the gym has not bought is left to the licence gate', () => {
    render(<ErrorState title="Could not load billing" body="Try again." error={refused('MODULE_NOT_LICENSED')} />);
    expect(screen.getByText('Could not load billing')).toBeInTheDocument();
  });
});

describe('touch targets (S12, UX-MEM-010)', () => {
  it('a small button is still at least 44 by 44 px', () => {
    render(<Button size="sm">+1</Button>);
    const button = screen.getByRole('button', { name: '+1' });
    expect(button.className).toContain('min-h-11');
    expect(button.className).toContain('min-w-11');
  });

  it('a link styled as a button carries the same size and is one tab stop', () => {
    render(<a href="/messages" className={buttonClass({ variant: 'ghost', size: 'sm' })}>Ask coach</a>);
    const link = screen.getByRole('link', { name: 'Ask coach' });
    expect(link.className).toContain('min-h-11');
    expect(link.querySelector('button')).toBeNull();
  });
});
