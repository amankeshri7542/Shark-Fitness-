import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLocale } from '../../lib/i18n';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api };
});

import { ApiError } from '../../lib/api';
import Book from '../Book';

/* S07: booking rules the member is told about, spot picking and the calendar link. */

const schedule = {
  branch: { id: 'br_kor', name: 'Koramangala Depot' },
  date: '2026-10-24',
  dateLabel: 'Saturday 24 October',
  days: [{ date: '2026-10-24', weekday: 'Sat', dayNo: 24, monthLabel: 'Oct', isToday: true, sessionCount: 1 }],
  category: 'all',
  categories: [{ value: 'all', label: 'All', count: 1 }],
  membership: { entitled: true, reason: null, productName: 'Depot Monthly' },
  credits: { class: 4 },
  waitlist: { available: true, offerWindowMin: 30, message: '' },
  items: [] as unknown[],
};

const session = (over: Record<string, unknown> = {}) => ({
  id: 'ses_1', name: 'Engine Room', category: 'conditioning', intensity: 'high', description: '', trainerName: 'Rehan', roomName: 'Floor',
  branchName: 'Koramangala Depot', localTime: '07:00', localEndTime: '07:45', durationMin: 45, capacity: 4, booked: 2, seatsLeft: 2,
  waitlistCount: 0, state: 'scheduled', cancelledReason: null, substituteFor: null, myBooking: null, myWaitlist: null, spots: null,
  eligibility: { code: 'BOOK', canBook: true, action: 'book', reason: 'Uses 1 class credit.', creditsRequired: 1, creditsHeld: 4, dropInPriceMinor: null, cancelDeadlineAt: null },
  ...over,
});

const spots = {
  rows: 2,
  cols: 2,
  spots: [
    { id: 'A1', label: 'A1', row: 0, col: 0, taken: true },
    { id: 'A2', label: 'A2', row: 0, col: 1, taken: false },
    { id: 'B1', label: 'B1', row: 1, col: 0, taken: true },
    { id: 'B2', label: 'B2', row: 1, col: 1, taken: false },
  ],
};

const feedOff = { active: false, createdAt: null, lastUsedAt: null };

function serve(items: unknown[], handlers: Record<string, (options?: { method?: string; body?: unknown }) => unknown> = {}) {
  api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const handler = handlers[`${options?.method ?? 'GET'} ${path}`];
    if (handler) return handler(options);
    if (path === '/member/schedule/calendar-feed') return feedOff;
    if (path.startsWith('/member/schedule/book')) return { ok: true };
    return { ...schedule, items };
  });
}

const renderBook = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Book /></QueryClientProvider>);

afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('why a class cannot be booked', () => {
  it.each([
    ['BOOKING_CAP_REACHED', 'Plan limit reached', 'Your plan allows 2 upcoming classes at a time.'],
    ['BOOKING_BLOCKED', 'Booking paused', 'Booking is paused until Mon 26 Oct after missed classes.'],
    ['PLAN_BOOKING_WINDOW', 'Not open for your plan yet', 'Your plan books up to 2 days ahead.'],
  ])('names %s and keeps the server sentence as the detail', async (code, title, reason) => {
    serve([session({ eligibility: { code, canBook: false, action: code === 'PLAN_BOOKING_WINDOW' ? 'closed' : 'blocked', reason, creditsRequired: 1, creditsHeld: 4, dropInPriceMinor: null, cancelDeadlineAt: null } })]);
    renderBook();
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Book' })).not.toBeInTheDocument();
  });

  it('names the reason in Hindi (draft) when the member reads Hindi', async () => {
    serve([session({ eligibility: { code: 'BOOKING_CAP_REACHED', canBook: false, action: 'blocked', reason: 'Your plan allows 2 upcoming classes at a time.', creditsRequired: 1, creditsHeld: 4, dropInPriceMinor: null, cancelDeadlineAt: null } })]);
    await act(() => useLocale.getState().setLocale('hi'));
    renderBook();
    expect(await screen.findByText('प्लान की सीमा पूरी')).toBeInTheDocument();
  });

  it('says why when the server refuses a booking the screen thought was open', async () => {
    serve([session()], {
      'POST /member/schedule/book': () => {
        throw new ApiError(409, { error: { code: 'LIMIT_REACHED', message: 'Your plan allows 2 upcoming classes at a time.', requestId: 'r', details: { code: 'BOOKING_CAP_REACHED' } } });
      },
    });
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Plan limit reached');
    expect(alert).toHaveTextContent('Your plan allows 2 upcoming classes at a time.');
  });
});

