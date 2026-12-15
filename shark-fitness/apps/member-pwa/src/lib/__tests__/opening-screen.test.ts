import { describe, expect, it } from 'vitest';
import { openingScreen } from '../paths';

/** Which screen's chunk starts at boot (router.tsx preloadOpeningScreen, S08). */
describe('openingScreen', () => {
  const table = [
    [/^\/$/, 'home'],
    [/^\/book\/?$/, 'book'],
    [/^\/workout\/?$/, 'workout'],
  ] as const;

  it('matches the in-app path, with or without the /app prefix and a trailing slash', () => {
    expect(openingScreen('/app/', table)).toBe('home');
    expect(openingScreen('/app', table)).toBe('home');
    expect(openingScreen('/app/book', table)).toBe('book');
    expect(openingScreen('/app/book/', table)).toBe('book');
    expect(openingScreen('/app/workout', table)).toBe('workout');
  });

  it('starts nothing for other screens or look-alike paths', () => {
    expect(openingScreen('/app/workout/summary/abc', table)).toBeNull();
    expect(openingScreen('/app/bookings', table)).toBeNull();
    expect(openingScreen('/app/profile', table)).toBeNull();
    expect(openingScreen('/admin/book', table)).toBeNull();
  });
});
