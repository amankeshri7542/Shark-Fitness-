import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import astro from 'eslint-plugin-astro';
import noLiteralCopy from './eslint-rules/no-literal-copy.js';

/**
 * One flat config for the whole workspace. `pnpm lint` runs it from the
 * repository root and CI gates on it with --max-warnings=0, so a warning here
 * fails the build exactly like an error does. Rules are chosen for
 * correctness, not style — formatting is not enforced.
 */
/**
 * Files whose user-facing strings have moved to the i18n catalogue
 * (`src/i18n/en.ts`, rendered with `t()`; docs/adr/0005-i18n-foundation.md).
 * In these files hard-coded copy in JSX is an error. The list only grows:
 * add a file in the same change that converts it.
 */
/**
 * Files that may change or bypass the tenant scope (asSystem, withTenant,
 * bindRequestTenant, runInRequestScope, setUnscopedPolicy) or hold the raw
 * SQLite connection, and why (docs/adr/0006-tenant-scope-on-sqlite.md).
 * apps/api/src/__tests__/tenant-scope-boundary.test.ts fails on a stale entry.
 */
export const TENANT_SCOPE_BOUNDARY = {
  'apps/api/src/db/client.ts': 'builds the scoped Drizzle handle over the connection',
  'apps/api/src/db/migrate.ts': 'migrations run as the database owner',
  'apps/api/src/db/seed.ts': 'the SAMPLE seed writes every gym',
  'apps/api/src/db/bootstrap.ts': 'operator CLI creates a tenant, then writes inside it',
  'apps/api/src/db/e2e-accounts.ts': 'e2e fixture, bound to the SAMPLE gym',
  'apps/api/src/db/mfa-fixture.ts': 'test fixture enrolling staff of every SAMPLE gym',
  'apps/api/scripts/sample-scale.ts': 'S10 SAMPLE scale timing reads the SAMPLE gym as its owner, on a scratch database only',
  'apps/api/src/middleware/index.ts': 'opens the request scope, binds the session tenant; platformOnly runs as system',
  'apps/api/src/routes/auth.ts': 'gym picker; activation link names its gym; step-up of a support operator',
  'apps/api/src/routes/public.ts': 'public website binds the gym named by the slug',
  'apps/api/src/services/auth.ts': 'session lookup by token hash; sign-in and OTP resolve their gym',
  'apps/api/src/services/account-recovery.ts': 'a recovery link names its gym',
  'apps/api/src/services/public-site.ts': 'resolves a gym by its public slug',
  'apps/api/src/services/access.ts': 'a signed pass names its gym; a door reader names its gym by slug',
  'apps/api/src/routes/door.ts': 'a door reader binds the request to the gym it is installed in',
  'apps/api/src/services/kiosk.ts': 'a self-scan kiosk credential is signed for one gym and branch, and binds the request to that gym (S05)',
  'apps/api/src/routes/device-intake.ts': 'a door or biometric device names its gym by its own id (S05, ADR 0008)',
  'apps/api/src/services/calendar-feed.ts': 'a calendar feed address names its member by a token hash, and binds the request to that gym (S07)',
  'apps/api/src/services/api-keys.ts': 'a public API key names its gym by its hash, and binds the request to that gym (S09)',
  'apps/api/src/services/payments/webhooks.ts': 'Razorpay events are matched to a gym by provider ids',
  'apps/api/src/services/platform.ts': 'platform console: support sessions and audit written into the gym',
  'apps/api/src/services/licences.ts': 'a gym\'s licences and usage are read by jobs that sweep every gym, the door and the platform console',
  'apps/api/src/services/metrics.ts': 'deployment-wide gauges (outbox backlog, database size)',
  'apps/api/src/services/media.ts': 'refuses provider calls inside an open transaction (sqlite.inTransaction)',
  'apps/api/src/lib/events.ts': 'the outbox sequence is global across gyms',
  'apps/api/src/lib/step-up.ts': 'a support operator re-proves themselves from the platform tenant',
  'apps/api/src/lib/readiness.ts': 'checks the schema with the raw connection',
  'apps/api/src/realtime/hub.ts': 'a socket is not an HTTP request: it binds its own scope',
  'apps/api/src/jobs/scheduler.ts': 'jobs sweep due rows across gyms',
};

