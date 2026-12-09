import { SOURCE_LOCALE, type Locale } from './locales.js';
import { MessageSyntaxError, argumentsOf, parseMessage, type ArgumentUse } from './message.js';
import type { Messages } from './translator.js';

/**
 * The checks that keep catalogues honest. Run by a unit test in each app and
 * by `pnpm i18n:check` in CI, so a translator's slip (a renamed placeholder, a
 * plural without `other`, a key that no longer exists) fails the build
 * instead of reaching a member.
 */

export interface CatalogueReport {
  locale: Locale;
  /** Keys in the source catalogue. */
  total: number;
  /** Keys this language has its own text for. */
  translated: number;
  /** 0–100, rounded down: 99.9 % is not "fully translated". */
  coverage: number;
  /** Source keys with no text in this language (they fall back to the source). */
  missing: string[];
  /** Anything that must be fixed before the catalogue ships. */
  errors: string[];
}

/** `area.thing` or `area.thing.detail`: lower camel segments separated by dots. */
export const KEY_PATTERN = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;

function parseOrError(text: string): ArgumentUse[] | string {
  try {
    return argumentsOf(parseMessage(text));
  } catch (error) {
    if (error instanceof MessageSyntaxError) return error.message;
    throw error;
  }
}

// Deduplicated after folding number into argument: a source reading {n} and {n, number} reads n once.
const signature = (uses: ArgumentUse[]): string => [...new Set(uses.map((use) => `${use.name}:${use.type === 'number' ? 'argument' : use.type}`))].join(', ') || '(none)';

/** The source catalogue: key naming, no empty text, every message parses. */
export function checkSourceCatalogue(source: Messages): CatalogueReport {
  const errors: string[] = [];
  const keys = Object.keys(source).sort();
  for (const key of keys) {
    const text = source[key];
    if (!KEY_PATTERN.test(key)) errors.push(`${key}: key must look like area.thing (lower camel segments separated by dots)`);
    if (typeof text !== 'string' || text.trim() === '') {
      errors.push(`${key}: empty message`);
      continue;
    }
    if (text !== text.trim()) errors.push(`${key}: leading or trailing white space`);
    const uses = parseOrError(text);
    if (typeof uses === 'string') errors.push(`${key}: ${uses}`);
  }
  return { locale: SOURCE_LOCALE, total: keys.length, translated: keys.length - errors.filter((e) => e.endsWith('empty message')).length, coverage: 100, missing: [], errors };
}

/**
 * A translated catalogue against the source: no stale keys, no empty text,
 * every message parses, and each message reads exactly the arguments its
 * source reads, the same way (a plural stays a plural). `{n}` and
 * `{n, number}` are interchangeable: how a number is shown is the
 * translator's call.
 */
export function checkCatalogue(source: Messages, target: Readonly<Record<string, string | undefined>>, locale: Locale): CatalogueReport {
  const errors: string[] = [];
  const sourceKeys = Object.keys(source).sort();
  const known = new Set(sourceKeys);
  let translated = 0;
  const missing: string[] = [];

  for (const key of Object.keys(target).sort()) {
    if (!known.has(key)) errors.push(`${key}: not in the source catalogue (renamed or removed?)`);
  }
  for (const key of sourceKeys) {
    if (!Object.hasOwn(target, key) || target[key] === undefined) {
      missing.push(key);
      continue;
    }
    const text = target[key];
    if (typeof text !== 'string' || text.trim() === '') {
      errors.push(`${key}: empty translation (remove the key to fall back to the source)`);
      continue;
    }
    if (text !== text.trim()) errors.push(`${key}: leading or trailing white space`);
    const uses = parseOrError(text);
    if (typeof uses === 'string') {
      errors.push(`${key}: ${uses}`);
      continue;
    }
    const expected = parseOrError(source[key]!);
    if (typeof expected !== 'string' && signature(expected) !== signature(uses)) {
      errors.push(`${key}: arguments differ from the source: source reads ${signature(expected)}; translation reads ${signature(uses)}`);
      continue;
    }
    translated += 1;
  }
  const total = sourceKeys.length;
  return { locale, total, translated, coverage: total === 0 ? 100 : Math.floor((translated / total) * 100), missing, errors };
}

/** One line per catalogue, for the CI log. */
export function formatReport(surface: string, report: CatalogueReport): string {
  return `${surface} ${report.locale}: ${report.translated}/${report.total} keys (${report.coverage} %), ${report.errors.length} error(s)`;
}
