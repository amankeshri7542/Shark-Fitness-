import { describe, expect, it } from 'vitest';
import { checkCatalogue, checkSourceCatalogue, formatReport } from '@shark/i18n';
import { en } from '../en';
import { ptEn } from '../en-pt';
import { communityEn } from '../en-community';
import { communityHi } from '../hi-community';

/**
 * The community and data catalogue (S08) lives beside the main one so it stays
 * out of the main chunk (lib/i18n-community.ts). The same gate as the main
 * catalogue applies (catalogue.test.ts), and no key may shadow another
 * catalogue's.
 */
describe('community catalogue', () => {
  it('English: every key follows area.thing, every message parses, and no key repeats another catalogue', () => {
    const report = checkSourceCatalogue(communityEn);
    expect(report.errors).toEqual([]);
    for (const key of Object.keys(communityEn)) {
      expect(Object.hasOwn(en, key), key).toBe(false);
      expect(Object.hasOwn(ptEn, key), key).toBe(false);
    }
  });

  it('Hindi: no stale keys, no empty text, same arguments as the English, and Devanagari throughout', () => {
    const report = checkCatalogue(communityEn, communityHi, 'hi');
    expect(report.errors).toEqual([]);
    console.info(formatReport('member community', report));
    // Every string has a Hindi draft (review pending, PHASE-NOTES-community).
    expect(report.coverage).toBe(100);
    for (const [key, text] of Object.entries(communityHi)) expect(text, key).toMatch(/[ऀ-ॿ]/);
  });
});
