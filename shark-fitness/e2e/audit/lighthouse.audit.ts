import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, test, type BrowserContext } from '@playwright/test';
import { ADMIN_ROUTES, MEMBER_ROUTES, WEBSITE_ROUTES, type AuditRoute } from './routes';
import { wrongPage } from './lib/landed.mjs';
import { writeData, writeRaw } from './lib/out';
import { readIds, resolvePath, storageStateFor } from './lib/session';

/**
 * Lighthouse (performance, accessibility, best practices, SEO) for every
 * website page, the member app's Home, Pass, Book and Workout, and the console's
 * sign-in and Command Center. Lighthouse is run with `pnpm dlx` at a pinned
 * version (the one P03 measured with) rather than added to the lockfile: it is
 * a large tool used by this audit only. Without network access to fetch it the
 * results are recorded as skipped, with the reason, and the audit continues.
 *
 * Signed-in pages (S12, K-160). Until S12 the saved session went to Lighthouse
 * only as a Cookie header. That is enough for the console, but not for the
 * member app: it restores a session only when `localStorage` holds its
 * sign-in hint (`shark.member.has-session`), which a fresh Lighthouse profile
 * never has, so all four member pages redirected to Sign in and the sign-in
 * screen was scored under their names. Now each page gets its own Chromium
 * (Playwright's build) with an empty profile and a debugging port. The saved
 * browser state (cookies and localStorage) is written into that profile over
 * CDP before Lighthouse attaches to the same browser with `--port`. Lighthouse
 * still resets the origin's caches and service workers before it loads the
 * page (it keeps cookies and localStorage), so the load stays cold.
 *
 * And the report must show that Lighthouse ended on the page it was asked for
 * (`finalDisplayedUrl`, lib/landed.mjs). A page that redirected, to sign-in or
 * anywhere else, is recorded as not measured with the reason, never scored
 * under the wrong name, and the floors check (scripts/lighthouse-floors.mjs)
 * fails on it.
 */

const LIGHTHOUSE = 'lighthouse@13.6.0';

const TARGETS: Array<{ route: AuditRoute; preset: 'mobile' | 'desktop' }> = [
  ...WEBSITE_ROUTES.filter((r) => r.slug !== 'not-found').map((route) => ({ route, preset: 'mobile' as const })),
  ...MEMBER_ROUTES.filter((r) => ['home', 'pass', 'book', 'workout'].includes(r.slug)).map((route) => ({ route, preset: 'mobile' as const })),
  ...ADMIN_ROUTES.filter((r) => ['sign-in', 'command-center'].includes(r.slug)).map((route) => ({ route, preset: 'desktop' as const })),
];

export interface LighthouseResult {
  app: string;
  slug: string;
  url: string;
  preset: string;
  scores?: Record<string, number | null>;
  metrics?: Record<string, number | null>;
  failedAudits?: Array<{ id: string; title: string; score: number | null }>;
  skipped?: string;
}

/**
 * The flags chrome-launcher gives the Chrome it launches for Lighthouse, so a
 * page measured in this browser is measured as before S12, plus headless and
 * no sandbox as the audit passed before.
 */
const CHROME_FLAGS = [
  '--headless=new',
  '--no-sandbox',
  // chrome-launcher's DEFAULT_FLAGS (chrome-launcher 1.2, as Lighthouse 13 launches Chrome).
  '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-client-side-phishing-detection',
  '--disable-sync',
  '--metrics-recording-only',
  '--disable-default-apps',
  '--mute-audio',
  '--no-default-browser-check',
  '--no-first-run',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-ipc-flooding-protection',
  '--password-store=basic',
  '--use-mock-keychain',
  '--force-fieldtrials=*BackgroundTracing/default/',
  '--disable-hang-monitor',
  '--disable-prompt-on-repost',
  '--disable-domain-reliability',
  '--propagate-iph-for-testing',
];

