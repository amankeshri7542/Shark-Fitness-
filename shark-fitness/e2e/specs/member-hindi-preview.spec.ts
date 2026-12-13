import { expect, test } from '../support/fixtures';
import { signInToMemberApp } from '../support/demo';

/**
 * The i18n foundation, end to end (docs/adr/0005-i18n-foundation.md): Hindi
 * is a scaffold, so a member gets English unless Hindi is asked for by name,
 * and asking lasts for that tab only. When it is asked for, the app frame is
 * in Hindi, the document says so, Devanagari is not letter-spaced and nothing
 * overflows a phone.
 */
test('Hindi is a preview: only on request, only for the tab, and the frame holds at phone width @member', async ({ page, context }) => {
  // A browser that prefers Hindi still gets English while Hindi is a scaffold.
  await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['hi-IN', 'en-IN'] }));
  await signInToMemberApp(page);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-IN');

  // Asked for explicitly: the frame is in Hindi.
  await page.goto('/app/?lang=hi');
  const nav = page.getByRole('navigation', { name: 'मुख्य' });
  await expect(nav).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi-IN');
  await expect(nav.getByRole('link')).toHaveText(['आज', 'पास', 'ट्रेनिंग', 'प्रगति', 'समुदाय']);
  await expect(page.getByRole('link', { name: 'आपकी प्रोफ़ाइल और सेटिंग्स' })).toBeVisible();

  // Devanagari set solid, and the frame fits the phone.
  const spacing = await nav.getByRole('link').first().locator('span').last().evaluate((el) => getComputedStyle(el).letterSpacing);
  expect(spacing).toBe('normal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // It stays Hindi while moving around this tab, without the parameter…
  await page.getByRole('link', { name: 'आपकी प्रोफ़ाइल और सेटिंग्स' }).click();
  await expect(page.getByRole('navigation', { name: 'और' }).getByRole('link', { name: /बिलिंग/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'मुख्य' })).toBeVisible();

  // …and a new tab is English again: the choice was never saved to the device.
  const second = await context.newPage();
  await second.goto('/app/');
  await expect(second.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(second.locator('html')).toHaveAttribute('lang', 'en-IN');
  expect(await second.evaluate(() => localStorage.getItem('shark.member.locale'))).toBeNull();

  // A value that is not one of our languages is ignored.
  await second.goto('/app/?lang=%3Cscript%3Ealert(1)%3C/script%3E');
  await expect(second.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(second.locator('html')).toHaveAttribute('lang', 'en-IN');
});
