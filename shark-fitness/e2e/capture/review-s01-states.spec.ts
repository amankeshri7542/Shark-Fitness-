import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { clientAddress, test } from '../support/fixtures';
import { STAFF, signInToConsoleAs, signInToMemberApp } from '../support/demo';
import { OWNER_STATE } from '../support/paths';

/** S01 review, second pass: forced loading/error/empty states and two tap counts. */
const SHOTS = process.env.SHARK_REVIEW_SHOTS ? resolve(process.env.SHARK_REVIEW_SHOTS) : null;
const DATA = process.env.SHARK_REVIEW_DATA ? resolve(process.env.SHARK_REVIEW_DATA) : null;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'Something failed on our side.', requestId: 'req_review_500' } }) };

function log(entry: Record<string, unknown>): void {
  appendFileSync(DATA!, `${JSON.stringify(entry)}\n`);
}

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    log({ kind: 'step-error', name, error: String(error).slice(0, 600) });
  }
}

async function settle(page: Page, ms = 600): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(ms);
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


async function capture(page: Page, role: string, screen: string, width: number, axe = true): Promise<void> {
  const file = `review-${role}-${screen}-${width}.png`;
  await page.screenshot({ path: resolve(SHOTS!, file), animations: 'disabled' });
  const state = await page.evaluate(() => ({
    url: location.pathname + location.search,
    alerts: [...document.querySelectorAll('[role="alert"], [role="status"]')].map((e) => (e as HTMLElement).innerText.trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 6),
    buttons: [...document.querySelectorAll('main button, [data-screen] button, button')].map((b) => (b as HTMLElement).innerText.trim()).filter(Boolean).slice(-12),
    ariaBusy: document.querySelectorAll('[aria-busy="true"]').length,
    srOnly: [...document.querySelectorAll('.sr-only')].map((e) => (e as HTMLElement).textContent?.trim()).filter(Boolean).slice(0, 6),
    skeletonish: document.querySelectorAll('[class*="skeleton" i], [data-skeleton], .animate-pulse, [class*="sf-skel" i]').length,
    text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 700),
  }));
  let violations: unknown[] = [];
  if (axe) {
    const result = await new AxeBuilder({ page }).withTags(TAGS).analyze().catch(() => null);
    violations = (result?.violations ?? []).map((v) => ({ id: v.id, nodes: v.nodes.length, samples: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  }
  log({ kind: 'state', file, role, screen, width, ...state, violations });
}

async function contextFor(browser: Browser, width: number, height: number, seed: string, storageState?: string): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: process.env.SHARK_E2E_BASE_URL,
    viewport: { width, height },
    deviceScaleFactor: width < 768 ? 2 : 1,
    isMobile: width < 768,
    hasTouch: width < 768,
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    storageState,
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress(`review2:${seed}:${width}:${Math.random()}`) },
    serviceWorkers: 'block',
  });
}

