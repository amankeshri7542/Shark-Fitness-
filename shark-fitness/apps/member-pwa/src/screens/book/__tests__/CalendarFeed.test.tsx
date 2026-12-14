import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import { CalendarFeedPanel, calendarUrl } from '../CalendarFeed';

/* The calendar link panel on its own (S07). The Book screen's use of it is in BookRules.test.tsx. */

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CalendarFeedPanel /></QueryClientProvider>);

afterEach(() => api.mockReset());

describe('CalendarFeedPanel', () => {
  it('builds the subscription address from the page origin when the API shares it', () => {
    expect(calendarUrl('/v1/calendar/cal_x.ics')).toBe(`${location.origin}/v1/calendar/cal_x.ics`);
  });

  it('holds its place while it loads', () => {
    api.mockReturnValue(new Promise(() => undefined));
    const { container } = show();
    expect(container.querySelector('.h-\\[120px\\]')).not.toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names itself as a region and offers a link when there is none', async () => {
    api.mockResolvedValue({ active: false, createdAt: null, lastUsedAt: null });
    show();
    expect(await screen.findByRole('region', { name: 'Add classes to your calendar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make my calendar link' })).toBeInTheDocument();
  });

  it('shows the server’s reason when making a link fails, and keeps the offer', async () => {
    api.mockImplementation(async (_path: string, options?: { method?: string }) => {
      if (options?.method === 'POST') throw new Error('Too many requests. Try again in a minute.');
      return { active: false, createdAt: null, lastUsedAt: null };
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make my calendar link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests.');
    expect(screen.getByRole('button', { name: 'Make my calendar link' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Your calendar link')).toBeNull();
  });
});
