import type { LicenceInput, TenantLicence } from '@shark/contracts';
import { MODULES, isModuleKey, missingDependencies, type ModuleKey } from '@shark/domain';

/* ============================================================================
   The arithmetic behind the platform console's licence forms (S03).

   Kept apart from the screens so the rules are plain functions: what a day
   picked in a date box means as an instant, which licences a form sends, and
   what is wrong with it before anything is sent. The server checks all of
   this again (services/platform.ts parseLicences); these checks only save a
   round trip and say it in the operator's words.

   A day is read on the operator's own device: "trial ends on 31 January"
   means up to the last moment of 31 January where the operator is sitting.
   Nothing here picks a trial length: a trial carries the end date somebody
   typed, or it is not sent.
   ========================================================================= */

export type LicenceChoice = LicenceInput['status'];

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` for an instant, on the operator's device; '' for none. */
export function dayOf(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The last moment of a day on the operator's device, as an ISO instant; null for anything that is not a real day. */
export function endOfDay(day: string): string | null {
  const match = DAY.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const end = new Date(year, month - 1, date, 23, 59, 59, 999);
  // 2027-02-30 rolls into March: a day that does not exist is not a day.
  if (end.getFullYear() !== year || end.getMonth() !== month - 1 || end.getDate() !== date) return null;
  return end.toISOString();
}

/** Whether a picked day has not finished yet. */
export function dayNotOver(day: string, now: number): boolean {
  const end = endOfDay(day);
  return end !== null && Date.parse(end) > now;
}

/** One module's row in a licence form. */
export interface LicenceDraft {
  on: boolean;
  status: LicenceChoice;
  trialEnds: string;
  paidUntil: string;
  /** What the server holds now, so an untouched date is sent back exactly as it was. */
  original: { trialEndsAt: string | null; expiresAt: string | null };
}

export type LicenceDrafts = Record<string, LicenceDraft>;

/** The form as the gym's licences stand today. */
export function draftsFrom(licences: readonly TenantLicence[]): LicenceDrafts {
  return Object.fromEntries(
    licences.map((licence) => [
      licence.module,
      {
        on: licence.status !== null,
        status: licence.status ?? 'active',
        trialEnds: dayOf(licence.trialEndsAt),
        paidUntil: dayOf(licence.expiresAt),
        original: { trialEndsAt: licence.trialEndsAt, expiresAt: licence.expiresAt },
      },
    ]),
  );
}

function instantFor(day: string, original: string | null): string | null {
  if (!day) return null;
  // Unchanged: keep the server's own instant rather than rounding it to a day's end.
  if (original && dayOf(original) === day) return original;
  return endOfDay(day);
}

/**
 * The whole set the form describes, in the order of `modules`. A module that
 * is off is left out: the server reads a missing module as "not included".
 */
export function licencesFrom(drafts: LicenceDrafts, modules: readonly string[]): LicenceInput[] {
  return modules.flatMap((module) => {
    const draft = drafts[module];
    if (!draft?.on) return [];
    return [
      {
        module,
        status: draft.status,
        trialEndsAt: draft.status === 'trial' ? instantFor(draft.trialEnds, draft.original.trialEndsAt) : null,
        expiresAt: draft.status === 'trial' ? null : instantFor(draft.paidUntil, draft.original.expiresAt),
      },
    ];
  });
}

export type DateProblem = 'trialMissing' | 'trialOver' | 'notADay';

/** What is wrong with each module's dates, by module. */
export function dateProblems(drafts: LicenceDrafts, now: number): Record<string, DateProblem> {
  const problems: Record<string, DateProblem> = {};
  for (const [module, draft] of Object.entries(drafts)) {
    if (!draft.on) continue;
    if (draft.status === 'trial') {
      if (!draft.trialEnds) problems[module] = 'trialMissing';
      else if (endOfDay(draft.trialEnds) === null) problems[module] = 'notADay';
      // The server refuses any trial that does not end in the future, even one left
      // untouched, so a trial that has run out is extended, switched or removed first.
      else if (!dayNotOver(draft.trialEnds, now)) problems[module] = 'trialOver';
    } else if (draft.paidUntil && endOfDay(draft.paidUntil) === null) {
      problems[module] = 'notADay';
    }
  }
  return problems;
}

/** Modules switched on whose dependencies are not, each with what it still needs. */
export function unmetDependencies(drafts: LicenceDrafts): Array<{ module: ModuleKey; needs: ModuleKey[] }> {
  const on = Object.entries(drafts)
    .filter(([module, draft]) => draft.on && isModuleKey(module))
    .map(([module]) => module as ModuleKey);
  const have = new Set<ModuleKey>(['core', ...on]);
  return on
    .map((module) => ({ module, needs: missingDependencies([module]).filter((dep) => !have.has(dep)) }))
    .filter((entry) => entry.needs.length > 0);
}

/** A module's name for the console: the product's own label. */
export function moduleLabel(module: string): string {
  return isModuleKey(module) ? MODULES[module].label : module;
}

/**
 * Switches on everything the chosen modules still need, on the same terms as
 * the module that needs it: adding Classes for a Personal training trial adds
 * Classes on the same trial, never a paid licence nobody asked for.
 */
export function withDependencies(drafts: LicenceDrafts): LicenceDrafts {
  const next: LicenceDrafts = { ...drafts };
  let unmet = unmetDependencies(next);
  while (unmet.length > 0) {
    for (const { module, needs } of unmet) {
      const source = next[module]!;
      for (const dep of needs) {
        const current = next[dep];
        if (current?.on) continue;
        next[dep] = {
          on: true,
          status: source.status,
          trialEnds: source.trialEnds,
          paidUntil: source.paidUntil,
          original: current?.original ?? { trialEndsAt: null, expiresAt: null },
        };
      }
    }
    unmet = unmetDependencies(next);
  }
  return next;
}
