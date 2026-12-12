import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs tooling, no types
import { countFindings, parseReportCounts, validateFindings } from '../../../../e2e/audit/lib/findings.mjs';
// @ts-expect-error plain .mjs tooling, no types
import { cell, replaceBetweenMarkers } from '../../../../e2e/audit/lib/report.mjs';

/**
 * S01 attack on the UX-audit tooling (e2e/audit/lib/findings.mjs, report.mjs,
 * validate-findings.mjs): prototype pollution, path traversal and markdown
 * injection through findings.json and the measured data. All HELD.
 */
const valid = {
  id: 'UX-ADM-001', app: 'admin', route: '/admin/x', screen: 'X', title: 'T', recommendation: 'R', prdRef: 'PRD 03 §1', wcag: [],
  severity: 'minor', effort: 'S', status: 'open', evidence: { screenshot: 'screens/admin/x/1440.png', selector: '#x' },
};

describe('held: findings.json cannot reach outside its data', () => {
  it('a severity or app of "__proto__"/"constructor" never writes onto Object.prototype', () => {
    const before = Object.keys(Object.prototype).length;
    countFindings([
      { ...valid, severity: '__proto__', app: 'admin' },
      { ...valid, severity: 'minor', app: '__proto__' },
      { ...valid, severity: 'constructor', app: 'total' },
      JSON.parse('{"severity":"minor","app":"admin","__proto__":{"polluted":true}}'),
    ]);
    parseReportCounts('<!-- severity-counts:start -->\n| __proto__ | 1 | 1 | 1 | 3 |\n| constructor | 1 | 1 | 1 | 3 |\n<!-- severity-counts:end -->');
    expect(Object.keys(Object.prototype).length).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('a cited screenshot cannot climb out of the screens folder', () => {
    for (const screenshot of ['screens/../../../etc/passwd.png', 'screens/a/../../b.png', '/etc/x.png', 'screens\\..\\x.png', 'screens/a/%2e%2e/b.png']) {
      const errors = validateFindings([{ ...valid, evidence: { screenshot, selector: '#x' } }], { screenshotExists: () => true });
      expect(errors.join(' '), screenshot).toMatch(/screenshot must be a screens/);
    }
  });

  it('a hostile id, Hindi or emoji text or a non-object entry is reported, not thrown', () => {
    expect(() => validateFindings([null, 7, { ...valid, id: 'UX-ADM-001\nUX-MEM-002' }, { ...valid, id: 'UX-ADM-002', title: 'बटन 🔥 छोटा है' }])).not.toThrow();
    expect(validateFindings([{ ...valid, id: 'UX-ADM-001\nUX-MEM-002' }]).join(' ')).toMatch(/id must look like/);
  });
});

describe('held: measured text cannot restructure the generated markdown', () => {
  it('a cell keeps pipes and newlines inside one table cell', () => {
    expect(cell('a | b\n| injected | row |')).toBe('a \\| b \\| injected \\| row \\|');
  });

  it('a generated section containing $& or $\' is inserted literally', () => {
    const doc = 'top\n<!-- coverage:start -->\nold\n<!-- coverage:end -->\nbottom';
    expect(replaceBetweenMarkers(doc, 'coverage', "x $& $' $` y")).toBe("top\n<!-- coverage:start -->\nx $& $' $` y\n<!-- coverage:end -->\nbottom");
  });
});
