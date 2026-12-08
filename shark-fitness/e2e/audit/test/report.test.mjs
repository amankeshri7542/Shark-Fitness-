import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateFindings } from '../lib/findings.mjs';
import {
  cell,
  coverageRows,
  draftFindings,
  judgeState,
  lighthouseJudged,
  realClipped,
  renderAutomatedChecks,
  renderAxe,
  renderCoverage,
  renderCoverageSummary,
  replaceBetweenMarkers,
  structureProblems,
  summariseAdapt,
  summariseAxe,
  summariseKeyboard,
  summariseLighthouse,
  summariseStates,
  summariseTargets,
} from '../lib/report.mjs';

const catalogue = {
  scope: { viewports: ['1440x900', '360x800'], themes: ['dark'] },
  routes: [
    { app: 'website', slug: 'home', path: '/', title: 'Home', screen: 'WEB', key: true, public: true },
    { app: 'member', slug: 'sign-in', path: '/app/sign-in', title: 'Sign in', screen: 'UX-M01', key: true, public: true },
    { app: 'member', slug: 'book', path: '/app/book', title: 'Book', screen: 'UX-M04', key: true, public: false },
    { app: 'admin', slug: 'billing', path: '/admin/billing', title: 'Billing', screen: 'UX-A07', key: true, public: false },
  ],
};

const violation = (id, impact, nodes, wcag = ['1.4.3']) => ({
  id,
  impact,
  help: `Help for ${id}`,
  helpUrl: `https://example.test/${id}`,
  wcag,
  nodes: Array.from({ length: nodes }, (_, i) => ({ target: `.n${i}`, html: '<a>', summary: 'Fix any of the following' })),
});
const axeRun = (slug, variant, violations, extra = {}) => ({ app: 'member', slug, screen: 'UX-M04', theme: 'dark', viewport: '390x844', variant, violations, incomplete: [], passes: 30, ...extra });

const observation = (state, over = {}) => ({ state, screenshot: `screens/member/book/state-${state}.png`, headings: [], alerts: [], statusTexts: [], retry: false, skeletons: 0, busy: false, mentionsPermission: false, mentionsOffline: false, bodyText: 'Book a class. Today Tomorrow Saturday. Nothing here yet.', ...over });

