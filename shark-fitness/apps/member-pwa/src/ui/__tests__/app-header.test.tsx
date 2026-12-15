import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = vi.hoisted(() => ({ connection: 'open' as 'open' | 'connecting' | 'closed', queued: 0 }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...rest }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
  useRouterState: () => ({ location: { pathname: '/' } }),
}));
vi.mock('../../lib/realtime', () => ({ useConnection: () => state.connection }));
vi.mock('../../lib/outbox', () => ({ useOutboxCount: () => state.queued }));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  api: vi.fn(async () => ({ unread: 0 })),
}));

import { AppHeader } from '../shell';

const renderHeader = (branchName: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AppHeader branchName={branchName} />
    </QueryClientProvider>,
  );

/** S12, UX-MEM-011 and UX-MEM-017: the branch name is never cut at 360 px. */
describe('the app header', () => {
  it('shows the whole branch name on its own line, free to wrap', () => {
    state.connection = 'open';
    state.queued = 0;
    renderHeader('Koramangala Depot');
    const branch = screen.getByText('Koramangala Depot');
    expect(branch.className).not.toMatch(/\btruncate\b/);
    expect(branch.className).toMatch(/break-words/);
  });

  it('keeps a calm state to the dot on a narrow screen, words for a screen reader', () => {
    state.connection = 'open';
    state.queued = 0;
    renderHeader('Koramangala Depot');
    expect(screen.getByText('Live').className).toContain('max-[389px]:sr-only');
  });

  it('keeps the words when sets are waiting to send', () => {
    state.connection = 'open';
    state.queued = 2;
    renderHeader('Koramangala Depot');
    const queued = screen.getByText(/queued/i);
    expect(queued.className ?? '').not.toContain('sr-only');
  });
});
