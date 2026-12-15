import type { Page } from '@playwright/test';
import { expect, test, testAddress } from '../support/fixtures';
import { DEMO, submitSignIn } from '../support/demo';
import { memberFor } from '../support/accounts';
import { scanA11y } from '../support/a11y';

/**
 * The member app in English and Hindi at phone widths (S08, member app v2).
 *
 * - A member who picks हिन्दी on Profile keeps it after a reload, and gets it
 *   back after signing in on another device: the choice is saved to the
 *   account, not only to this phone.
 * - Home's "today" card, the pass and Book render in both languages at 360
 *   and 390 px without sideways scrolling, and each is scanned with axe.
 *
 * @single: one run is enough (it proves behaviour and layout at the widths it
 * sets itself), and the language is saved to one seeded member's account.
 */
const WIDTHS = [360, 390] as const;

/** Signs in from a fresh sign-in screen and waits for the app frame in either language. */
async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/app/');
  await page.getByLabel('Gym code').fill(DEMO.gym);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO.member.password);
  await submitSignIn(page);
  await expect(page.getByRole('navigation', { name: /^(Main|मुख्य)$/ })).toBeVisible();
}

async function noSidewaysScroll(page: Page, where: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${where} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
}

test('the language chosen on Profile lasts a reload and follows the member to a new device @member @single', async ({ page, browser }, testInfo) => {
  const member = memberFor('locale', testInfo);
  await page.setViewportSize({ width: 360, height: 780 });
  await signIn(page, member.email);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-IN');

  await page.getByRole('link', { name: 'Your profile and settings' }).click();
  const group = page.getByRole('radiogroup', { name: 'App language' });
  await expect(group.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');
  // Hindi is marked as a draft beside the switch.
  await expect(page.getByTestId('language-draft-note')).toBeVisible();

  const saved = page.waitForResponse((r) => r.url().endsWith('/v1/me/preferences') && r.request().method() === 'PATCH');
  await group.getByRole('radio', { name: 'हिन्दी' }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi-IN');
  await expect(page.getByRole('radiogroup', { name: 'ऐप की भाषा' }).getByRole('radio', { name: 'हिन्दी' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('status')).toContainText('सेव हो गया');
  await noSidewaysScroll(page, 'Profile in Hindi at 360px');
  await scanA11y(page, testInfo, 'profile hi 360');

  // A reload keeps it.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'मुख्य' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi-IN');

  // Another device: nothing on it but the account. The sign-in screen is in
  // English (the browser never picks Hindi by itself); after signing in the
  // app is in Hindi because the account says so.
  const other = await browser.newContext({
    baseURL: process.env.SHARK_E2E_BASE_URL,
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
    extraHTTPHeaders: { 'x-forwarded-for': testAddress(testInfo) },
  });
  try {
    const second = await other.newPage();
    await second.goto('/app/');
    await expect(second.locator('html')).toHaveAttribute('lang', 'en-IN');
    await signIn(second, member.email);
    await expect(second.getByRole('navigation', { name: 'मुख्य' })).toBeVisible();
    await expect(second.locator('html')).toHaveAttribute('lang', 'hi-IN');
    expect(await second.evaluate(() => localStorage.getItem('shark.member.locale'))).toBe('hi');
  } finally {
    await other.close();
  }

  // Back to English, so the account ends as it started.
  await page.getByRole('link', { name: 'आपकी प्रोफ़ाइल और सेटिंग्स' }).click();
  const back = page.waitForResponse((r) => r.url().endsWith('/v1/me/preferences') && r.request().method() === 'PATCH');
  await page.getByRole('radiogroup', { name: 'ऐप की भाषा' }).getByRole('radio', { name: 'English' }).click();
  expect((await back).status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-IN');
});

for (const lang of ['en', 'hi'] as const) {
  for (const width of WIDTHS) {
    test(`Home today, the pass and Book in ${lang} at ${width}px @member @single`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 800 });
      // Aman only reads here; Hindi is asked for for this tab alone (?lang=hi), so nothing is saved.
      await signIn(page, DEMO.member.email);
      const query = lang === 'hi' ? '?lang=hi' : '';
      const intl = lang === 'hi' ? 'hi-IN' : 'en-IN';

      await page.goto(`/app/${query}`);
      await expect(page.locator('html')).toHaveAttribute('lang', intl);
      const today = page.getByTestId('home-today');
      await expect(today).toBeVisible();
      await expect(today.getByRole('heading', { name: lang === 'hi' ? 'आज' : 'Today' })).toBeVisible();
      await expect(page.getByTestId('home-today-pass')).toBeVisible();
      await noSidewaysScroll(page, `Home in ${lang} at ${width}px`);
      await scanA11y(page, testInfo, `home ${lang} ${width}`);

      await page.goto(`/app/pass${query}`);
      await expect(page.locator('svg[data-qr-value]')).toBeVisible();
      await noSidewaysScroll(page, `the pass in ${lang} at ${width}px`);
      await scanA11y(page, testInfo, `pass ${lang} ${width}`);

      await page.goto(`/app/book${query}`);
      await expect(page.getByText(lang === 'hi' ? 'बुक करें' : 'Book', { exact: true }).first()).toBeVisible();
      await noSidewaysScroll(page, `Book in ${lang} at ${width}px`);
      await scanA11y(page, testInfo, `book ${lang} ${width}`);

      await page.goto(`/app/profile${query}`);
      await expect(page.getByTestId('language-switch')).toBeVisible();
      await noSidewaysScroll(page, `Profile in ${lang} at ${width}px`);
      await scanA11y(page, testInfo, `profile ${lang} ${width}`);
    });
  }
}
