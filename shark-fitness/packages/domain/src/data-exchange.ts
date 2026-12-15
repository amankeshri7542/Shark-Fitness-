/* ============================================================================
   Data exchange rules (S09): when a synced record is in step, what moves in
   which direction, and when two sides disagree badly enough that a person has
   to choose. Pure, so the rules are tested without a database or an adapter.

   Every compared value is text or null, normalized by the caller first (a
   trimmed name, a lower-case email, a phone as typed but trimmed), so "the
   same" means the same here and in the database.
   ========================================================================= */

export type FieldValues = Record<string, string | null>;

export interface FieldConflict {
  field: string;
  /** What both sides held after the last sync; null on a first link. */
  base: string | null;
  ours: string | null;
  theirs: string | null;
}

export type SyncPlan =
  | {
      kind: 'in_sync' | 'apply';
      /** Fields to write on our side, with the other side's value. */
      pull: FieldValues;
      /** Fields to send to the other side, with ours. Empty for a one-way entity. */
      push: FieldValues;
      /** What to remember as agreed once the pull and push are done. */
      base: FieldValues;
    }
  | {
      kind: 'conflict';
      reason: 'first_link' | 'both_changed';
      conflicts: FieldConflict[];
    };

/**
 * The conflict rules, field by field against the last agreed values:
 *
 * - changed on neither side: nothing to do;
 * - changed on their side only: take theirs;
 * - changed on our side only: send ours (two-way), or keep ours and leave the
 *   agreed value as it was (one-way: the next sync still sees our edit);
 * - changed on both sides to the same value: agreed, nothing to move;
 * - changed on both sides to different values: a conflict.
 *
 * With no earlier sync (`base` null, a record linked by its external id the
 * first time, typically one imported from a CSV), any field where the two
 * sides differ is a conflict: neither side can be known to be newer.
 *
 * A record with any conflict is held whole: nothing of it is applied until a
 * person resolves it, so a half-applied record never exists.
 */
export function planSync(
  fields: readonly string[],
  base: FieldValues | null,
  ours: FieldValues,
  theirs: FieldValues,
  options: { twoWay: boolean },
): SyncPlan {
  const value = (values: FieldValues, field: string) => values[field] ?? null;
  if (base === null) {
    const conflicts = fields
      .filter((field) => value(ours, field) !== value(theirs, field))
      .map((field) => ({ field, base: null, ours: value(ours, field), theirs: value(theirs, field) }));
    if (conflicts.length > 0) return { kind: 'conflict', reason: 'first_link', conflicts };
    return { kind: 'in_sync', pull: {}, push: {}, base: pick(fields, theirs) };
  }

  const pull: FieldValues = {};
  const push: FieldValues = {};
  const next: FieldValues = {};
  const conflicts: FieldConflict[] = [];
  for (const field of fields) {
    const was = value(base, field);
    const mine = value(ours, field);
    const other = value(theirs, field);
    const oursChanged = mine !== was;
    const theirsChanged = other !== was;
    if (!oursChanged && !theirsChanged) next[field] = was;
    else if (theirsChanged && !oursChanged) {
      pull[field] = other;
      next[field] = other;
    } else if (oursChanged && !theirsChanged) {
      if (options.twoWay) {
        push[field] = mine;
        next[field] = mine;
      } else next[field] = was;
    } else if (mine === other) next[field] = mine;
    else conflicts.push({ field, base: was, ours: mine, theirs: other });
  }
  if (conflicts.length > 0) return { kind: 'conflict', reason: 'both_changed', conflicts };
  const moved = Object.keys(pull).length + Object.keys(push).length;
  return { kind: moved === 0 ? 'in_sync' : 'apply', pull, push, base: next };
}

export type ConflictChoice = 'ours' | 'theirs';

/**
 * A person's answer to a conflict: every conflicting field takes our value or
 * theirs. Returns what to write on our side, what to send to theirs, and the
 * new agreed values for those fields. Throws when a field is left unanswered
 * or an unknown field is named, so a resolution is never partial.
 */
export function resolveConflictFields(
  conflicts: readonly FieldConflict[],
  choices: Record<string, ConflictChoice>,
): { pull: FieldValues; push: FieldValues; base: FieldValues } {
  const known = new Set(conflicts.map((conflict) => conflict.field));
  for (const field of Object.keys(choices)) if (!known.has(field)) throw new Error(`"${field}" is not one of this conflict's fields.`);
  const pull: FieldValues = {};
  const push: FieldValues = {};
  const base: FieldValues = {};
  for (const conflict of conflicts) {
    const choice = choices[conflict.field];
    if (!choice) throw new Error(`Choose a value for "${conflict.field}".`);
    if (choice === 'theirs') {
      pull[conflict.field] = conflict.theirs;
      base[conflict.field] = conflict.theirs;
    } else {
      push[conflict.field] = conflict.ours;
      base[conflict.field] = conflict.ours;
    }
  }
  return { pull, push, base };
}

function pick(fields: readonly string[], values: FieldValues): FieldValues {
  return Object.fromEntries(fields.map((field) => [field, values[field] ?? null]));
}

/* ---------------------------------------------------------------------------
   Accounting export arithmetic
   ------------------------------------------------------------------------- */

/** Paise to a plain decimal amount with two places, exactly: 123456 → "1234.56", -5 → "-0.05". */
export function minorToDecimal(minor: number): string {
  if (!Number.isSafeInteger(minor)) throw new Error('Amounts are whole paise.');
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** `2026-04-01` → `01-04-2026`, the date form Tally's import templates use. */
export function tallyDate(isoDay: string): string {
  const [year, month, day] = isoDay.split('-');
  return `${day}-${month}-${year}`;
}
