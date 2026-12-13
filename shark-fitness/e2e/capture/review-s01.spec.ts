import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { clientAddress, test } from '../support/fixtures';
import { STAFF, signInToConsole, signInToConsoleAs, signInToMemberApp } from '../support/demo';

/**
 * S01 independent UX review capture. Not part of `pnpm e2e`. Writes
 * review-<role>-<screen>-<width>.png into SHARK_REVIEW_SHOTS and one JSON line
 * per observation into SHARK_REVIEW_DATA.
 */
const SHOTS = process.env.SHARK_REVIEW_SHOTS ? resolve(process.env.SHARK_REVIEW_SHOTS) : null;
const DATA = process.env.SHARK_REVIEW_DATA ? resolve(process.env.SHARK_REVIEW_DATA) : null;
const SIZES = [
  { width: 360, height: 800, tz: 'Asia/Kolkata' },
  // A laptop outside India: a time read in the device zone shows up as wrong here.
  { width: 1440, height: 900, tz: 'America/Los_Angeles' },
] as const;
type Size = (typeof SIZES)[number];
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

function log(entry: Record<string, unknown>): void {
  appendFileSync(DATA!, `${JSON.stringify(entry)}\n`);
}

async function settle(page: Page, ms = 600): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(ms);
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    log({ kind: 'step-error', name, error: String(error).slice(0, 600) });
  }
}

/** Screenshot, axe, text checks, overflow/clipping and frame target sizes. */
async function look(page: Page, role: string, screen: string, width: number, opts: { axe?: boolean; settleMs?: number } = {}): Promise<void> {
  await settle(page, opts.settleMs ?? 600);
  const file = `review-${role}-${screen}-${width}.png`;
  await page.screenshot({ path: resolve(SHOTS!, file), animations: 'disabled' });
  const measured = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    const text = document.body.innerText;
    const bad = [
      /Invalid Date/g,
      /NaN/g,
      /\bundefined\b/g,
      /\bnull\b/g,
      /\[object/g,
      /₹-/g,
      /-₹/g,
      /−₹0\.00/g,
      /₹−/g,
      /\d{4}-\d{2}-\d{2}T\d{2}/g,
      /\bGMT\b/g,
      /\bUTC\b/g,
    ].flatMap((re) => [...text.matchAll(re)].map((m) => text.slice(Math.max(0, m.index! - 30), m.index! + 30).replace(/\s+/g, ' ')));
    const isoDates = [...new Set([...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map((m) => m[0]))].slice(0, 10);
    const money = [...new Set([...text.matchAll(/[−-]?₹\s?[\d,]+(?:\.\d+)?/g)].map((m) => m[0]))].slice(0, 30);
    const times = [...new Set([...text.matchAll(/\b\d{1,2}:\d{2}(?:\s?[ap]m)?\b/gi)].map((m) => m[0]))].slice(0, 30);
    const dates = [
      ...new Set(
        [...text.matchAll(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?[a-z]*,?\s?\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?: \d{4})?(?:,? \d{1,2}:\d{2}(?: ?[ap]m)?)?/g)].map((m) => m[0].trim()),
      ),
    ].slice(0, 30);
    const clipped: string[] = [];
    const vclipped: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (el.children.length > 0) continue;
      const t = (el.innerText ?? '').trim();
      if (!t) continue;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue; // sr-only
      if (style.position === 'absolute' && style.clip !== 'auto') continue;
      if (el.scrollWidth > el.clientWidth + 1 && style.overflowX !== 'visible') clipped.push(t.slice(0, 50));
      if (el.scrollHeight > el.clientHeight + 1 && style.overflowY !== 'visible') vclipped.push(`${t.slice(0, 40)} (${el.scrollHeight}>${el.clientHeight})`);
    }
    const targets = [...document.querySelectorAll<HTMLElement>('nav a, nav button, header a, header button')]
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) };
      })
      .filter((t) => t.w > 0 && t.h > 0);
    return {
      url: location.pathname + location.search,
      lang: document.documentElement.lang,
      h1: [...document.querySelectorAll('h1')].map((h) => (h as HTMLElement).innerText.trim()).slice(0, 3),
      overflowPx: Math.max(0, root.scrollWidth - window.innerWidth),
      bad,
      money,
      isoDates,
      times,
      dates,
      clipped: [...new Set(clipped)].slice(0, 20),
      vclipped: [...new Set(vclipped)].slice(0, 20),
      smallTargets: targets.filter((t) => t.w < 44 || t.h < 44),
      text: text.replace(/\s+/g, ' ').slice(0, 1500),
    };
  });
  let violations: unknown[] = [];
  if (opts.axe !== false) {
    try {
      const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      violations = result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
        samples: v.nodes.slice(0, 4).map((n) => ({
          target: n.target.join(' '),
          html: n.html.slice(0, 140),
          data: (n.any[0]?.data as Record<string, unknown> | undefined) ?? null,
        })),
      }));
    } catch (error) {
      violations = [{ id: 'axe-failed', error: String(error).slice(0, 200) }];
    }
  }
  log({ kind: 'screen', file, role, screen, width, ...measured, violations });
}

