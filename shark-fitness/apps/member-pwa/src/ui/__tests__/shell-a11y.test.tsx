import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ScreenBody, SkipLink } from '../shell';
import { Bar } from '../primitives';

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