describe('picking a spot', () => {
  it('books in one tap when the class has no spot map', async () => {
    serve([session()]);
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/member/schedule/book', expect.objectContaining({ method: 'POST' })));
    const body = api.mock.calls.find(([path]) => path === '/member/schedule/book')![1].body;
    expect(body).not.toHaveProperty('spotId');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('labels every spot, keeps taken spots out of reach and books the one chosen', async () => {
    serve([session({ spots })]);
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pick your spot' });
    const group = within(dialog).getByRole('group', { name: /Spots in the room · 2 of 4 free/ });

    // "Any free spot" is the default and has focus, so the keyboard starts there.
    const any = within(group).getByRole('radio', { name: 'Any free spot' });
    expect(any).toBeChecked();
    expect(any).toHaveFocus();
    expect(within(group).getByRole('radio', { name: 'Spot A1, taken' })).toBeDisabled();
    expect(within(group).getByRole('radio', { name: 'Spot B1, taken' })).toBeDisabled();
    const b2 = within(group).getByRole('radio', { name: 'Spot B2, free' });
    expect(b2).toBeEnabled();
    // Every radio shares one name, so arrow keys move within the map.
    expect(new Set(within(group).getAllByRole('radio').map((radio) => radio.getAttribute('name')))).toEqual(new Set(['spot']));

    fireEvent.click(b2);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book spot B2' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/member/schedule/book', expect.objectContaining({
      body: expect.objectContaining({ sessionId: 'ses_1', spotId: 'B2' }),
    })));
  });

  it('lets the server choose when the member takes any free spot', async () => {
    serve([session({ spots })]);
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Book any free spot' }));
    await waitFor(() => expect(api.mock.calls.some(([path]) => path === '/member/schedule/book')).toBe(true));
    expect(api.mock.calls.find(([path]) => path === '/member/schedule/book')![1].body).not.toHaveProperty('spotId');
  });

  it('says so when someone took the spot first, and looks again', async () => {
    serve([session({ spots })], {
      'POST /member/schedule/book': () => {
        throw new ApiError(409, { error: { code: 'CONFLICT', message: 'Someone took that spot a moment ago. Pick another.', requestId: 'r', details: { code: 'SPOT_TAKEN' } } });
      },
    });
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Book' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Spot A2, free' }));
    const before = api.mock.calls.filter(([path]) => path === '/member/schedule').length;
    fireEvent.click(screen.getByRole('button', { name: 'Book spot A2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That spot was just taken');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.mock.calls.filter(([path]) => path === '/member/schedule').length).toBeGreaterThan(before));
  });

  it('shows the member their spot on a booked class', async () => {
    serve([session({ spots, myBooking: { id: 'bk_1', state: 'confirmed', seatNo: 2, spotId: 'A2' }, eligibility: { code: 'BOOKED', canBook: false, action: 'cancel', reason: 'You are booked.', creditsRequired: 1, creditsHeld: 3, dropInPriceMinor: null, cancelDeadlineAt: null } })]);
    renderBook();
    expect(await screen.findByText('Spot A2')).toBeInTheDocument();
  });

  it('asks about a drop-in fee after the spot is picked, and books that spot', async () => {
    serve([session({ spots, eligibility: { code: 'PAY', canBook: true, action: 'pay', reason: 'Needs 1 class credit · you have 0.', creditsRequired: 1, creditsHeld: 0, dropInPriceMinor: 50000, cancelDeadlineAt: null } })]);
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: '₹500' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Spot B2, free' }));
    fireEvent.click(screen.getByRole('button', { name: 'Book spot B2' }));
    await screen.findByRole('dialog', { name: 'Book with a drop-in fee' });
    expect(api.mock.calls.some(([path]) => path === '/member/schedule/book')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Book · ₹500' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/member/schedule/book', expect.objectContaining({
      body: expect.objectContaining({ spotId: 'B2', acceptDropInCharge: true }),
    })));
  });
});