/** Tab through the first stops; record name, focus style and whether a sticky bar covers it. */
async function tabWalk(page: Page, role: string, screen: string, width: number, stops: number): Promise<void> {
  await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => undefined);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: unknown[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(80);
    seen.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return { name: '(body)' };
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const cx = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
        const cy = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
        const top = document.elementFromPoint(cx, cy);
        return {
          tag: el.tagName.toLowerCase(),
          name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40),
          outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
          boxShadow: s.boxShadow === 'none' ? null : s.boxShadow.slice(0, 60),
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
          inView: r.bottom > 0 && r.top < window.innerHeight,
          obscured: top ? !(el === top || el.contains(top) || top.contains(el)) : null,
        };
      }),
    );
  }
  log({ kind: 'tab', role, screen, width, stops: seen });
  await page.screenshot({ path: resolve(SHOTS!, `review-${role}-${screen}-keyboard-${width}.png`), animations: 'disabled' });
}

async function contextFor(browser: Browser, size: Size, seed: string): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: process.env.SHARK_E2E_BASE_URL,
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.width < 768 ? 2 : 1,
    isMobile: size.width < 768,
    hasTouch: size.width < 768,
    timezoneId: size.tz,
    locale: 'en-IN',
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress(`review:${seed}:${size.width}:${Math.random()}`) },
    serviceWorkers: 'block',
  });
}

