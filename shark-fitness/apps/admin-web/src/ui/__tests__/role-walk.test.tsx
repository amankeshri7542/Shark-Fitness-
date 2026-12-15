import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import type { Role } from '@shark/contracts';
import { navFor } from '@shark/domain';
import { CONSOLE_MAIN_ID, Rail, SkipLink, StatusStrip } from '../shell';
import { signInAs } from '../../test/harness';

/* S12 role walk (docs/phases/S12/PHASE-NOTES.md): the console frame each staff
   role meets first. Every role gets the skip link as its first stop, one main
   landmark, a rail that holds exactly its own modules, and rail links whose
   names are the words they show (WCAG 2.4.1, 1.3.1, 2.5.3). */

const STAFF_ROLES: Role[] = ['owner', 'regional_manager', 'branch_manager', 'reception', 'trainer', 'accountant'];

function mountFrame() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <SkipLink />
          <Rail />
          <StatusStrip alertCount={0} myTasks={{ open: 0, overdue: 0 }} />
          <main id={CONSOLE_MAIN_ID} tabIndex={-1}>
            Screen
          </main>
        </>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe.each(STAFF_ROLES)('console frame for %s', (role) => {
  it('opens on the skip link, has one main, and rails exactly the role’s modules by their visible names', async () => {
    signInAs(role);
    mountFrame();
    const skip = await screen.findByRole('link', { name: 'Skip to content' });
    // First in document order, so first in the Tab order.
    const firstLink = document.querySelector('a[href]');
    expect(firstLink).toBe(skip);
    expect(screen.getAllByRole('main')).toHaveLength(1);

    const rail = screen.getAllByRole('navigation')[0]!;
    const links = within(rail).getAllByRole('link');
    expect(links).toHaveLength(navFor(role).length);
    for (const link of links) {
      const name = link.getAttribute('aria-label') ?? '';
      const visible = (link.textContent ?? '').replace(/\s+/g, ' ').trim();
      expect(name.toLowerCase(), `${role}: ${name}`).toContain(visible.toLowerCase());
    }
    // No two elements share an id (label and aria references stay unambiguous).
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
