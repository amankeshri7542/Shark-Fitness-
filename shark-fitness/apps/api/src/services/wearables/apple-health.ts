import { StringDecoder } from 'node:string_decoder';
import { SaxesParser } from 'saxes';
import type { WearableSample } from '@shark/domain';
import { WearableFileError, findZipEntry, inflateEntry, looksLikeZip } from './zip.js';

/**
 * Apple Health export (`export.zip` from Health → profile → Export All Health
 * Data, or the `export.xml` inside it).
 *
 * Format assumptions, written down because nothing here was checked against a
 * real phone (docs/phases/S08/PHASE-NOTES-community.md, KNOWN-ISSUES):
 *
 * - The archive holds `apple_health_export/export.xml`; `export_cda.xml` and
 *   workout routes are ignored.
 * - Steps are `<Record type="HKQuantityTypeIdentifierStepCount" sourceName=…
 *   startDate="2024-01-01 07:00:00 +0530" endDate=… value="123"/>`.
 * - Sleep is `<Record type="HKCategoryTypeIdentifierSleepAnalysis" …
 *   value="HKCategoryValueSleepAnalysisAsleep…"/>`; `InBed` and `Awake` are
 *   time in bed, not sleep, and are skipped.
 *
 * The XML is parsed by saxes, a streaming non-validating parser that never
 * reads a DTD: an entity it was not built with is an error, so neither an
 * external entity (XXE) nor a nested one (billion laughs) is ever expanded. A
 * DOCTYPE that declares any entity is refused before that point, so the member
 * hears "unsafe file" rather than "unreadable".
 */

const MAX_XML_BYTES = 200 * 1024 * 1024;
const STEP_TYPE = 'HKQuantityTypeIdentifierStepCount';
const SLEEP_TYPE = 'HKCategoryTypeIdentifierSleepAnalysis';
const ASLEEP = new Set([
  'HKCategoryValueSleepAnalysisAsleep',
  'HKCategoryValueSleepAnalysisAsleepUnspecified',
  'HKCategoryValueSleepAnalysisAsleepCore',
  'HKCategoryValueSleepAnalysisAsleepDeep',
  'HKCategoryValueSleepAnalysisAsleepREM',
]);
const DATE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;

/** `2024-01-01 07:00:00 +0530` → instant and offset, or null. */
export function parseAppleDate(value: string | undefined): { ms: number; offsetMinutes: number } | null {
  const match = value ? DATE.exec(value) : null;
  if (!match) return null;
  const [, y, mo, d, h, mi, s, sign, oh, om] = match;
  const offsetMinutes = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om));
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (!Number.isFinite(wall)) return null;
  return { ms: wall - offsetMinutes * 60_000, offsetMinutes };
}

export interface ParseLimits {
  fromMs: number;
  toMs: number;
  maxSamples: number;
}

export async function parseAppleHealth(bytes: Buffer, limits: ParseLimits): Promise<WearableSample[]> {
  const samples: WearableSample[] = [];
  const parser = new SaxesParser();
  let sawRoot = false;

  parser.on('doctype', (doctype) => {
    if (/<!ENTITY/i.test(doctype)) throw new WearableFileError('UNSAFE_XML', 'That file declares XML entities, which a health export never does.');
  });
  parser.on('error', (error) => {
    if (error instanceof WearableFileError) throw error;
    throw new WearableFileError('UNREADABLE', 'That file is not a readable Apple Health export.');
  });
  parser.on('opentag', (node) => {
    if (!sawRoot) {
      if (node.name !== 'HealthData') throw new WearableFileError('WRONG_FILE', 'That is not an Apple Health export.');
      sawRoot = true;
      return;
    }
    if (node.name !== 'Record') return;
    const attributes = node.attributes as Record<string, string>;
    const type = attributes.type;
    if (type !== STEP_TYPE && type !== SLEEP_TYPE) return;
    const start = parseAppleDate(attributes.startDate);
    const end = parseAppleDate(attributes.endDate);
    if (!start || !end || end.ms < start.ms) return;
    if (end.ms < limits.fromMs || start.ms > limits.toMs) return;
    const origin = (attributes.sourceName ?? 'Apple Health').slice(0, 80);
    if (type === STEP_TYPE) {
      const value = Number(attributes.value);
      if (!Number.isFinite(value) || value < 0) return;
      samples.push({ kind: 'steps', origin, startMs: start.ms, endMs: end.ms, offsetMinutes: start.offsetMinutes, value });
    } else {
      if (!ASLEEP.has(attributes.value ?? '')) return;
      samples.push({ kind: 'sleep', origin, startMs: start.ms, endMs: end.ms, offsetMinutes: end.offsetMinutes, value: 0 });
    }
    if (samples.length > limits.maxSamples) {
      throw new WearableFileError('TOO_MANY_RECORDS', 'That export holds more records than this importer reads at once.');
    }
  });

  const decoder = new StringDecoder('utf8');
  const feed = (chunk: Buffer): void => {
    parser.write(decoder.write(chunk));
  };

  if (looksLikeZip(bytes)) {
    const entry = findZipEntry(bytes, (name) => name === 'export.xml' || name.endsWith('/export.xml'));
    if (!entry) throw new WearableFileError('WRONG_FILE', 'That archive has no export.xml in it. Is it an Apple Health export?');
    await inflateEntry(entry, MAX_XML_BYTES, feed);
  } else {
    const head = bytes.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (!head.startsWith('<')) throw new WearableFileError('WRONG_FILE', 'That is not an Apple Health export.');
    if (bytes.length > MAX_XML_BYTES) throw new WearableFileError('TOO_LARGE', 'That export is too large.');
    feed(bytes);
  }
  parser.write(decoder.end());
  parser.close();
  if (!sawRoot) throw new WearableFileError('WRONG_FILE', 'That is not an Apple Health export.');
  return samples;
}
