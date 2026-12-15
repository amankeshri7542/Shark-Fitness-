import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareCounts, countFindings, formatCounts, parseReportCounts, validateFindings } from '../lib/findings.mjs';

const finding = (over = {}) => ({
  id: 'UX-MEM-001',
  app: 'member',
  route: '/app/book',
  screen: 'UX-M04',
  title: 'Filter chips are 32 px tall',
  severity: 'minor',
  effort: 'S',
  status: 'open',
  prdRef: 'ENGINEERING-STANDARDS §8 target size',
  wcag: ['2.5.8'],
  recommendation: 'Raise the chips to 44 px.',
  evidence: { screenshot: 'screens/member/book/390x844-dark.png', selector: 'button.chip', measurement: '32×88 px' },
  ...over,
});

test('a complete finding is valid', () => {
  assert.deepEqual(validateFindings([finding()]), []);
});

test('the file must be an array', () => {
  assert.deepEqual(validateFindings({}), ['findings.json must be an array']);
});

test('each broken rule is reported, by id', () => {
  const cases = [
    [{ id: 'MEM-1' }, /id must look like/],
    [{ app: 'admin' }, /does not match the id prefix/],
    [{ title: ' ' }, /title is required/],
    [{ recommendation: '' }, /recommendation is required/],
    [{ wcag: ['AA'] }, /wcag must be an array of success criteria/],
    [{ prdRef: '', wcag: [] }, /needs a PRD 03 reference .* or a WCAG criterion/],
    [{ severity: 'critical' }, /severity must be one of/],
    [{ effort: 'XL' }, /effort must be S, M or L/],
    [{ status: 'done' }, /status must be one of/],
    [{ status: 'fixed', note: ' ' }, /note, when given, must be text/],
    [{ evidence: null }, /evidence is required/],
    [{ evidence: { screenshot: 'screens/member/book/a.png' } }, /needs a selector or a measurement/],
    [{ evidence: { screenshot: '/tmp/a.png', selector: 'a' } }, /must be a screens\/….png path/],
    [{ evidence: { screenshot: 'screens/../../etc/passwd.png', selector: 'a' } }, /must be a screens\/….png path/],
    [{ evidence: { screenshot: 'phases/P10-screens/a.png', selector: 'a' } }, /must be a screens\/….png path/],
  ];
  for (const [over, message] of cases) {
    const errors = validateFindings([finding(over)]);
    assert.ok(errors.some((e) => message.test(e)), `${JSON.stringify(over)} → ${JSON.stringify(errors)}`);
  }
});

test('a finding can be fixed, won’t-fix or left to the owner, with a note (S12)', () => {
  for (const status of ['fixed', 'wontfix', 'needs-owner']) {
    for (const note of ['Why, in a line.', 'S12: why.']) {
      assert.deepEqual(validateFindings([finding({ status, note })]), []);
    }
  }
});

test('a WCAG criterion alone, or a PRD reference alone, is enough', () => {
  assert.deepEqual(validateFindings([finding({ prdRef: '' })]), []);
  assert.deepEqual(validateFindings([finding({ wcag: [] })]), []);
});

test('duplicate ids are refused', () => {
  const errors = validateFindings([finding(), finding()]);
  assert.ok(errors.some((e) => /duplicate id/.test(e)));
});

test('cited screenshots must exist when the machine has the screens folder', () => {
  const have = new Set(['screens/member/book/390x844-dark.png']);
  assert.deepEqual(validateFindings([finding()], { screenshotExists: (p) => have.has(p) }), []);
  const errors = validateFindings([finding({ evidence: { screenshot: 'screens/member/book/missing.png', selector: 'a' } })], { screenshotExists: (p) => have.has(p) });
  assert.ok(errors.some((e) => /does not exist/.test(e)));
});

test('a screenshot path cannot reach outside the screens folder, so its existence is never checked', () => {
  const asked = [];
  const exists = (p) => {
    asked.push(p);
    return true;
  };
  for (const screenshot of [
    'screens/../../x.png',
    'screens/a/../../../x.png',
    '/etc/x.png',
    'screens//etc/x.png',
    'screens\\..\\..\\x.png',
    'screens/..%2f..%2fx.png',
    'screens/%2e%2e/x.png',
    'screens/C:/x.png',
    'file:///etc/x.png',
    'screens/a.png\n../../x.png',
  ]) {
    const errors = validateFindings([finding({ evidence: { screenshot, selector: 'a' } })], { screenshotExists: exists });
    assert.ok(errors.some((e) => /must be a screens\/….png path/.test(e)), screenshot);
  }
  assert.deepEqual(asked, []);
});

test('a hostile severity or app neither pollutes Object.prototype nor counts', () => {
  const hostile = [
    finding({ severity: '__proto__' }),
    finding({ severity: 'constructor' }),
    finding({ severity: 'toString' }),
    finding({ app: '__proto__' }),
    finding({ app: 'toString' }),
    finding({ app: 'constructor' }),
  ];
  try {
    const counts = countFindings(hostile);
    assert.equal(Object.hasOwn(Object.prototype, 'member'), false);
    assert.equal(Object.hasOwn(Object.prototype, 'total'), false);
    assert.equal(Object.hasOwn(Object, 'member'), false);
    assert.deepEqual(counts.total, { admin: 0, member: 0, website: 0, total: 0 });
    for (const severity of ['blocker', 'major', 'minor', 'polish']) assert.deepEqual(Object.keys(counts[severity]).sort(), ['admin', 'member', 'total', 'website']);
  } finally {
    delete Object.prototype.member;
    delete Object.prototype.total;
    delete Object.member;
    delete Object.total;
  }
});

test('counts by severity and app, and the Markdown table round-trips', () => {
  const findings = [
    finding(),
    finding({ id: 'UX-MEM-002', severity: 'major' }),
    finding({ id: 'UX-ADM-001', app: 'admin', severity: 'major' }),
    finding({ id: 'UX-WEB-001', app: 'website', severity: 'polish' }),
  ];
  const counts = countFindings(findings);
  assert.deepEqual(counts.major, { admin: 1, member: 1, website: 0, total: 2 });
  assert.deepEqual(counts.total, { admin: 1, member: 2, website: 1, total: 4 });
  const report = `# Audit\n<!-- severity-counts:start -->\n${formatCounts(counts)}\n<!-- severity-counts:end -->\n`;
  assert.deepEqual(compareCounts(counts, parseReportCounts(report)), []);
});

test('a report whose table disagrees with the JSON is caught, cell by cell', () => {
  const counts = countFindings([finding()]);
  const stale = `<!-- severity-counts:start -->\n${formatCounts(countFindings([]))}\n<!-- severity-counts:end -->`;
  const problems = compareCounts(counts, parseReportCounts(stale));
  assert.ok(problems.includes('UX-AUDIT.md says minor/member = 0, findings.json has 1'));
  assert.ok(problems.includes('UX-AUDIT.md says total/total = 0, findings.json has 1'));
  assert.equal(problems.length, 4);
});

test('a report with no table is a problem, not a pass', () => {
  assert.equal(parseReportCounts('# no table here'), null);
  assert.equal(compareCounts(countFindings([]), null).length, 1);
});