test.describe('S01 review states', () => {
  test.skip(!SHOTS || !DATA, 'SHARK_REVIEW_SHOTS / SHARK_REVIEW_DATA not set');
  test.describe.configure({ mode: 'default', timeout: 420_000 });
  test.beforeAll(() => mkdirSync(SHOTS!, { recursive: true }));

  test('member states at 360', async ({ browser }) => {
    const context = await contextFor(browser, 360, 800, 'member');
    const page = await context.newPage();
    await signInToMemberApp(page);

    // Loading: Book never opened on this device, so nothing saved to show.
    await step('book loading', async () => {
      await page.route('**/v1/member/schedule**', async (route) => {
        await new Promise((r) => setTimeout(r, 7000));
        await route.continue().catch(() => undefined);
      });
      await page.getByRole('link', { name: /book a class/i }).first().click();
      await page.waitForTimeout(1500);
      await capture(page, 'member', 'book-loading', 360);
      await page.unroute('**/v1/member/schedule**');
    });

    // Error: Progress never opened on this device; the API answers 500 every time.
    await step('progress error', async () => {
      await page.route('**/v1/member/progress**', (route) => route.fulfill(FAIL));
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /depth|progress/i }).click();
      await page.getByText(/could not|did not|try again/i).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(500);
      await capture(page, 'member', 'progress-error', 360);
      await page.unroute('**/v1/member/progress**');
    });

    // Empty: no notifications.
    await step('notifications empty', async () => {
      await page.route('**/v1/me/notifications', (route) =>
        route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], unread: 0 }) }) : route.continue(),
      );
      await page.goto('/app/notifications');
      await page.getByText('Nothing to read').waitFor({ timeout: 15_000 }).catch(() => undefined);
      await capture(page, 'member', 'notifications-empty', 360);
      await page.unroute('**/v1/me/notifications');
    });

    // 403 on a member screen.
    await step('train 403', async () => {
      await page.route('**/v1/member/training/plan**', (route) =>
        route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'forbidden', message: 'Your plan does not include training programmes.', requestId: 'req_review_403' } }) }),
      );
      await page.evaluate(() => indexedDB.databases().then((dbs) => dbs.forEach((d) => d.name && /cache|query/i.test(d.name) && indexedDB.deleteDatabase(d.name))));
      await page.goto('/app/train');
      await page.waitForTimeout(4000);
      await capture(page, 'member', 'train-403', 360);
      await page.unroute('**/v1/member/training/plan**');
    });
    await context.close();
  });

  test('console states and tap counts at 1440', async ({ browser }) => {
    const context = await contextFor(browser, 1440, 900, 'owner', OWNER_STATE);
    const page = await context.newPage();
    await page.goto('/admin/');
    await page.getByRole('navigation', { name: 'Modules' }).waitFor();

    // Loading: Billing reached from the rail with the API slow.
    await step('billing loading', async () => {
      await page.route('**/v1/admin/billing/**', async (route) => {
        await new Promise((r) => setTimeout(r, 7000));
        await route.continue().catch(() => undefined);
      });
      await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Billing' }).click();
      await page.waitForTimeout(1500);
      await capture(page, 'owner', 'billing-loading', 1440);
      await page.unroute('**/v1/admin/billing/**');
    });

    // Error: Reports, the API answering 500 every time.
    await step('reports error', async () => {
      await page.route('**/v1/admin/reports/**', (route) => route.fulfill(FAIL));
      await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Reports' }).click();
      await page.getByText(/could not|did not|try again/i).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(500);
      await capture(page, 'owner', 'reports-error', 1440);
      await page.unroute('**/v1/admin/reports/**');
    });

    // Tap count: record payment from the Command Center, via the rail.
    await step('record payment', async () => {
      await page.goto('/admin/');
      await page.getByRole('navigation', { name: 'Modules' }).waitFor();
      let taps = 0;
      await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Billing' }).click();
      taps++;
      await page.waitForURL(/\/admin\/billing/);
      await page.locator('tbody tr').first().waitFor();
      // The first invoice with something due (scan, no tap).
      const rows = page.locator('tbody tr');
      const count = await rows.count();
      let opened = false;
      for (let i = 0; i < count && !opened; i++) {
        const due = (await rows.nth(i).locator('td').last().innerText()).trim();
        if (/₹/.test(due) && !/^₹0\.00$/.test(due)) {
          await rows.nth(i).locator('button').first().click();
          taps++;
          opened = true;
        }
      }
      const record = page.getByRole('button', { name: 'Record payment' }).first();
      await record.waitFor({ timeout: 10_000 });
      await record.click();
      taps++;
      const dialog = page.getByRole('dialog', { name: 'Record payment' });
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
      await capture(page, 'owner', 'record-payment', 1440);
      await dialog.getByRole('button', { name: 'Record payment' }).click();
      taps++;
      await page.waitForTimeout(1500);
      const recorded = (await page.getByRole('dialog', { name: 'Record payment' }).count()) === 0;
      log({ kind: 'taps', task: 'record payment (owner: rail Billing → invoice → Record payment → verify → submit)', width: 1440, taps, prefilled, recorded });
      await capture(page, 'owner', 'record-payment-after', 1440, false);
    });

    // Tap count: the same through the command palette.
    await step('record payment palette', async () => {
      await page.goto('/admin/');
      await page.getByRole('navigation', { name: 'Modules' }).waitFor();
      await page.getByRole('button', { name: /search/i }).first().click();
      await page.waitForTimeout(500);
      await capture(page, 'owner', 'palette', 1440, false);
      await page.keyboard.press('Escape');
    });
    await context.close();
  });

  test('reception check-in tap count at 360', async ({ browser }) => {
    const context = await contextFor(browser, 360, 800, 'reception');
    const page = await context.newPage();
    await signInToConsoleAs(page, STAFF.reception, '/admin/');
    await step('desk check-in', async () => {
      let taps = 0;
      await page.getByRole('navigation', { name: 'Modules' }).getByRole('link', { name: 'Floor' }).click();
      taps++;
      await page.waitForURL(/\/admin\/floor/);
      const find = page.getByLabel('Find a member');
      await find.click();
      taps++;
      let used = '';
      for (const query of ['Ira', 'Farah', 'SF-401', 'SF-402', 'Kumar', 'Sharma', 'Rao', 'Singh']) {
        await find.fill(query);
        await page.waitForTimeout(1500);
        if (await page.getByRole('button', { name: 'Check in' }).count()) {
          used = query;
          break;
        }
      }
      await capture(page, 'reception', 'floor-search', 360);
      let result = '';
      if (used) {
        await page.getByRole('button', { name: 'Check in' }).first().click();
        taps++;
        await page.waitForTimeout(1500);
        result = (await page.locator('[role="status"], [role="alert"]').allInnerTexts()).join(' | ').slice(0, 300);
      }
      log({ kind: 'taps', task: 'reception desk check-in by name (rail Floor → field → Check in)', width: 360, taps, used, result });
      await capture(page, 'reception', 'floor-checked-in', 360, false);
    });
    await context.close();
  });
  test('console remainder at 1440', async ({ browser }) => {
    test.setTimeout(900_000);
    const owner = await contextFor(browser, 1440, 900, 'owner-rest', OWNER_STATE);
    const page = await owner.newPage();
    await step('owner reports', async () => {
      await page.goto('/admin/reports?tab=revenue');
      await look(page, 'owner', 'reports-revenue', 1440);
      await page.goto('/admin/reports?tab=attendance');
      await look(page, 'owner', 'reports-attendance', 1440, { axe: false });
    });
    await step('owner schedule', async () => {
      await page.goto('/admin/schedule');
      await look(page, 'owner', 'schedule', 1440, { axe: false });
    });
    await owner.close();

    for (const [role, email, routes] of [
      ['reception', STAFF.reception, [['command-center', '/admin/'], ['floor', '/admin/floor'], ['billing', '/admin/billing'], ['members', '/admin/members'], ['reports-no-permission', '/admin/reports']]],
      ['trainer', STAFF.coach, [['command-center', '/admin/'], ['floor', '/admin/floor'], ['members', '/admin/members'], ['billing-no-permission', '/admin/billing']]],
    ] as const) {
      const context = await contextFor(browser, 1440, 900, role);
      const desk = await context.newPage();
      await signInToConsoleAs(desk, email, '/admin/');
      for (const [screen, path] of routes) {
        await step(`${role} ${screen}`, async () => {
          await desk.goto(path);
          await look(desk, role, screen, 1440, { axe: screen.includes('permission') || screen === 'floor' });
        });
      }
      await context.close();
    }
  });
  test('trainer no-permission billing at 1440', async ({ browser }) => {
    const context = await contextFor(browser, 1440, 900, 'trainer2');
    const page = await context.newPage();
    await signInToConsoleAs(page, STAFF.coach, '/admin/');
    await step('trainer billing', async () => {
      await page.goto('/admin/billing');
      await page.getByText(/not available to your role/i).first().waitFor({ timeout: 20_000 });
      await look(page, 'trainer', 'billing-no-permission', 1440);
    });
    await context.close();
  });
  test('member hindi offline banner', async ({ browser }) => {
    for (const width of [360, 1440]) {
      const context = await contextFor(browser, width, width < 768 ? 800 : 900, `hi-offline-${width}`);
      const page = await context.newPage();
      await signInToMemberApp(page);
      await step(`hindi offline ${width}`, async () => {
        await page.goto('/app/?lang=hi');
        await page.getByRole('navigation', { name: 'मुख्य' }).waitFor();
        await settle(page, 800);
        await context.setOffline(true);
        await page.getByText(/ऑफ़लाइन —/).first().waitFor({ timeout: 10_000 });
        await page.waitForTimeout(600);
        const banner = await page.getByText(/ऑफ़लाइन —/).first().evaluate((el) => {
          const box = el.getBoundingClientRect();
          const parent = el.parentElement!.getBoundingClientRect();
          return { text: (el as HTMLElement).innerText, w: Math.round(box.width), h: Math.round(box.height), parentW: Math.round(parent.width), scroll: [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight] };
        });
        log({ kind: 'hindi-offline', width, banner });
        await look(page, 'member', 'offline-hi', width, { settleMs: 200, axe: false });
        await context.setOffline(false);
      });
      await context.close();
    }
  });
});
