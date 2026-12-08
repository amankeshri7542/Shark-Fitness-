import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { clientAddress, test } from '../support/fixtures';
import { STAFF, signInToConsole, signInToConsoleAs, signInToMemberApp } from '../support/demo';

/**
 * The phase UX walkthrough (`pnpm -F @shark/e2e walkthrough`): the screens a
 * phase changed, as each role sees them in the production build, at 360 px
 * and 1440 px. Writes `<role>-<screen>-<width>.png` and a `walkthrough.json`
 * with what was measured on each (sideways overflow, clipped labels, the
 * document language) into SHARK_WALKTHROUGH_DIR. Not part of `pnpm e2e`.
 *
 * S01 changed the app frames only (their strings now come from the i18n
 * catalogue), so this walks the member frame in English and in the Hindi
 * preview, and the console frame as an owner and as reception.
 */
const OUT = process.env.SHARK_WALKTHROUGH_DIR ? resolve(process.env.SHARK_WALKTHROUGH_DIR) : null;
const WIDTHS = [
  { width: 360, height: 800 },
  { width: 1440, height: 900 },
] as const;

interface Shot {
  file: string;
  role: string;
  screen: string;
  width: number;
  lang: string;
  /** Page wider than the viewport: sideways scrolling. */
  overflowPx: number;
  /** Frame labels whose text is cut off by their own box. */
  clippedLabels: string[];
  navLabels: string[];
}
const shots: Shot[] = [];

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function shoot(page: Page, role: string, screen: string, width: number): Promise<void> {
  await settle(page);
  const file = `${role}-${screen}-${width}.png`;
  await page.screenshot({ path: resolve(OUT!, file), animations: 'disabled' });
  const measured = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    const labels = [...document.querySelectorAll('nav a, nav button, header a, header button, header span')];
    const clipped = labels
      .filter((el) => {
        const box = el as HTMLElement;
        const style = getComputedStyle(box);
        return box.scrollWidth > box.clientWidth + 1 && style.overflow !== 'visible' && (box.innerText ?? '').trim().length > 0 && box.children.length === 0;
      })
      .map((el) => (el as HTMLElement).innerText.trim().slice(0, 40));
    const nav = [...document.querySelectorAll('nav[aria-label] a')].map((a) => ((a as HTMLElement).innerText || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ')).filter(Boolean);
    return { lang: document.documentElement.lang, overflowPx: Math.max(0, root.scrollWidth - window.innerWidth), clippedLabels: clipped, navLabels: nav.slice(0, 24) };
  });
  shots.push({ file, role, screen, width, ...measured });
}

async function contextFor(browser: Browser, size: (typeof WIDTHS)[number]) {
  return browser.newContext({
    viewport: size,
    deviceScaleFactor: size.width < 768 ? 2 : 1,
    isMobile: size.width < 768,
    hasTouch: size.width < 768,
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress(`walkthrough:${size.width}:${Math.random()}`) },
    serviceWorkers: 'block',
  });
}

test.describe('UX walkthrough', () => {
  test.skip(!OUT, 'SHARK_WALKTHROUGH_DIR is not set');
  test.describe.configure({ mode: 'serial', timeout: 240_000 });
  test.beforeAll(() => mkdirSync(OUT!, { recursive: true }));
  test.afterAll(() => writeFileSync(resolve(OUT!, 'walkthrough.json'), `${JSON.stringify(shots, null, 2)}\n`));

  for (const size of WIDTHS) {
    test(`member app frame at ${size.width} px, English and the Hindi preview`, async ({ browser }) => {
      const context = await contextFor(browser, size);
      const page = await context.newPage();
      await page.goto('/app/sign-in');
      await shoot(page, 'member', 'sign-in', size.width);
      await signInToMemberApp(page);
      await shoot(page, 'member', 'home', size.width);
      await page.goto('/app/profile');
      await page.getByRole('navigation', { name: 'More' }).scrollIntoViewIfNeeded();
      await shoot(page, 'member', 'profile-more', size.width);

      // The Hindi scaffold, asked for explicitly (never offered to members yet).
      await page.goto('/app/?lang=hi');
      await page.getByRole('navigation', { name: 'मुख्य' }).waitFor();
      await shoot(page, 'member', 'home-hindi-preview', size.width);
      await page.goto('/app/profile');
      await page.getByRole('navigation', { name: 'और' }).scrollIntoViewIfNeeded();
      await shoot(page, 'member', 'profile-more-hindi-preview', size.width);
      await context.close();
    });

    test(`console frame at ${size.width} px, owner and reception`, async ({ browser }) => {
      const owner = await contextFor(browser, size);
      const ownerPage = await owner.newPage();
      await ownerPage.goto('/admin/sign-in');
      await shoot(ownerPage, 'owner', 'sign-in', size.width);
      await signInToConsole(ownerPage);
      await shoot(ownerPage, 'owner', 'command-center', size.width);
      await ownerPage.goto('/admin/billing');
      await shoot(ownerPage, 'owner', 'billing', size.width);
      await owner.close();

      const desk = await contextFor(browser, size);
      const deskPage = await desk.newPage();
      await signInToConsoleAs(deskPage, STAFF.reception, '/admin/floor');
      await shoot(deskPage, 'reception', 'floor', size.width);
      await deskPage.goto('/admin/members');
      await shoot(deskPage, 'reception', 'members', size.width);
      await desk.close();
    });
  }
});
