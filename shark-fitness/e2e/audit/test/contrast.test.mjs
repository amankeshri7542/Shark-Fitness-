import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { composite, contrastRatio, displayRatio, luminance, parseColor, parseThemes, verdict } from '../lib/contrast.mjs';
import { WORKSPACE_ROOT } from '../lib/paths.mjs';

const black = { r: 0, g: 0, b: 0, a: 1 };
const white = { r: 255, g: 255, b: 255, a: 1 };

test('relative luminance of black and white', () => {
  assert.equal(luminance(black), 0);
  assert.ok(Math.abs(luminance(white) - 1) < 1e-9);
});

test('black on white is 21:1, in either order', () => {
  assert.ok(Math.abs(contrastRatio(black, white) - 21) < 1e-9);
  assert.ok(Math.abs(contrastRatio(white, black) - 21) < 1e-9);
});

test('#777 on white is just under AA for normal text; #767676 just passes', () => {
  const grey = contrastRatio(parseColor('#777777'), white);
  assert.ok(grey > 4.47 && grey < 4.5, String(grey));
  assert.equal(verdict(grey, 'text'), 'large-only');
  assert.equal(verdict(contrastRatio(parseColor('#767676'), white), 'text'), 'pass');
});

test('thresholds: text 4.5 and 3.0, non-text 3.0', () => {
  assert.equal(verdict(4.5, 'text'), 'pass');
  assert.equal(verdict(4.499, 'text'), 'large-only');
  assert.equal(verdict(3, 'text'), 'large-only');
  assert.equal(verdict(2.999, 'text'), 'fail');
  assert.equal(verdict(3, 'non-text'), 'pass');
  assert.equal(verdict(2.999, 'non-text'), 'fail');
});

test('a ratio is displayed rounded down, so 4.499 never reads as 4.50', () => {
  assert.equal(displayRatio(4.499), 4.49);
  assert.equal(displayRatio(4.5), 4.5);
  assert.equal(displayRatio(20.999), 20.99);
});

test('parses hex and rgb()/rgba() colours, and nothing else', () => {
  assert.deepEqual(parseColor('#fff'), white);
  assert.deepEqual(parseColor('#04080B'), { r: 4, g: 8, b: 11, a: 1 });
  assert.deepEqual(parseColor('rgb(70, 200, 221)'), { r: 70, g: 200, b: 221, a: 1 });
  assert.deepEqual(parseColor('rgba(236, 244, 246, 0.65)'), { r: 236, g: 244, b: 246, a: 0.65 });
  assert.equal(parseColor('var(--sf-foam)'), null);
  assert.equal(parseColor('#12345'), null);
  assert.equal(parseColor('transparent'), null);
});

test('a translucent colour is composited over the surface before measuring', () => {
  const half = { r: 255, g: 255, b: 255, a: 0.5 };
  assert.deepEqual(composite(half, black), { r: 127.5, g: 127.5, b: 127.5, a: 1 });
  const expected = contrastRatio({ r: 127.5, g: 127.5, b: 127.5, a: 1 }, black);
  assert.ok(Math.abs(contrastRatio(half, black) - expected) < 1e-12);
  // Fully transparent text has no contrast at all with what it sits on.
  assert.ok(Math.abs(contrastRatio({ ...white, a: 0 }, black) - 1) < 1e-12);
});

test('token parser: both theme blocks, comments ignored, light inherits what it does not override', () => {
  const css = `
    :root, :root[data-theme="dark"] {
      /* the canvas */
      --sf-abyss: #04080b;
      --sf-foam: #ecf4f6;
      --sf-radius: 0px;
    }
    :root[data-theme="light"] { --sf-abyss: #eef2f4; --sf-foam: #0b1418; }
  `;
  const themes = parseThemes(css);
  assert.deepEqual(themes.dark, { abyss: '#04080b', foam: '#ecf4f6', radius: '0px' });
  assert.deepEqual(themes.light, { abyss: '#eef2f4', foam: '#0b1418', radius: '0px' });
});

test('token parser refuses a stylesheet with a theme block missing', () => {
  assert.throws(() => parseThemes(':root, :root[data-theme="dark"] { --sf-abyss: #000; }'), /no light theme block/);
  assert.throws(() => parseThemes('body { color: red }'), /no dark theme block/);
});

test('the real Sonar tokens parse: both themes, every colour the table needs', () => {
  const themes = parseThemes(readFileSync(resolve(WORKSPACE_ROOT, 'packages/design-tokens/src/sonar.css'), 'utf8'));
  for (const theme of ['dark', 'light']) {
    for (const token of ['abyss', 'hull', 'panel', 'foam', 'foam-65', 'sonar', 'flare', 'kelp', 'chum', 'line', 'line-strong', 'on-accent']) {
      assert.ok(parseColor(themes[theme][token]), `${theme} --sf-${token} = ${themes[theme][token]}`);
    }
  }
  assert.notEqual(themes.dark.abyss, themes.light.abyss);
  // The design's own promise: body text on the canvas clears AA in both themes.
  for (const theme of ['dark', 'light']) {
    assert.ok(contrastRatio(parseColor(themes[theme].foam), parseColor(themes[theme].abyss)) >= 4.5, theme);
  }
});