interface SavedState {
  cookies: Parameters<BrowserContext['addCookies']>[0];
  origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

/**
 * Starts Chromium with an empty profile and a debugging port and, for a
 * signed-in page, writes the saved session into its default profile: the
 * cookies, and each origin's localStorage from a blank document on that origin
 * that is answered here (no script, stylesheet or service worker of the app
 * loads, so nothing is cached before Lighthouse's own load). Playwright then
 * disconnects (over CDP, `close()` only closes the connection) and leaves the
 * browser to Lighthouse. `stop()` ends the browser and removes the profile.
 */
async function startChromium(statePath: string | undefined): Promise<{ port: number; stop: () => Promise<void> }> {
  const profile = mkdtempSync(join(tmpdir(), 'sf-audit-lh-profile-'));
  const child = spawn(chromium.executablePath(), [...CHROME_FLAGS, `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      await exited;
      clearTimeout(timer);
    }
    // Chromium's helper processes can still be writing into the profile for a
    // moment after the main process exits (ENOTEMPTY on CI), so removal retries.
    // A profile left in the temp folder costs disk space, not a wrong score, so
    // a removal that still fails is reported and does not fail the audit.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.warn(`could not remove the Lighthouse profile ${profile}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    const port = await new Promise<number>((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error(`Chromium opened no debugging port within 30 s: ${log.slice(-500)}`)), 30_000);
      child.stderr.on('data', (chunk) => {
        log = (log + String(chunk)).slice(-4_000);
        const listening = /DevTools listening on ws:\/\/[^/]*:(\d+)\//.exec(log);
        if (listening) {
          clearTimeout(timer);
          resolve(Number(listening[1]));
        }
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited (${code ?? signal}) before opening its debugging port: ${log.slice(-500)}`));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    if (statePath) {
      const state = JSON.parse(readFileSync(statePath, 'utf8')) as SavedState;
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      try {
        const context = browser.contexts()[0];
        if (!context) throw new Error('Chromium over CDP has no default context to sign in');
        await context.addCookies(state.cookies);
        for (const { origin, localStorage: entries } of state.origins ?? []) {
          if (entries.length === 0) continue;
          const page = await context.newPage();
          const blank = `${origin}/__sf-audit-seed`;
          await page.route(blank, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' }));
          await page.goto(blank);
          await page.evaluate((items) => {
            for (const { name, value } of items) window.localStorage.setItem(name, value);
          }, entries);
          await page.close();
        }
      } finally {
        await browser.close();
      }
    }
    return { port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function run(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn('pnpm', ['dlx', LIGHTHOUSE, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += String(d)));
    child.stderr.on('data', (d) => (output += String(d)));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, output: output.slice(-2_000) });
    });
  });
}

test('Lighthouse: website pages, member Home/Pass/Book/Workout, console sign-in and Command Center', async () => {
  const baseURL = process.env.SHARK_E2E_BASE_URL!;
  const ids = readIds();
  const results: LighthouseResult[] = [];
  if (process.env.SHARK_AUDIT_LIGHTHOUSE === 'off') {
    // Recorded, so the report says "not run" instead of showing stale scores.
    writeData('lighthouse', TARGETS.map(({ route, preset }) => ({ app: route.app, slug: route.slug, url: route.path, preset, skipped: 'switched off (SHARK_AUDIT_LIGHTHOUSE=off)' })));
    return;
  }
  // Lighthouse attaches to the browser on --port; CHROME_PATH only keeps chrome-launcher
  // from searching for an installed Chrome while it checks that port.
  const env = { ...process.env, CHROME_PATH: chromium.executablePath() };
  for (const { route, preset } of TARGETS) {
    const path = resolvePath(route, ids);
    const url = `${baseURL}${path}`;
    const result: LighthouseResult = { app: route.app, slug: route.slug, url: path, preset };
    // Not the session: that is in the browser's profile now (startChromium).
    const headers: Record<string, string> = { 'x-forwarded-for': '10.99.0.1' };
    const headerFile = join(tmpdir(), `sf-audit-lh-headers-${process.pid}.json`);
    writeFileSync(headerFile, JSON.stringify(headers));
    const outFile = join(tmpdir(), `sf-audit-lh-${process.pid}.json`);
    let browser: Awaited<ReturnType<typeof startChromium>>;
    try {
      browser = await startChromium(storageStateFor(route));
    } catch (error) {
      result.skipped = `could not start a signed-in Chromium for Lighthouse: ${error instanceof Error ? error.message : String(error)}`;
      results.push(result);
      writeData('lighthouse', results);
      continue;
    }
    const args = [
      url,
      '--quiet',
      '--output=json',
      `--output-path=${outFile}`,
      `--extra-headers=${headerFile}`,
      // The browser above, with the session in it; Lighthouse does not launch its own.
      '--hostname=127.0.0.1',
      `--port=${browser.port}`,
      '--only-categories=performance,accessibility,best-practices,seo',
      ...(preset === 'desktop' ? ['--preset=desktop'] : []),
    ];
    // Lighthouse sometimes fails to record the page-load trace on a busy CI runner
    // (NO_NAVSTART, NO_FCP) and says to run it again. Those runtime errors are the tool's,
    // not the page's, so the page gets up to three runs; any other failure is kept at once.
    let attempt = 1;
    let code: number | null;
    let output: string;
    try {
      ({ code, output } = await run(args, env, 180_000));
      while (code !== 0 && attempt < 3 && /NO_NAVSTART|NO_FCP|Please run Lighthouse again/.test(output)) {
        attempt += 1;
        ({ code, output } = await run(args, env, 180_000));
      }
    } finally {
      await browser.stop();
    }
    if (code !== 0) {
      result.skipped = `lighthouse exited ${code} after ${attempt} run(s): ${output.split('\n').filter(Boolean).slice(-3).join(' | ')}`;
      results.push(result);
      // No network to fetch the tool: every later run would fail the same way.
      if (/ENOTFOUND|EAI_AGAIN|ERR_PNPM_FETCH|network/i.test(output)) {
        for (const rest of TARGETS.slice(TARGETS.findIndex((t) => t.route === route) + 1)) {
          results.push({ app: rest.route.app, slug: rest.route.slug, url: rest.route.path, preset: rest.preset, skipped: 'lighthouse could not be fetched (no network)' });
        }
        break;
      }
      continue;
    }
    const report = JSON.parse(readFileSync(outFile, 'utf8')) as {
      finalDisplayedUrl?: string;
      finalUrl?: string;
      categories: Record<string, { score: number | null }>;
      audits: Record<string, { id: string; title: string; score: number | null; numericValue?: number; scoreDisplayMode: string }>;
    };
    writeRaw(`lighthouse/${route.app}-${route.slug}.report.json`, report);
    // The scores belong to the page Lighthouse ended on: if that is not the page
    // asked for (a redirect to sign-in above all), they are not this page's.
    const wrong = wrongPage(path, report);
    if (wrong) {
      result.skipped = wrong;
      results.push(result);
      writeData('lighthouse', results);
      continue;
    }
    result.scores = Object.fromEntries(Object.entries(report.categories).map(([k, v]) => [k, v.score === null ? null : Math.round(v.score * 100)]));
    const metric = (id: string) => report.audits[id]?.numericValue ?? null;
    result.metrics = {
      fcpMs: metric('first-contentful-paint'),
      lcpMs: metric('largest-contentful-paint'),
      tbtMs: metric('total-blocking-time'),
      cls: metric('cumulative-layout-shift'),
      speedIndexMs: metric('speed-index'),
    };
    result.failedAudits = Object.values(report.audits)
      .filter((a) => a.scoreDisplayMode === 'binary' && a.score === 0)
      .map((a) => ({ id: a.id, title: a.title, score: a.score }));
    results.push(result);
    writeData('lighthouse', results);
  }
  writeData('lighthouse', results);
});