function sampleData() {
  return {
    coverage: {
      website: [{ app: 'website', slug: 'home', variant: 'dark', screenshots: ['screens/website/home/1440x900-dark.png', 'screens/website/home/390x844-dark.png'] }],
      member: [{ app: 'member', slug: 'book', variant: 'dark', screenshots: ['screens/member/book/1440x900-dark.png', 'screens/member/book/390x844-dark.png'] }],
      admin: null,
    },
    axe: {
      website: [],
      member: [
        axeRun('book', 'dark', [violation('color-contrast', 'serious', 3), violation('region', 'moderate', 1, ['1.3.1'])]),
        axeRun('book', 'light', [violation('color-contrast', 'serious', 2)]),
        axeRun('sign-in', 'dark', []),
        axeRun('profile', 'dark', [], { error: 'Timeout 30000ms' }),
      ],
      admin: null,
    },
    targets: {
      website: null,
      member: [
        { app: 'member', slug: 'book', viewport: '390x844', variant: 'dark', total: 20, exempt: 1, fails24: [{ selector: 'button.x', name: 'Close', role: 'button', width: 16, height: 16, fails24: true, exempt: null, under44: true }], under44: [{ selector: 'button.chip', name: 'Tomorrow', role: 'button', width: 88, height: 32, fails24: false, exempt: null, under44: true }] },
        { app: 'member', slug: 'sign-in', viewport: '390x844', variant: 'dark', total: 4, exempt: 0, fails24: [], under44: [] },
      ],
      admin: null,
    },
    adapt: {
      website: null,
      member: [
        {
          app: 'member',
          slug: 'book',
          reflow320: { pageScrollWidth: 352, viewportWidth: 320, offenders: [{ selector: 'div.strip', right: 352, text: 'Sat 12' }], clipped: [], screenshot: 'screens/member/book/reflow-320.png' },
          zoom200: { pageScrollWidth: 720, viewportWidth: 720, offenders: [], clipped: [], screenshot: 'screens/member/book/zoom-200.png' },
          textSpacing: { pageScrollWidth: 390, viewportWidth: 390, offenders: [], clipped: [{ selector: 'span.label', text: 'Waitlist', scroll: '80x20', client: '60x14' }], screenshot: 'screens/member/book/text-spacing.png' },
          motion: { normal: { running: [] }, reduced: { running: [{ selector: 'span.pulse', name: 'sf-pulse', duration: 1200, iterations: 'Infinity', kind: 'css' }] }, memberPreference: { running: [] } },
          errors: [],
        },
        { app: 'member', slug: 'sign-in', errors: ['zoom200: Timeout'] },
      ],
      admin: null,
    },
    states: {
      member: [
        {
          app: 'member',
          slug: 'book',
          screen: 'UX-M04',
          states: [
            observation('loaded', { cls: 0.02 }),
            observation('loading', { skeletons: 4 }),
            observation('empty'),
            observation('error', { bodyText: 'Classes could not be loaded.' }),
            observation('permission', { bodyText: 'Book a class.' }),
            observation('offline', { mentionsOffline: true }),
          ],
        },
      ],
      admin: null,
    },
    structure: [
      { app: 'website', slug: 'home', title: 'Shark Fitness', lang: 'en-IN', mains: 1, navs: 2, h1: ['Train'], skipLink: true },
      { app: 'member', slug: 'book', title: 'Shark Fitness', lang: 'en', mains: 1, navs: 1, h1: [], skipLink: false },
    ],
    keyboard: {
      scenario17: null,
      scenario18: [
        { scenario: 'Member, keyboard only', id: '18.1', task: 'Open the pass', keys: 'Tab×2, Enter', expected: 'Pass opens', result: 'pass', observed: 'Pass shown', tabs: 2, focusTrail: [{ index: 0, selector: 'a', role: 'link', name: 'Pass', visibleIndicator: true, inViewport: true, obscured: false }], screenshot: 'screens/keyboard/scenario-18/18.1.png' },
        { scenario: 'Member, keyboard only', id: '18.2', task: 'Book a class', keys: 'Tab×9, Enter', expected: 'Booked', result: 'fail', observed: 'Focus stopped at the day strip', tabs: 9, focusTrail: [{ index: 0, selector: 'button', role: 'button', name: 'Sat', visibleIndicator: false, inViewport: true, obscured: false }], screenshot: 'screens/keyboard/scenario-18/18.2.png' },
      ],
    },
    lighthouse: [
      { app: 'member', slug: 'book', url: '/app/book', preset: 'mobile', scores: { performance: 71, accessibility: 100, 'best-practices': 96, seo: 92 }, metrics: { fcpMs: 1800.4, lcpMs: 3900.6, tbtMs: 210, cls: 0.021, speedIndexMs: 3000 }, failedAudits: [] },
      { app: 'website', slug: 'home', url: '/', preset: 'mobile', skipped: 'lighthouse exited 1' },
    ],
  };
}

test('cell() keeps a table row on one line', () => {
  assert.equal(cell('a | b\nc'), 'a \\| b c');
  assert.equal(cell('x'.repeat(10), 5), 'xxxx…');
  assert.equal(cell(null), '');
});

test('axe summary: rules ordered by impact then node count, routes deduplicated', () => {
  const summary = summariseAxe(sampleData().axe.member);
  assert.equal(summary.scans, 4);
  assert.equal(summary.errors, 1);
  assert.equal(summary.clean, 1);
  assert.deepEqual(summary.rules.map((r) => [r.id, r.nodes, r.routes]), [['color-contrast', 5, ['book']], ['region', 1, ['book']]]);
  assert.deepEqual(summary.rules[0].variants, ['390x844 dark', '390x844 light']);
  assert.equal(summariseAxe(null), null);
  assert.deepEqual(summariseAxe([]).rules, []);
});