describe('calendar link', () => {
  it('makes a link, shows it once with the full address, and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    serve([], {
      'POST /member/schedule/calendar-feed': () => ({ active: true, createdAt: '2026-10-24T01:00:00.000Z', lastUsedAt: null, path: '/v1/calendar/cal_secret.ics' }),
    });
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Make my calendar link' }));
    const field = await screen.findByLabelText('Your calendar link');
    expect(field).toHaveValue(`${location.origin}/v1/calendar/cal_secret.ics`);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/v1/calendar/cal_secret.ics`);
    expect(screen.getAllByRole('status').some((node) => node.textContent?.includes('Copied.'))).toBe(true);
  });

  it('does not show an existing link again; a new one needs a second yes', async () => {
    serve([], {
      'GET /member/schedule/calendar-feed': () => ({ active: true, createdAt: '2026-10-20T01:00:00.000Z', lastUsedAt: null }),
      'POST /member/schedule/calendar-feed': () => ({ active: true, createdAt: '2026-10-24T01:00:00.000Z', lastUsedAt: null, path: '/v1/calendar/cal_new.ics' }),
    });
    renderBook();
    expect(await screen.findByText(/It is shown only once/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }));
    expect(screen.getByText(/The old link stops working at once/)).toBeInTheDocument();
    expect(api.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, make a new link' }));
    expect(await screen.findByLabelText('Your calendar link')).toHaveValue(`${location.origin}/v1/calendar/cal_new.ics`);
  });

  it('turns the link off', async () => {
    serve([], {
      'GET /member/schedule/calendar-feed': () => ({ active: true, createdAt: '2026-10-20T01:00:00.000Z', lastUsedAt: null }),
      'DELETE /member/schedule/calendar-feed': () => feedOff,
    });
    renderBook();
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.getAllByRole('status').some((node) => node.textContent?.includes('Your calendar link is off.'))).toBe(true));
    expect(screen.getByRole('button', { name: 'Make my calendar link' })).toBeInTheDocument();
  });

  it('offers a retry when the link cannot be loaded, without hiding the timetable', async () => {
    serve([session()], {
      'GET /member/schedule/calendar-feed': () => {
        throw new ApiError(500, { error: { code: 'INTERNAL', message: 'Boom', requestId: 'r' } });
      },
    });
    renderBook();
    expect(await screen.findByText('Could not load your calendar link.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('the booking is announced', () => {
  it('says the class and time in a status region that was already there', async () => {
    serve([session()]);
    renderBook();
    await screen.findByRole('button', { name: 'Book' });
    const region = screen.getAllByRole('status').find((node) => node.classList.contains('empty:hidden'))!;
    expect(region).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(region).toHaveTextContent('Booked: Engine Room at 07:00.'));
  });

  it('the Book button is a real tab stop after the day strip', async () => {
    serve([session()]);
    renderBook();
    const book = await screen.findByRole('button', { name: 'Book' });
    expect(book.tagName).toBe('BUTTON');
    expect(book).not.toHaveAttribute('tabindex', '-1');
    const day = screen.getByRole('button', { name: /Sat 24/ });
    expect(day.compareDocumentPosition(book) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
