import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against the production single-origin build
 * (docs/PRODUCTION-READINESS.md; PRD 05 §5). `pnpm build` first, then
 * `pnpm e2e`. Global setup starts the API on a free port with a temporary,
 * seeded database and sets SHARK_E2E_BASE_URL for the workers.
 */
// Lets offline emulation and request routing reach service workers' own
// fetches (Chromium). Without it, a worker's network calls ignore
// context.setOffline() and the console's offline page could not be proven.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= '1';

/** The console on a laptop and on a tablet (PRD 03 "Responsive"). */
const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 768, height: 1024 };

export default defineConfig({
  testDir: './specs',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  // One server and one database for the run, shared by parallel workers.
  // Specs stay independent: each changes only data it created or a member of
  // its own (support/accounts.ts), and the owner's session comes from global
  // setup (support/paths.ts OWNER_STATE). Files run in parallel, the tests in
  // one file in order.
  workers: Number(process.env.SHARK_E2E_WORKERS ?? (process.env.CI ? 2 : 4)),
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // An owner sign-in may wait up to one 30-second TOTP step for a code the
  // server has not seen yet (support/totp.ts), so a spec gets 60 s.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: process.env.SHARK_E2E_OUTPUT_DIR ?? 'test-results',
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'reports/results.json' }]]
    : [['list'], ['json', { outputFile: process.env.SHARK_E2E_JSON_REPORT ?? 'reports/results.json' }]],
  use: {
    baseURL: process.env.SHARK_E2E_BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The member app's service worker would answer requests before page.route
    // sees them, and a cached shell would hide the build under test. Specs
    // about the installed apps (mobile/**, pwa/**) turn workers back on.
    serviceWorkers: 'block',
  },
  // Specs are tagged by the app they drive: @admin (console), @member (member
  // app), @website (public site). Untagged specs (headers, the responsive
  // sweep, errors) run once, on the desktop.
  projects: [
    // Console and website on a laptop.
    { name: 'desktop-1440', testIgnore: ['mobile/**', 'pwa/**'], grepInvert: /@member/, use: { ...devices['Desktop Chrome'], viewport: DESKTOP } },
    // The console on a tablet in portrait: the rail, tables and drawers at 768 px.
    { name: 'tablet-768', testIgnore: ['mobile/**', 'pwa/**'], grep: /@admin/, use: { ...devices['Desktop Chrome'], viewport: TABLET, hasTouch: true } },
    // The member app and the website on phones. Full Chromium in new headless
    // mode (`channel: 'chromium'`): the headless shell refuses notification
    // permission, which push needs. WebKit cannot be installed on this build
    // machine, and iOS PWA behaviour cannot be emulated anyway, so iphone13
    // proves layout and flows at iPhone size with an iOS user agent, nothing more.
    { name: 'pixel7', testIgnore: ['pwa/**'], grep: /@member|@website/, use: { ...devices['Pixel 7'], channel: 'chromium' } },
    {
      name: 'iphone13',
      testIgnore: ['pwa/**'],
      grep: /@member|@website/,
      use: { ...devices['iPhone 13'], browserName: 'chromium', channel: 'chromium' },
    },
    // The installable apps with their service workers live (PWA, offline,
    // updates, scope separation) on a desktop browser.
    { name: 'pwa-desktop', testMatch: 'pwa/**/*.spec.ts', use: { ...devices['Desktop Chrome'], channel: 'chromium', serviceWorkers: 'allow' } },
  ],
});
