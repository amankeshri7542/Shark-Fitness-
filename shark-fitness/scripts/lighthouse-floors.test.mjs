import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from './lighthouse-floors.mjs';

const floors = { member: { performance: 75, accessibility: 92 } };

test('a page at or over its floors passes', () => {
  assert.deepEqual(judge([{ app: 'member', slug: 'home', scores: { performance: 75, accessibility: 97, seo: 10 } }], floors), []);
});

test('a score under its floor fails, naming the page and category', () => {
  assert.deepEqual(judge([{ app: 'member', slug: 'book', scores: { performance: 70, accessibility: 97 } }], floors), ['member/book: performance 70 < floor 75']);
});

test('a skipped page, an unknown app or no results at all fail rather than pass vacuously', () => {
  assert.equal(judge([], floors).length, 1);
  assert.match(judge([{ app: 'member', slug: 'pass', skipped: 'no network' }], floors)[0], /not measured/);
  assert.match(judge([{ app: 'kiosk', slug: 'x', scores: {} }], floors)[0], /no floor/);
});