test.describe('S01 review', () => {
  test.skip(!SHOTS || !DATA, 'SHARK_REVIEW_SHOTS / SHARK_REVIEW_DATA not set');
  test.describe.configure({ mode: 'serial', timeout: 600_000 });
  test.beforeAll(() => mkdirSync(SHOTS!, { recursive: true }));

  for (const size of SIZES) {
    test(`member at ${size.width}`, async ({ browser }) => {
      const w = size.width;
      const context = await contextFor(browser, size, 'member');
      const page = await context.newPage();
      page.on('pageerror', (e) => log({ kind: 'pageerror', role: 'member', width: w, url: page.url(), error: String(e).slice(0, 300) }));

      await step('sign-in', async () => {
        await page.goto('/app/sign-in');
        await look(page, 'member', 'sign-in', w);
      });
      await signInToMemberApp(page);
      await step('home', async () => {
        await look(page, 'member', 'home', w);
        if (w === 1440) await tabWalk(page, 'member', 'home', w, 14);
      });

      // Tap count: check-in pass from Home.
      await step('pass', async () => {
        await page.goto('/app/');
        await page.getByRole('navigation', { name: 'Main' }).waitFor();
        let taps = 0;
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /pass/i }).click();
        taps++;
        await page.waitForURL(/\/app\/pass/);
        await settle(page, 1200);
        const hasCode = await page.locator('canvas, svg[aria-label], img[alt*="code" i], [aria-label*="code" i], [data-testid*="code" i]').count();
        log({ kind: 'taps', task: 'member check-in pass', width: w, taps, hasCode, text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300) });
        await look(page, 'member', 'pass', w);
      });

      await step('train', async () => {
        await page.goto('/app/train');
        await look(page, 'member', 'train', w);
      });
      await step('progress', async () => {
        await page.goto('/app/progress');
        await look(page, 'member', 'progress', w);
      });

      // Tap count: book a class from Home.
      await step('book', async () => {
        await page.goto('/app/');
        await page.getByRole('navigation', { name: 'Main' }).waitFor();
        await settle(page);
        let taps = 0;
        const bookLink = page.getByRole('link', { name: /bookings|book a class|^book/i }).first();
        await bookLink.click();
        taps++;
        await page.waitForURL(/\/app\/book/);
        await settle(page);
        await look(page, 'member', 'book', w);
        const book = page.getByRole('button', { name: /^Book$/ }).first();
        let booked = false;
        if (await book.count()) {
          await book.click();
          taps++;
          await page.waitForTimeout(800);
          const confirm = page.getByRole('button', { name: /^Book ·|Confirm|^Book$/ }).filter({ hasNot: page.locator('[disabled]') });
          const dialog = page.getByRole('dialog');
          if (await dialog.count()) {
            await dialog.getByRole('button', { name: /^Book|Confirm/ }).first().click();
            taps++;
          }
          await settle(page, 800);
          booked = (await page.getByRole('button', { name: /^Cancel$/ }).count()) > 0 || /booked/i.test(await page.locator('body').innerText());
          void confirm;
        }
        log({ kind: 'taps', task: 'member book a class', width: w, taps, booked });
        await look(page, 'member', 'book-after', w, { axe: false });
      });

      await step('workout', async () => {
        await page.goto('/app/workout');
        await look(page, 'member', 'workout', w);
      });
      await step('billing', async () => {
        await page.goto('/app/billing');
        await look(page, 'member', 'billing', w);
        await page.mouse.wheel(0, 900);
        await page.locator('main, [data-scroll], .overflow-y-auto').first().evaluate((el) => el.scrollBy(0, 900)).catch(() => undefined);
        await look(page, 'member', 'billing-scrolled', w, { axe: false });
      });
      await step('notifications', async () => {
        await page.goto('/app/notifications');
        await look(page, 'member', 'notifications', w);
      });
      await step('pack', async () => {
        await page.goto('/app/pack');
        await look(page, 'member', 'pack', w);
      });
      await step('profile-more', async () => {
        await page.goto('/app/profile');
        const more = page.getByRole('navigation', { name: 'More' });
        await more.scrollIntoViewIfNeeded();
        await look(page, 'member', 'profile-more', w);
        const rows = await more.locator('a, button').evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return { name: (el as HTMLElement).innerText.split('\n')[0], w: Math.round(r.width), h: Math.round(r.height) };
          }),
        );
        const nav = await page.getByRole('navigation', { name: 'Main' }).locator('a').evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return { name: (el as HTMLElement).innerText.trim(), w: Math.round(r.width), h: Math.round(r.height) };
          }),
        );
        log({ kind: 'targets', role: 'member', width: w, more: rows, bottomNav: nav });
      });

      // Forced states: Progress fails (500), Book is slow (loading).
      await step('progress-error', async () => {
        await page.route('**/v1/member/progress**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'Boom', requestId: 'req_review_500' } }) }));
        await page.goto('/app/progress');
        await settle(page, 1500);
        await look(page, 'member', 'progress-error', w);
        await page.unroute('**/v1/member/progress**');
      });
      await step('book-loading', async () => {
        await page.route('**/v1/member/schedule**', async (route) => {
          await new Promise((r) => setTimeout(r, 6000));
          await route.continue().catch(() => undefined);
        });
        await page.goto('/app/book');
        await page.waitForTimeout(1500);
        await page.screenshot({ path: resolve(SHOTS!, `review-member-book-loading-${w}.png`), animations: 'disabled' });
        const busy = await page.evaluate(() => ({
          ariaBusy: document.querySelectorAll('[aria-busy="true"]').length,
          skeletons: document.querySelectorAll('[class*="skeleton" i], [data-skeleton], .animate-pulse').length,
          status: [...document.querySelectorAll('[role="status"], .sr-only')].map((e) => (e as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 5),
          text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300),
        }));
        log({ kind: 'loading', role: 'member', screen: 'book', width: w, ...busy });
        await page.unroute('**/v1/member/schedule**');
      });

      // Offline banner (English).
      await step('offline', async () => {
        await page.goto('/app/');
        await page.getByRole('navigation', { name: 'Main' }).waitFor();
        await settle(page);
        await context.setOffline(true);
        await page.waitForTimeout(1200);
        await look(page, 'member', 'offline', w, { settleMs: 300 });
        await context.setOffline(false);
        await page.waitForTimeout(800);
      });

      // Hindi preview.
      await step('hindi', async () => {
        await page.goto('/app/?lang=hi');
        await page.getByRole('navigation', { name: 'मुख्य' }).waitFor();
        await look(page, 'member', 'home-hi', w);
        await page.goto('/app/profile');
        await page.getByRole('navigation', { name: 'और' }).scrollIntoViewIfNeeded();
        await look(page, 'member', 'profile-more-hi', w);
        const nav = await page.getByRole('navigation', { name: 'मुख्य' }).locator('a').evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            const label = el.querySelector('span:last-child') as HTMLElement | null;
            return {
              name: (el as HTMLElement).innerText.trim(),
              w: Math.round(r.width),
              h: Math.round(r.height),
              labelScroll: label ? [label.scrollWidth, label.clientWidth, label.scrollHeight, label.clientHeight] : null,
              letterSpacing: label ? getComputedStyle(label).letterSpacing : null,
            };
          }),
        );
        log({ kind: 'targets', role: 'member-hi', width: w, bottomNav: nav });
        await page.goto('/app/pass');
        await look(page, 'member', 'pass-hi', w);
        await page.goto('/app/billing');
        await look(page, 'member', 'billing-hi', w);
        await context.setOffline(true);
        await page.goto('/app/').catch(() => undefined);
        await page.waitForTimeout(1500);
        await look(page, 'member', 'offline-hi', w, { settleMs: 300 });
        await context.setOffline(false);
      });
      await context.close();
    });

    test(`owner console at ${size.width}`, async ({ browser }) => {
      const w = size.width;
      const context = await contextFor(browser, size, 'owner');
      const page = await context.newPage();
      page.on('pageerror', (e) => log({ kind: 'pageerror', role: 'owner', width: w, url: page.url(), error: String(e).slice(0, 300) }));
      await step('owner sign-in', async () => {
        await page.goto('/admin/sign-in');
        await look(page, 'owner', 'sign-in', w);
      });
      await signInToConsole(page);
      await step('command', async () => {
        await look(page, 'owner', 'command-center', w);
        if (w === 1440) await tabWalk(page, 'owner', 'command-center', w, 12);
      });
      // Tap count: record payment from the Command Center.
      await step('billing + record payment', async () => {
        await page.goto('/admin/');
        await page.getByRole('navigation', { name: 'Modules' }).waitFor();
        let taps = 0;
        await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Billing' }).click();
        taps++;
        await page.waitForURL(/\/admin\/billing/);
        await look(page, 'owner', 'billing', w);
        // An open invoice with something due.
        const due = page.getByRole('button', { name: /^outstanding$/i }).first();
        if (await due.count()) {
          await due.click();
          await settle(page);
        }
        const row = page.locator('tbody tr').first();
        await row.locator('button').first().click();
        taps++;
        await settle(page);
        await look(page, 'owner', 'invoice', w);
        const record = page.getByRole('button', { name: 'Record payment' }).first();
        if (await record.count()) {
          await record.click();
          taps++;
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          const amount = dialog.getByLabel('Amount (₹)');
          const prefilled = await amount.inputValue();
          if (!prefilled) {
            await amount.click();
            taps++;
            await amount.fill('100');
          }
          await dialog.getByRole('checkbox').check();
          taps++;
          await look(page, 'owner', 'record-payment', w);
          await dialog.getByRole('button', { name: 'Record payment' }).click();
          taps++;
          await settle(page, 1000);
          const recorded = (await page.getByRole('dialog').count()) === 0;
          log({ kind: 'taps', task: 'record payment (owner, rail → invoice → sheet)', width: w, taps, prefilled, recorded });
        } else {
          log({ kind: 'taps', task: 'record payment', width: w, taps, note: 'no Record payment button on first invoice' });
        }
        await look(page, 'owner', 'invoice-after', w, { axe: false });
      });
      await step('floor', async () => {
        await page.goto('/admin/floor');
        await look(page, 'owner', 'floor', w);
      });
      await step('members', async () => {
        await page.goto('/admin/members');
        await look(page, 'owner', 'members', w);
      });
      await step('commission', async () => {
        await page.goto('/admin/staff?tab=commission');
        await look(page, 'owner', 'commission', w);
      });
      await step('store', async () => {
        await page.goto('/admin/store?tab=register');
        await look(page, 'owner', 'store-register', w);
        await page.goto('/admin/store?tab=orders');
        await look(page, 'owner', 'store-orders', w);
        await page.goto('/admin/store?tab=insights');
        await look(page, 'owner', 'store-insights', w);
      });
      await step('reports', async () => {
        await page.goto('/admin/reports?tab=revenue');
        await look(page, 'owner', 'reports-revenue', w);
        await page.goto('/admin/reports?tab=attendance');
        await look(page, 'owner', 'reports-attendance', w);
      });
      await step('schedule', async () => {
        await page.goto('/admin/schedule');
        await look(page, 'owner', 'schedule', w);
      });
      await step('reports-error', async () => {
        await page.route('**/v1/admin/reports/**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'Boom', requestId: 'req_review_500' } }) }));
        await page.goto('/admin/reports?tab=revenue');
        await settle(page, 1500);
        await look(page, 'owner', 'reports-error', w);
        await page.unroute('**/v1/admin/reports/**');
      });
      await step('billing-loading', async () => {
        await page.route('**/v1/admin/billing/**', async (route) => {
          await new Promise((r) => setTimeout(r, 6000));
          await route.continue().catch(() => undefined);
        });
        await page.goto('/admin/billing');
        await page.waitForTimeout(1800);
        await page.screenshot({ path: resolve(SHOTS!, `review-owner-billing-loading-${w}.png`), animations: 'disabled' });
        const busy = await page.evaluate(() => ({
          ariaBusy: document.querySelectorAll('[aria-busy="true"]').length,
          skeletons: document.querySelectorAll('[class*="skeleton" i], [data-skeleton], .animate-pulse').length,
          text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300),
        }));
        log({ kind: 'loading', role: 'owner', screen: 'billing', width: w, ...busy });
        await page.unroute('**/v1/admin/billing/**');
      });
      await step('offline', async () => {
        await page.goto('/admin/');
        await settle(page);
        await context.setOffline(true);
        await page.waitForTimeout(1500);
        await look(page, 'owner', 'offline', w, { settleMs: 300 });
        await context.setOffline(false);
      });
      await context.close();
    });

    test(`reception console at ${size.width}`, async ({ browser }) => {
      const w = size.width;
      const context = await contextFor(browser, size, 'reception');
      const page = await context.newPage();
      page.on('pageerror', (e) => log({ kind: 'pageerror', role: 'reception', width: w, url: page.url(), error: String(e).slice(0, 300) }));
      await signInToConsoleAs(page, STAFF.reception, '/admin/');
      await step('reception command', async () => {
        await look(page, 'reception', 'command-center', w);
      });
      // Tap count: desk check-in from the role home.
      await step('reception check-in', async () => {
        let taps = 0;
        await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Floor' }).click();
        taps++;
        await page.waitForURL(/\/admin\/floor/);
        await settle(page);
        await look(page, 'reception', 'floor', w);
        const find = page.getByLabel('Find a member');
        await find.click();
        taps++;
        await find.fill('Priya');
        await settle(page, 800);
        const button = page.getByRole('button', { name: 'Check in' }).first();
        let checked = false;
        if (await button.count()) {
          await button.click();
          taps++;
          await settle(page, 800);
          checked = true;
        }
        log({ kind: 'taps', task: 'reception desk check-in (by name)', width: w, taps, checked });
        await look(page, 'reception', 'floor-after-checkin', w, { axe: false });
      });
      await step('reception billing', async () => {
        await page.goto('/admin/billing');
        await look(page, 'reception', 'billing', w);
      });
      await step('reception members', async () => {
        await page.goto('/admin/members');
        await look(page, 'reception', 'members', w);
      });
      await step('reception no-permission reports', async () => {
        await page.goto('/admin/reports');
        await look(page, 'reception', 'reports-no-permission', w);
      });
      await step('reception no-permission commission', async () => {
        await page.goto('/admin/staff?tab=commission');
        await look(page, 'reception', 'staff-no-permission', w);
      });
      await context.close();
    });

    test(`trainer console at ${size.width}`, async ({ browser }) => {
      const w = size.width;
      const context = await contextFor(browser, size, 'trainer');
      const page = await context.newPage();
      page.on('pageerror', (e) => log({ kind: 'pageerror', role: 'trainer', width: w, url: page.url(), error: String(e).slice(0, 300) }));
      await signInToConsoleAs(page, STAFF.coach, '/admin/');
      await step('trainer command', async () => {
        await look(page, 'trainer', 'command-center', w);
        const rail = await page.getByRole('navigation', { name: 'Modules' }).locator('a').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
        log({ kind: 'rail', role: 'trainer', width: w, rail });
      });
      await step('trainer floor', async () => {
        await page.goto('/admin/floor');
        await look(page, 'trainer', 'floor', w);
      });
      await step('trainer members', async () => {
        await page.goto('/admin/members');
        await look(page, 'trainer', 'members', w);
      });
      await step('trainer no-permission billing', async () => {
        await page.goto('/admin/billing');
        await look(page, 'trainer', 'billing-no-permission', w);
      });
      await step('trainer no-permission store', async () => {
        await page.goto('/admin/store');
        await look(page, 'trainer', 'store-no-permission', w);
      });
      await context.close();
    });
  }
});
