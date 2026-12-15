import { describe, expect, it } from 'vitest';
import { checkCatalogue, checkSourceCatalogue, formatReport } from '@shark/i18n';
import { en } from '../en';

/**
 * Every screen catalogue (S08, lib/i18n-screen.ts): the main catalogue's gate,
 * applied to each `en-<area>.ts` / `hi-<area>.ts` pair found on disk, so a new
 * screen's words are checked without anyone remembering to add them here.
 *
 * The pairs are complete on purpose: a lazy screen's Hindi draft covers the
 * whole screen. Hindi as a language stays a scaffold through the main
 * catalogue (catalogue.test.ts) until a native speaker has reviewed it all.
 */
type Catalogue = Record<string, string>;
const english = import.meta.glob<Record<string, Catalogue>>('../en-*.ts', { eager: true });
const hindi = import.meta.glob<Record<string, Catalogue>>('../hi-*.ts', { eager: true });

const only = (module: Record<string, unknown>): Catalogue => {
  const catalogues = Object.values(module).filter((value): value is Catalogue => typeof value === 'object' && value !== null);
  expect(catalogues).toHaveLength(1);
  return catalogues[0]!;
};

const areas = Object.keys(english).map((path) => /en-([a-z-]+)\.ts$/.exec(path)![1]!);

/** Personal training (S07) has its own, older gate in catalogue.test.ts and is not complete yet (K-66). */
const PARTIAL = new Set(['pt']);

/**
 * A name the member reads in its own script: the switch offers "English" to a
 * Hindi reader the way it offers "हिन्दी" to an English one.
 */
const KEPT_IN_LATIN = new Set(['profile.language.en']);

/** Words a reader reads, with the placeholders and ICU syntax taken out. */
const words = (message: string): string => message.replace(/\{[^{}]*\}/g, ' ').replace(/[{}#]/g, ' ');

describe('screen catalogues', () => {
  it('finds every screen area, each with a Hindi file', () => {
    expect(areas.length).toBeGreaterThanOrEqual(7);
    for (const area of areas) expect(Object.keys(hindi), area).toContain(`../hi-${area}.ts`);
    expect(Object.keys(hindi)).toHaveLength(areas.length);
  });

  it('no key is defined twice, across the main catalogue and every screen', () => {
    const seen = new Map<string, string>(Object.keys(en).map((key) => [key, 'en.ts']));
    for (const area of areas) {
      for (const key of Object.keys(only(english[`../en-${area}.ts`]!))) {
        expect(seen.get(key), `${key} in en-${area}.ts`).toBeUndefined();
        seen.set(key, `en-${area}.ts`);
      }
    }
  });

  describe.each(areas)('%s', (area) => {
    const source = only(english[`../en-${area}.ts`]!);
    const translation = only(hindi[`../hi-${area}.ts`]!);

    it('English: every key follows area.thing and every message parses', () => {
      expect(checkSourceCatalogue(source).errors).toEqual([]);
    });

    it('Hindi: no stale keys, no empty text, the same arguments, every key translated, in Devanagari', () => {
      const report = checkCatalogue(source, translation, 'hi');
      expect(report.errors).toEqual([]);
      console.info(formatReport(`member ${area}`, report));
      if (!PARTIAL.has(area)) expect(report.coverage).toBe(100);
      for (const [key, text] of Object.entries(translation)) {
        // Text with words in it is Hindi; a message that is only placeholders ("{time} · {name}") has none to translate.
        if (/[A-Za-z]/.test(words(text)) && !KEPT_IN_LATIN.has(key)) expect(text, key).toMatch(/[ऀ-ॿ]/);
      }
    });
  });
});
