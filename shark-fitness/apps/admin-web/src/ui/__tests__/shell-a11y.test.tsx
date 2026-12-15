import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { CONSOLE_MAIN_ID, SkipLink, StatusStrip } from '../shell';
import { signInAs } from '../../test/harness';

/* S12: the console frame's accessibility (UX-ADM-011, -016, -017; Lighthouse
   label-content-name-mismatch on the Command Center). */

function mount(node: () => React.ReactNode) {
  const router = createRouter({ routeTree: createRootRoute({ component: node }), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe('skip link', () => {
  it('is a link that moves focus into the content pane without changing the route', async () => {
    signInAs('reception');
    mount(() => (
      <>
        <SkipLink />
        <main id={CONSOLE_MAIN_ID} tabIndex={-1}>
          Screen
        </main>
      </>
    ));
    const link = await screen.findByRole('link', { name: 'Skip to content' });
    expect(link).toHaveAttribute('href', `#${CONSOLE_MAIN_ID}`);
    await userEvent.tab();
    expect(link).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('');
  });
});

describe('status strip names (WCAG 2.5.3, label in name)', () => {
  it('starts every aria-label with the words the control shows', async () => {
    signInAs('owner');
    mount(() => <StatusStrip alertCount={0} myTasks={{ open: 2, overdue: 0 }} />);
    await screen.findByRole('link', { name: /My tasks 2/ });
    const labelled = document.querySelectorAll('header [aria-label]');
    expect(labelled.length).toBeGreaterThan(0);
    for (const element of labelled) {
      if (element.tagName === 'SELECT') continue; // a select shows its value, not its name
      // Visible words as assistive technology meets them: decoration marked
      // aria-hidden (a chip's glyph) is not part of the name.
      const copy = element.cloneNode(true) as Element;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
      const visible = (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
      const name = element.getAttribute('aria-label') ?? '';
      expect(name.toLowerCase(), `${name} should contain "${visible}"`).toContain(visible.toLowerCase());
    }
  });

  it('names the account link by the person, not by an aria-label', async () => {
    signInAs('owner');
    mount(() => <StatusStrip />);
    const account = await screen.findByRole('link', { name: /^Your account/ });
    expect(account).not.toHaveAttribute('aria-label');
  });
});
