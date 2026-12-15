import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wrongPage } from '../lib/landed.mjs';

const at = (url) => ({ finalDisplayedUrl: url });

test('the requested page is accepted, with or without a trailing slash, query or fragment', () => {
  assert.equal(wrongPage('/app/book', at('http://127.0.0.1:4173/app/book')), null);
  assert.equal(wrongPage('/app/', at('http://127.0.0.1:4173/app')), null);
  assert.equal(wrongPage('/admin/', at('http://127.0.0.1:4173/admin/')), null);
  assert.equal(wrongPage('/', at('http://127.0.0.1:4173/')), null);
  assert.equal(wrongPage('/app/pass', at('http://127.0.0.1:4173/app/pass?from=home#qr')), null);
});

test('a redirect to sign-in is refused and named as signed out', () => {
  const problem = wrongPage('/app/workout', at('http://127.0.0.1:4173/app/sign-in'));
  assert.match(problem, /asked for \/app\/workout, Lighthouse ended on \/app\/sign-in/);
  assert.match(problem, /signed out/);
  assert.match(wrongPage('/admin/', at('http://127.0.0.1:4173/admin/sign-in?redirect=%2F')), /ended on \/admin\/sign-in\?redirect=%2F \(signed out/);
});

test('the sign-in screen itself is the page asked for there', () => {
  assert.equal(wrongPage('/app/sign-in', at('http://127.0.0.1:4173/app/sign-in')), null);
});

test('any other page is refused too, without blaming the session', () => {
  const problem = wrongPage('/app/book', at('http://127.0.0.1:4173/app/'));
  assert.match(problem, /asked for \/app\/book, Lighthouse ended on \/app$/);
});

test('older reports (finalUrl) are read; a report with neither is refused', () => {
  assert.equal(wrongPage('/app/book', { finalUrl: 'http://127.0.0.1:4173/app/book' }), null);
  assert.match(wrongPage('/app/book', {}), /names no final URL/);
  assert.match(wrongPage('/app/book', at('not a url')), /is not a URL/);
});
