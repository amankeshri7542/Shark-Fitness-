import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { signInToMemberApp } from '../support/demo';
import { memberFor } from '../support/accounts';

/**
 * Hindi at 360 px (S12, member): the key screens, opened with `?lang=hi`,
 * never push past the screen's edge.
 *
 * Two checks per screen:
 * - the page itself does not scroll sideways;
 * - no visible element reaches past the right (or left) edge, unless it sits
 *   inside a region made to scroll sideways (the day strip, filter chips).
 *   `main` hides horizontal overflow, so the first check alone would miss a
 *   label cut off at the edge.
 *
 * The Hindi copy is a draft (K-70); this spec is about layout, not wording.
 * It only reads: the member signs in and opens screens, nothing is booked,
 * logged or saved.
 */
const SCREENS = [
  { path: '/app/', name: 'Home' },
  { path: '/app/pass', name: 'Pass' },
  { path: '/app/book', name: 'Book' },
  { path: '/app/train', name: 'Train' },
  { path: '/app/workout', name: 'Workout' },
  { path: '/app/billing', name: 'Billing' },
  { path: '/app/messages', name: 'Messages' },
  { path: '/app/pt', name: 'PT' },
  { path: '/app/privacy', name: 'Privacy centre' },
  { path: '/app/profile', name: 'Profile' },
] as const;

type Offender = { tag: string; text: string; left: number; right: number };

/** Visible elements past either edge, outside any sideways-scrolling region. */
async function pastTheEdge(page: Page): Promise<{ scroll: number; offenders: Offender[] }> {
  return page.evaluate(() => {
    const width = window.innerWidth;
    const scrollsSideways = (node: Element): boolean => {
      for (let el = node.parentElement; el; el = el.parentElement) {
        const x = getComputedStyle(el).overflowX;
        if ((x === 'auto' || x === 'scroll') && el !== document.documentElement && el.tagName !== 'MAIN') return true;
      }
      return false;
    };
    const offenders: { tag: string; text: string; left: number; right: number }[] = [];
    for (const node of Array.from(document.body.querySelectorAll('*'))) {
      const rect = node.getBoundingClientRect();
      // Skip what is not drawn: empty boxes, the 1 px screen-reader-only text, the off-screen skip link.
      if (rect.width <= 1 || rect.height <= 1) continue;
      if (rect.bottom < 0) continue;
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (rect.right <= width + 0.5 && rect.left >= -0.5) continue;
      if (scrollsSideways(node)) continue;
      offenders.push({
        tag: node.tagName.toLowerCase(),
        text: (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      });
    }
    return { scroll: document.documentElement.scrollWidth - width, offenders: offenders.slice(0, 10) };
  });
}

test('key member screens in Hindi fit a 360 px screen @member', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await signInToMemberApp(page, memberFor('spare', testInfo));

  for (const screen of SCREENS) {
    await test.step(`${screen.name} in Hindi at 360 px`, async () => {
      await page.goto(`${screen.path}?lang=hi`);
      await expect(page.locator('html')).toHaveAttribute('lang', 'hi-IN');
      // The screen's own content, not its skeleton.
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const { scroll, offenders } = await pastTheEdge(page);
      expect(scroll, `${screen.name} scrolls sideways by ${scroll}px in Hindi at 360px`).toBeLessThanOrEqual(0);
      expect(offenders, `${screen.name}: elements past the edge in Hindi at 360px`).toEqual([]);
    });
  }
});
