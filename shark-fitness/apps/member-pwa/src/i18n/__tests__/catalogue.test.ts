import { describe, expect, it } from 'vitest';
import { PREDATOR_COPY, type CopyKey } from '@shark/design-tokens';
import { LOCALES, checkCatalogue, checkSourceCatalogue, formatReport, type LocaleInfo } from '@shark/i18n';
import { en } from '../en';
import { hi } from '../hi';
import { ptEn } from '../en-pt';
import { ptHi } from '../hi-pt';

/**
 * The catalogue gate (ENGINEERING-STANDARDS §8 "every user-facing string in
 * the i18n catalog"): a renamed placeholder, a plural without `other`, a key
 * that no longer exists or an empty translation fails here, not on a phone.
 */
describe('member catalogue', () => {
  it('English: every key follows area.thing and every message parses', () => {
    const report = checkSourceCatalogue(en);
    expect(report.errors).toEqual([]);
    expect(report.total).toBeGreaterThan(60);
  });

  it('carries both registers of every tone string, word for word', () => {
    for (const key of Object.keys(PREDATOR_COPY) as CopyKey[]) {
      expect(en[`tone.${key}.predator`]).toBe(PREDATOR_COPY[key].predator);
      expect(en[`tone.${key}.plain`]).toBe(PREDATOR_COPY[key].plain);
    }
  });

  it('Hindi: no stale keys, no empty text, same arguments as the English', () => {
    const report = checkCatalogue(en, hi, 'hi');
    expect(report.errors).toEqual([]);
    // Printed in the test log so a phase can see how far the language is.
    console.info(formatReport('member', report));
    expect(report.translated).toBeGreaterThan(0);
  });

  it('Hindi translates the plain register only until a Hindi predator voice is approved', () => {
    expect(Object.keys(hi).filter((key) => key.endsWith('.predator'))).toEqual([]);
  });

  it('a scaffold language is not complete, and a complete language is not left as a scaffold', () => {
    const report = checkCatalogue(en, hi, 'hi');
    // Flip LOCALES.hi.status to "ready" only when this reaches 100 (and a native speaker has reviewed it).
    const status = (LOCALES.hi as LocaleInfo).status;
    if (status === 'ready') expect(report.coverage).toBe(100);
    else expect(report.coverage).toBeLessThan(100);
  });

  it('Hindi text is Hindi: every translation contains Devanagari', () => {
    for (const [key, text] of Object.entries(hi)) {
      expect(text, key).toMatch(/[ऀ-ॿ]/);
    }
  });
});

/**
 * The personal training catalogue (S07, K-66) lives beside the main one so it
 * stays out of the main chunk (lib/i18n-pt.ts). The same gate applies.
 */
describe('personal training catalogue', () => {
  it('English: every key follows pt.thing, every message parses, and no key repeats the main catalogue', () => {
    const report = checkSourceCatalogue(ptEn);
    expect(report.errors).toEqual([]);
    for (const key of Object.keys(ptEn)) {
      expect(key.startsWith('pt.'), key).toBe(true);
      expect(Object.hasOwn(en, key), key).toBe(false);
    }
  });

  it('Hindi: no stale keys, no empty text, same arguments as the English, and Devanagari throughout', () => {
    const report = checkCatalogue(ptEn, ptHi, 'hi');
    expect(report.errors).toEqual([]);
    console.info(formatReport('member pt', report));
    expect(report.translated).toBeGreaterThan(0);
    for (const [key, text] of Object.entries(ptHi)) expect(text, key).toMatch(/[ऀ-ॿ]/);
  });
});