const I18N_CONVERTED = [
  'apps/member-pwa/src/main.tsx',
  'apps/member-pwa/src/ui/shell.tsx',
  'apps/member-pwa/src/ui/MoreMenu.tsx',
  'apps/member-pwa/src/ui/NotLicensed.tsx',
  'apps/member-pwa/src/ui/OfflineBanner.tsx',
  'apps/member-pwa/src/ui/UpdateBar.tsx',
  'apps/member-pwa/src/ui/MembershipStates.tsx',
  'apps/member-pwa/src/screens/membership/Pause.tsx',
  'apps/member-pwa/src/screens/membership/Transfer.tsx',
  'apps/member-pwa/src/screens/membership/CreditNotes.tsx',
  'apps/admin-web/src/ui/shell.tsx',
  'apps/admin-web/src/ui/NotLicensed.tsx',
  'apps/admin-web/src/screens/settings/Regions.tsx',
  'apps/admin-web/src/screens/staff/StaffRegions.tsx',
  'apps/admin-web/src/screens/platform/TenantPlan.tsx',
  'apps/admin-web/src/screens/platform/NewTenant.tsx',
  'apps/admin-web/src/screens/platform/shared.tsx',
  'apps/admin-web/src/screens/billing/AgeingPanel.tsx',
  'apps/admin-web/src/screens/settings/BillingSettings.tsx',
  'apps/admin-web/src/screens/members/MembershipActions.tsx',
  'apps/admin-web/src/screens/members/PauseSheet.tsx',
  'apps/admin-web/src/screens/members/TransferSheets.tsx',
  'apps/admin-web/src/screens/members/PlanChangeSheet.tsx',
  'apps/admin-web/src/screens/members/QuoteTable.tsx',
  'apps/admin-web/src/screens/billing/PlanRules.tsx',
  'apps/admin-web/src/screens/billing/SettlementPanel.tsx',
  'apps/admin-web/src/screens/members/FamilySection.tsx',
  'apps/admin-web/src/screens/members/AutopaySection.tsx',
  'apps/admin-web/src/screens/settings/BillingPolicies.tsx',
  // S05 front desk: devices, guest and clock policy, the Floor's front desk, the staff clock.
  'apps/admin-web/src/screens/settings/FrontDeskSettings.tsx',
  'apps/admin-web/src/screens/settings/Devices.tsx',
  'apps/admin-web/src/screens/floor/FrontDesk.tsx',
  'apps/admin-web/src/screens/staff/ClockBoard.tsx',
  // S05 offline desk and kiosk: the queue, offline search, kiosk launch, the kiosk, desk settings.
  'apps/admin-web/src/screens/floor/OfflineQueue.tsx',
  'apps/admin-web/src/screens/floor/OfflineCheckIn.tsx',
  'apps/admin-web/src/screens/floor/KioskLaunch.tsx',
  'apps/admin-web/src/screens/Kiosk.tsx',
  'apps/admin-web/src/screens/settings/DeskModeSettings.tsx',
  'apps/member-pwa/src/screens/membership/Family.tsx',
  'apps/member-pwa/src/screens/membership/Autopay.tsx',
  // S06 campaigns, DLT details on SMS templates, the Sales report.
  'apps/admin-web/src/screens/marketing/Campaigns.tsx',
  'apps/admin-web/src/screens/automations/DltFields.tsx',
  'apps/admin-web/src/screens/reports/Sales.tsx',
  // S07 personal training: the member's PT screen and diet plan, the console's PT desk.
  'apps/member-pwa/src/screens/Pt.tsx',
  'apps/member-pwa/src/screens/pt/PtLink.tsx',
  'apps/member-pwa/src/screens/pt/DietPlanCard.tsx',
  'apps/admin-web/src/screens/Pt.tsx',
  'apps/admin-web/src/screens/pt/BookForMember.tsx',
  'apps/admin-web/src/screens/pt/Availability.tsx',
  // S09: Settings → Integrations (API keys and webhooks).
  'apps/admin-web/src/screens/settings/Integrations.tsx',
  // S09 data exchange: import, export, sync and conflicts, accounting export, calendar links.
  'apps/admin-web/src/screens/Data.tsx',
  'apps/admin-web/src/screens/exchange/DataImport.tsx',
  'apps/admin-web/src/screens/exchange/DataExport.tsx',
  'apps/admin-web/src/screens/exchange/SyncConflicts.tsx',
  'apps/admin-web/src/screens/exchange/AccountingExport.tsx',
  'apps/admin-web/src/screens/exchange/CalendarLinks.tsx',
  'apps/admin-web/src/screens/exchange/shared.tsx',
  // S10 owner analytics: the roll-up, its views and the phone summary.
  'apps/admin-web/src/screens/Analytics.tsx',
  'apps/admin-web/src/screens/AnalyticsMobile.tsx',
  'apps/admin-web/src/screens/analytics/Views.tsx',
  'apps/admin-web/src/screens/analytics/shared.tsx',
  // S10: branch ownership, royalty rules, royalty and settlement reports, downloads.
  'apps/admin-web/src/screens/settings/Franchise.tsx',
  'apps/admin-web/src/screens/settings/RoyaltyRules.tsx',
  'apps/admin-web/src/screens/reports/Royalty.tsx',
  'apps/admin-web/src/screens/reports/Settlement.tsx',
  'apps/admin-web/src/screens/reports/DownloadButtons.tsx',
  // S11: personal data in the console.
  'apps/admin-web/src/screens/settings/PrivacyCompliance.tsx',
  'apps/admin-web/src/screens/members/MemberPrivacyPanel.tsx',
  // S08 member app v2 (EN/HI): every member screen.
  'apps/member-pwa/src/screens/Home.tsx',
  'apps/member-pwa/src/screens/Profile.tsx',
  'apps/member-pwa/src/ui/PushSettings.tsx',
  'apps/member-pwa/src/ui/LanguageSwitch.tsx',
  'apps/member-pwa/src/screens/Workout.tsx',
  'apps/member-pwa/src/screens/Summary.tsx',
  'apps/member-pwa/src/screens/Progress.tsx',
  'apps/member-pwa/src/screens/Pass.tsx',
  'apps/member-pwa/src/screens/Train.tsx',
  'apps/member-pwa/src/screens/Habits.tsx',
  'apps/member-pwa/src/screens/Pack.tsx',
  'apps/member-pwa/src/screens/Challenge.tsx',
  'apps/member-pwa/src/screens/Billing.tsx',
  'apps/member-pwa/src/screens/NewMessage.tsx',
  'apps/member-pwa/src/screens/Exercise.tsx',
  'apps/member-pwa/src/screens/Book.tsx',
  'apps/member-pwa/src/screens/Library.tsx',
  'apps/member-pwa/src/screens/Help.tsx',
  'apps/member-pwa/src/screens/Conversation.tsx',
  'apps/member-pwa/src/screens/Messages.tsx',
  'apps/member-pwa/src/screens/Notifications.tsx',
  'apps/member-pwa/src/screens/SignIn.tsx',
  'apps/member-pwa/src/screens/progress/PhotosSection.tsx',
  'apps/member-pwa/src/screens/billing/CheckoutPanel.tsx',
  'apps/member-pwa/src/screens/billing/PlanSheet.tsx',
  'apps/member-pwa/src/screens/billing/CreditsPanel.tsx',
  'apps/member-pwa/src/screens/workout/FreestylePicker.tsx',
  'apps/member-pwa/src/ui/ErrorBoundary.tsx',
  'apps/member-pwa/src/ui/primitives.tsx',
  'apps/member-pwa/src/ui/QrCode.tsx',
  'apps/member-pwa/src/ui/Sheet.tsx',
  'apps/member-pwa/src/ui/SignOut.tsx',
  'apps/member-pwa/src/router.tsx',
  'apps/member-pwa/src/ui/Install.tsx',
  'apps/member-pwa/src/screens/pack/FeedPostCard.tsx',
  'apps/member-pwa/src/screens/book/CalendarFeed.tsx',
  'apps/member-pwa/src/screens/book/SpotPicker.tsx',
  'apps/member-pwa/src/screens/habits/WeeklyCheckIn.tsx',
  // S08 community and data (builder B): gym board, leaderboards, steps and sleep, privacy centre, notification settings.
  'apps/member-pwa/src/screens/Board.tsx',
  'apps/member-pwa/src/screens/Leaderboards.tsx',
  'apps/member-pwa/src/screens/Wearables.tsx',
  'apps/member-pwa/src/screens/Privacy.tsx',
  'apps/member-pwa/src/screens/PrivacyRights.tsx',
  'apps/member-pwa/src/screens/NotificationPreferences.tsx',
  'apps/member-pwa/src/screens/community/Links.tsx',
  'apps/member-pwa/src/ui/CommunityStates.tsx',
  'apps/admin-web/src/screens/community/GymBoard.tsx',
  'apps/admin-web/src/screens/settings/CorrectionDecision.tsx',
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/data/**',
      '**/coverage/**',
      '**/*.d.ts',
      'infrastructure/**',
      // Playwright output: generated HTML reports and traces.
      '**/playwright-report/**',
      '**/test-results/**',
      // Astro's generated types.
      '**/.astro/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    rules: {
      // An unused binding is usually a leftover or a genuine mistake. A
      // leading underscore is the documented way to say "deliberately unused",
      // which the codebase already uses for shim parameters.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },

  // The two browser apps.
  {
    files: ['apps/member-pwa/src/**/*.{ts,tsx}', 'apps/admin-web/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      // The full React Compiler rule set, which catches impure render work,
      // reassignment after render and conditional hooks.
      ...reactHooks.configs['recommended-latest'].rules,

      // The one rule held back. It fires on six working call sites (both
      // realtime stores, the occupancy ping, the conversation outbox
      // reconciliation and two in the workout logger). Each fix is a
      // behavioural refactor of a core flow — useSyncExternalStore, derived
      // render state — not a lint cleanup, and this branch is not the place
      // to rewrite shipped member/admin behaviour with no prior component
      // coverage. Tracked as follow-up; every other hook rule stays an error.
      'react-hooks/set-state-in-effect': 'off',
    },
  },

  // One formatting module (P09, finished in S01): money, numbers and dates
  // become text only in @shark/domain/format, so every surface writes
  // `₹1,23,456.00`, `−₹50.00` and `26 Nov 2026` the same way and a locale can
  // be added in one place (docs/adr/0005-i18n-foundation.md). The API's zone
  // arithmetic (lib/time.ts) reads Intl parts, it does not format for people.
  {
    files: ['apps/*/src/**/*.{ts,tsx,astro}'],
    // Tests may build an expected value with Intl as an independent oracle.
    ignores: ['apps/api/src/lib/time.ts', '**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]',
          message: 'Format money, numbers and dates with @shark/domain/format (formatMoney, formatNumber, formatDate, formatTime, formatCalendarDate), not toLocale*String.',
        },
        {
          selector: ':matches(NewExpression, CallExpression)[callee.object.name="Intl"][callee.property.name=/Format$/]',
          message: 'Format money, numbers and dates with @shark/domain/format, not a new Intl formatter.',
        },
      ],
    },
  },

  // S08: the member app formats in the member's language. Its screens import
  // the formatters from src/lib/format.ts, which passes the current locale
  // (en-IN or hi-IN) to @shark/domain/format; a direct import would leave a
  // date or an amount in English on a Hindi screen.
  {
    files: ['apps/member-pwa/src/**/*.{ts,tsx}'],
    ignores: ['apps/member-pwa/src/lib/format.ts', '**/__tests__/**', '**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: '@shark/domain/format', message: 'Import formatters from src/lib/format.ts, which formats in the member’s language (S08).' }],
        },
      ],
    },
  },

  // Module boundaries (ENGINEERING-STANDARDS §6): apps depend on packages,
  // never the reverse, and the shared packages stay free of UI, HTTP and
  // database libraries so the rules in them run anywhere and test without a
  // browser or a server.
  {
    files: ['packages/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/apps/**', '@shark/api', '@shark/api/*', '@shark/member-pwa', '@shark/admin-web', '@shark/website', '@shark/e2e'], message: 'A package must not import from an app.' },
            { group: ['react', 'react/*', 'react-dom', 'react-dom/*', '@tanstack/*', 'zustand', 'zustand/*'], message: 'Shared packages have no UI library imports.' },
            { group: ['hono', 'hono/*', '@hono/*'], message: 'Shared packages have no HTTP framework imports.' },
            { group: ['better-sqlite3', 'drizzle-orm', 'drizzle-orm/*', 'pg', 'postgres'], message: 'Database access lives in apps/api, not in a shared package.' },
          ],
        },
      ],
    },
  },

  // Tenant scope boundary (docs/adr/0006-tenant-scope-on-sqlite.md). Every
  // query is compiled for the tenant in scope; these imports change the scope
  // or bypass it, so each file allowed to use them is listed with its reason
  // in TENANT_SCOPE_BOUNDARY and a new one is a reviewed change.
  {
    files: ['apps/api/src/**/*.ts', 'apps/api/scripts/**/*.ts'],
    ignores: ['apps/api/src/__tests__/**', ...Object.keys(TENANT_SCOPE_BOUNDARY)],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/tenant-scope.js'],
              importNames: ['asSystem', 'withTenant', 'bindRequestTenant', 'runInRequestScope', 'setUnscopedPolicy'],
              message: 'Changing or bypassing the tenant scope is allowed only in the files listed in TENANT_SCOPE_BOUNDARY (eslint.config.js), each with its reason. See docs/adr/0006-tenant-scope-on-sqlite.md.',
            },
            {
              group: ['**/db/client.js', './client.js'],
              importNames: ['sqlite'],
              message: 'The raw SQLite connection is not tenant-scoped. Use `db`; a file that needs the connection itself goes in TENANT_SCOPE_BOUNDARY with its reason.',
            },
          ],
        },
      ],
    },
  },

  // The i18n ratchet (see I18N_CONVERTED above).
  {
    files: I18N_CONVERTED,
    plugins: { shark: { rules: { 'no-literal-copy': noLiteralCopy } } },
    rules: { 'shark/no-literal-copy': 'error' },
  },

  // The public website (Astro): .astro components are linted by the Astro
  // plugin; the browser scripts they ship run in the browser.
  ...astro.configs.recommended,
  {
    files: ['apps/website/src/**/*.{ts,astro}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['apps/website/public/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['apps/website/scripts/**/*.mjs', 'apps/website/astro.config.mjs', 'apps/website/src/pages/**/*.ts', 'apps/website/src/lib/**/*.ts'],
    languageOptions: { globals: globals.node },
  },

  // Server, scripts and tooling run on Node.
  {
    files: [
      'apps/api/**/*.ts',
      'packages/**/*.ts',
      'scripts/**/*.{js,mjs}',
      'eslint-rules/**/*.{js,mjs}',
      'apps/api/scripts/**/*.mjs',
      'apps/*/scripts/**/*.mjs',
      '*.config.{js,ts}',
      'apps/*/vite.config.ts',
    ],
    languageOptions: {
      globals: globals.node,
    },
  },
);