test('axe summary says "not run" for an app with no data and lists scan errors', () => {
  const text = renderAxe(sampleData().axe);
  assert.match(text, /\| Console \| not run \|/);
  assert.match(text, /\| Website \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
  assert.match(text, /\| Member app \| 4 \| 1 \| 1 \| 2 \| 6 \|/);
  assert.match(text, /could not be scanned: Timeout 30000ms/);
  assert.match(text, /## Console\n\n_Not run/);
});

test('targets, adaptation, keyboard and Lighthouse summaries count what failed', () => {
  const data = sampleData();
  const targets = summariseTargets(data.targets.member);
  assert.deepEqual([targets.runs, targets.measured, targets.fails24, targets.under44], [2, 24, 1, 1]);
  const adapt = summariseAdapt(data.adapt.member);
  assert.deepEqual([adapt.routes, adapt.reflowFails, adapt.zoomFails, adapt.spacingFails, adapt.motionFails, adapt.errors], [2, 1, 0, 1, 1, 1]);
  const keyboard = summariseKeyboard(data.keyboard.scenario18);
  assert.deepEqual([keyboard.steps, keyboard.passed, keyboard.failed, keyboard.focusProblems.length], [2, 1, 1, 1]);
  const lighthouse = summariseLighthouse(data.lighthouse);
  assert.deepEqual([lighthouse.targets, lighthouse.ran, lighthouse.skipped.length], [2, 1, 1]);
  assert.deepEqual(lighthouse.below, [{ app: 'member', slug: 'book', preset: 'mobile', category: 'performance', score: 71, floor: 90 }]);
});

test('a forced state is judged pass, fail or review, never silently passed', () => {
  assert.equal(judgeState(observation('loading', { skeletons: 2 })).verdict, 'pass');
  assert.equal(judgeState(observation('loading', { busy: true })).verdict, 'pass');
  assert.equal(judgeState(observation('loading')).verdict, 'review');
  assert.equal(judgeState(observation('empty')).verdict, 'review');
  assert.equal(judgeState(observation('empty', { bodyText: 'Book' })).verdict, 'fail');
  assert.equal(judgeState(observation('error', { bodyText: 'Book a class.' })).verdict, 'fail');
  assert.match(judgeState(observation('error', { bodyText: 'Classes could not be loaded.' })).reason, /without a way to try again/);
  assert.equal(judgeState(observation('error', { alerts: ['Could not load'], retry: true })).verdict, 'pass');
  assert.equal(judgeState(observation('permission')).verdict, 'fail');
  assert.equal(judgeState(observation('permission', { mentionsPermission: true })).verdict, 'pass');
  assert.equal(judgeState(observation('offline')).verdict, 'fail');
  assert.equal(judgeState(observation('loaded', { cls: 0.25 })).verdict, 'fail');
  assert.equal(judgeState(observation('loaded', { cls: 0.1 })).verdict, 'pass');
  assert.equal(judgeState(observation('error', { error: 'page crashed' })).verdict, 'review');
});

test('state totals count every route and every state, including ones not captured', () => {
  const data = sampleData().states.member;
  data.push({ app: 'member', slug: 'pass', screen: 'UX-M03', states: [observation('loaded', { cls: 0 })] });
  const summary = summariseStates(data);
  assert.equal(summary.routes, 2);
  assert.deepEqual(summary.totals.loaded, { pass: 2, fail: 0, review: 0, missing: 0 });
  assert.deepEqual(summary.totals.error, { pass: 0, fail: 1, review: 0, missing: 1 });
  assert.deepEqual(summary.totals.permission, { pass: 0, fail: 1, review: 0, missing: 1 });
});

test('structure problems name what is wrong', () => {
  assert.deepEqual(structureProblems({ title: 'T', lang: 'en', mains: 1, h1: ['A'], skipLink: true }), []);
  assert.deepEqual(structureProblems({ title: '', lang: '', mains: 0, h1: ['A', 'B'], skipLink: false }), ['0 main landmarks (expected 1)', '2 h1 headings (expected 1)', 'no document title', 'no lang attribute', 'no skip link as the first link']);
  assert.deepEqual(structureProblems({ error: 'Timeout' }), ['could not be read: Timeout']);
});

test('the checks report renders partial data and marks the rest "not run"', () => {
  const text = renderAutomatedChecks(sampleData());
  assert.match(text, /### Website\n\n_Not run/);
  assert.match(text, /24 interactive elements measured over 2 route × viewport runs: \*\*1 fail 2\.5\.8\*\*/);
  assert.match(text, /\| book \| 320 px reflow \| page 352 px in a 320 px viewport/);
  assert.match(text, /\| book \| reduced motion \(system\) \| 1 animation\(s\) still running/);
  assert.match(text, /\| sign-in \| not measured \| zoom200: Timeout/);
  assert.match(text, /\| book \| permission \| a 403 answer is not explained as a permission problem/);
  assert.match(text, /\| 18\.2 \| Book a class \| \*\*FAIL\*\* \|/);
  assert.match(text, /1 of 2 targets ran/);
  assert.match(text, /\| Website \| home \| mobile \| not run: lighthouse exited 1/);
});

test('nothing measured at all still renders, with every section "not run"', () => {
  const empty = { coverage: {}, axe: {}, targets: {}, adapt: {}, states: {}, structure: null, keyboard: {}, lighthouse: null };
  assert.equal((renderAutomatedChecks(empty).match(/_Not run/g) ?? []).length, 12);
  assert.match(renderAxe(empty.axe), /not run/);
  assert.match(renderCoverage(null, empty), /Not run/);
  assert.deepEqual(draftFindings(null, empty), []);
  assert.equal(renderCoverageSummary(null, empty), '_Not run._');
});

test('visually-hidden helper text is not counted as clipped content', () => {
  const srOnly = { selector: 'a > span.sr-only', text: ': Off-Peak Monthly', scroll: '155×22', client: '1×1' };
  const real = { selector: 'span.label', text: 'Waitlist', scroll: '80x20', client: '60×14' };
  const measure = (clipped) => ({ pageScrollWidth: 390, viewportWidth: 390, offenders: [], clipped, screenshot: 'screens/member/book/text-spacing.png' });
  const summary = summariseAdapt([
    { app: 'member', slug: 'a', textSpacing: measure([srOnly]), errors: [] },
    { app: 'member', slug: 'b', textSpacing: measure([srOnly, real]), errors: [] },
  ]);
  assert.equal(summary.spacingFails, 1);
  assert.deepEqual(summary.rows.find((r) => r.slug === 'b').textSpacing.clipped, [real]);
  assert.deepEqual(realClipped(measure([srOnly, real])), [real]);
  assert.deepEqual(realClipped(undefined), []);
});

test('Lighthouse SEO is judged for an indexable website page only', () => {
  const scores = { performance: 100, accessibility: 100, 'best-practices': 100, seo: 66 };
  const noindexSite = { app: 'website', slug: 'home', preset: 'mobile', scores, failedAudits: [{ id: 'is-crawlable' }] };
  const indexableSite = { app: 'website', slug: 'plans', preset: 'mobile', scores, failedAudits: [{ id: 'meta-description' }] };
  const privateApp = { app: 'member', slug: 'home', preset: 'mobile', scores, failedAudits: [{ id: 'is-crawlable' }] };
  assert.equal(lighthouseJudged(noindexSite, 'seo'), false);
  assert.equal(lighthouseJudged(indexableSite, 'seo'), true);
  assert.equal(lighthouseJudged(privateApp, 'seo'), false);
  assert.equal(lighthouseJudged(privateApp, 'performance'), true);
  const summary = summariseLighthouse([noindexSite, indexableSite, privateApp]);
  assert.deepEqual(summary.below, [{ app: 'website', slug: 'plans', preset: 'mobile', category: 'seo', score: 66, floor: 90 }]);
  assert.equal(summary.noindex, 1);
  assert.match(renderAutomatedChecks({ lighthouse: [noindexSite, privateApp] }), /SEO is shown but not judged on 1 website page/);
});

test('Lighthouse switched off reads as not run, not as zero scores', () => {
  const data = { ...sampleData(), lighthouse: [{ app: 'member', slug: 'home', url: '/app/', preset: 'mobile', skipped: 'switched off (SHARK_AUDIT_LIGHTHOUSE=off)' }] };
  assert.match(renderAutomatedChecks(data), /## Lighthouse\n\n_Not run: switched off/);
});

test('coverage: a public route has no forced states; a route a check skipped is "missing"', () => {
  const rows = coverageRows(catalogue, sampleData());
  const row = (app, slug) => rows.find((r) => r.app === app && r.slug === slug);
  assert.equal(row('website', 'home').states, 'n/a');
  assert.equal(row('member', 'sign-in').states, 'n/a');
  assert.equal(row('member', 'sign-in').screenshots, '**missing**');
  assert.equal(row('member', 'book').screenshots, '2');
  assert.equal(row('member', 'book').axe, '2 scan(s), 3 rule hit(s)');
  assert.equal(row('member', 'book').adapt, '4/4');
  assert.equal(row('member', 'book').states, '6/6');
  assert.equal(row('admin', 'billing').axe, 'not run');
  assert.equal(row('admin', 'billing').states, 'not run');
  const text = renderCoverage(catalogue, sampleData());
  assert.match(text, /Scope of the last run: screenshot viewports 1440x900, 360x800; themes dark\./);
  assert.match(text, /## Member app \(2 routes\)/);
});

test('drafted findings satisfy the findings.json schema and are deterministic', () => {
  const first = draftFindings(catalogue, sampleData());
  const second = draftFindings(catalogue, sampleData());
  assert.deepEqual(first, second);
  assert.deepEqual(validateFindings(first), []);
  assert.deepEqual(first.map((f) => f.id), first.map((f) => f.id).slice().sort());
  const titles = first.map((f) => f.title);
  assert.ok(titles.some((t) => /axe color-contrast\) on 1 route/.test(t)));
  assert.ok(titles.some((t) => /under 24 px/.test(t)));
  assert.ok(titles.some((t) => /at 320 px/.test(t)));
  assert.ok(titles.some((t) => /Permission state/.test(t)));
  assert.ok(titles.some((t) => /Keyboard only, step 18\.2/.test(t)));
  assert.ok(titles.some((t) => /Lighthouse performance 71/.test(t)));
  assert.ok(titles.some((t) => /no skip link/.test(t)));
  assert.equal(first.find((f) => /color-contrast/.test(f.title)).severity, 'major');
  assert.ok(first.every((f) => f.app === 'member' && f.id.startsWith('UX-MEM-')));
});

test('marker sections are replaced in place and left alone when absent', () => {
  const doc = '# T\n<!-- coverage:start -->\nold\n<!-- coverage:end -->\ntail\n';
  assert.equal(replaceBetweenMarkers(doc, 'coverage', 'new table\n'), '# T\n<!-- coverage:start -->\nnew table\n<!-- coverage:end -->\ntail\n');
  assert.equal(replaceBetweenMarkers(doc, 'severity-counts', 'x'), null);
  // A `$` in the body is text, not a replacement pattern.
  assert.match(replaceBetweenMarkers(doc, 'coverage', 'costs $1 and $&'), /costs \$1 and \$&/);
});
