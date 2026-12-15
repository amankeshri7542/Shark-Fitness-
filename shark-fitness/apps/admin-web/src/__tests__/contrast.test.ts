import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * S12 (UX-ADM-002): the console raises the muted text steps (`foam-50`, `foam-45`,
 * `foam-35`) in `src/styles.css`. This computes every pair the way the browser
 * paints it (translucent ink over the surface, a wash over its surface) and holds
 * each to WCAG 1.4.3's 4.5:1 for small text, in both themes. The surfaces come from
 * the shared tokens, so a surface change is checked too.
 */

type Rgba = { r: number; g: number; b: number; a: number };

const root = resolve(__dirname, '../..');
const tokensCss = readFileSync(resolve(root, '../../packages/design-tokens/src/sonar.css'), 'utf8');
const consoleCss = readFileSync(resolve(root, 'src/styles.css'), 'utf8');

function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/.exec(value.trim());
  if (!rgba) throw new Error(`not a colour: ${value}`);
  return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});

function luminance({ r, g, b }: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const ratio = (fg: Rgba, bg: Rgba) => {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** `--sf-name: value;` declarations of the block whose selector list ends with `selector {`. */
function block(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(at, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--sf-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const SURFACES = ['abyss', 'hull', 'panel', 'overlay', 'shelf-top', 'shelf-mid'];
const WASHES = ['wash-sonar', 'wash-sonar-soft', 'wash-flare', 'wash-chum', 'wash-kelp'];
const MUTED = ['foam-50', 'foam-45', 'foam-35'];

const themes = {
  dark: { tokens: block(tokensCss, ':root[data-theme="dark"]'), console: block(consoleCss, ':root[data-theme="dark"]') },
  light: { tokens: block(tokensCss, ':root[data-theme="light"]'), console: block(consoleCss, ':root[data-theme="light"]') },
};

describe('console muted text contrast (WCAG 1.4.3)', () => {
  for (const [theme, { tokens, console: overrides }] of Object.entries(themes)) {
    it(`clears 4.5:1 for every muted step on every surface and wash, ${theme}`, () => {
      const backgrounds = [
        ...SURFACES.map((s) => parse(tokens[s]!)),
        ...WASHES.flatMap((w) => ['abyss', 'panel'].map((s) => over(parse(tokens[w]!), parse(tokens[s]!)))),
      ];
      const failures: string[] = [];
      for (const step of MUTED) {
        expect(overrides[step], `${theme} ${step} is set by the console`).toBeDefined();
        for (const bg of backgrounds) {
          const r = ratio(over(parse(overrides[step]!), bg), bg);
          if (r < 4.5) failures.push(`${step} ${r.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    });

    it(`keeps the muted steps in order, ${theme}`, () => {
      const alpha = (step: string) => parse(overrides[step]!).a;
      expect(alpha('foam-50')).toBeGreaterThanOrEqual(alpha('foam-45'));
      expect(alpha('foam-45')).toBeGreaterThanOrEqual(alpha('foam-35'));
    });
  }
});
