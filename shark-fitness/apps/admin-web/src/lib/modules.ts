import { create } from 'zustand';
import { ADMIN_NAV, NAV_MODULES, type ModuleKey } from '@shark/domain';

/**
 * Per-gym module licences in the staff console (S03).
 *
 * The server decides: every `/v1/admin` route of a module the gym does not
 * hold answers 403 MODULE_NOT_LICENSED. The console only mirrors that, so
 * staff are not shown a rail item or a command that would lead to a refusal.
 * `viewer.modules` absent means the server did not say (a platform operator,
 * a session older than S03): then everything shows and the server still
 * answers for itself.
 */

/** Whether the rail item `navKey` (an `ADMIN_NAV` key) is part of what the gym has. */
export function navLicensed(modules: readonly string[] | undefined, navKey: string): boolean {
  if (!modules) return true;
  const module = NAV_MODULES[navKey];
  return !module || modules.includes(module);
}

/** The rail or palette list, without the areas the gym has not bought. */
export function licensedNav<T extends { key: string }>(items: readonly T[], modules: readonly string[] | undefined): T[] {
  return items.filter((item) => navLicensed(modules, item.key));
}

/**
 * The module a console route belongs to, by the longest rail path it sits
 * under (`/leads/ld_1` is Leads, `/plans` is Billing). A route under no rail
 * item, or under a core one (Members, Staff, Settings), is core.
 */
export function moduleForConsoleRoute(path: string): ModuleKey | 'core' {
  let best: { to: string; key: string } | undefined;
  for (const item of ADMIN_NAV) {
    if (item.to === '/') continue;
    if ((path === item.to || path.startsWith(`${item.to}/`)) && (!best || item.to.length > best.to.length)) best = item;
  }
  return (best && NAV_MODULES[best.key]) ?? 'core';
}

/** Whether a console route (a deep link, a bookmark) is part of what the gym has. */
export function routeLicensed(modules: readonly string[] | undefined, path: string): boolean {
  if (!modules) return true;
  const module = moduleForConsoleRoute(path);
  return module === 'core' || modules.includes(module);
}

/* — A refusal from the server ———————————————————————————————————— */

export interface LicenceRefusal {
  /** The console route on screen when the server refused. */
  path: string;
  module: string;
}

interface RefusalState {
  /** The route the console is showing now; ui/NotLicensed keeps it current. */
  path: string;
  refusal: LicenceRefusal | null;
}

export const useLicenceRefusal = create<RefusalState>(() => ({ path: '/', refusal: null }));

export function clearLicenceRefusal(): void {
  useLicenceRefusal.setState({ refusal: null });
}

/**
 * Whether a refusal is about the screen at `path`. Only a refusal of that
 * screen's own module replaces the screen: a panel on Members that asks
 * Billing and is refused shows its own error, and Members stays.
 */
export function refusalApplies(refusal: LicenceRefusal | null, path: string): boolean {
  if (!refusal || refusal.path !== path) return false;
  const module = moduleForConsoleRoute(path);
  return module !== 'core' && refusal.module === module;
}

/**
 * Remembers that the server refused `module` for the screen on display.
 * ui/NotLicensed registers this with lib/api's `onModuleNotLicensed`.
 */
export function recordLicenceRefusal(module: string): void {
  useLicenceRefusal.setState((state) => ({ refusal: { path: state.path, module } }));
}

/* — Plan limits ——————————————————————————————————————————————————— */

export const LIMIT_KINDS = ['branches', 'staffSeats', 'activeMembers'] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

export interface LimitReached {
  limit: LimitKind;
  used: number;
  max: number;
}

/** The facts of a 409 LIMIT_REACHED (`details: { limit, used, max }`), or null for any other answer. */
export function limitReachedOf(error: unknown): LimitReached | null {
  if (!error || typeof error !== 'object') return null;
  const { code, details } = error as { code?: unknown; details?: Record<string, unknown> };
  if (code !== 'LIMIT_REACHED' || !details) return null;
  const { limit, used, max } = details;
  if (!LIMIT_KINDS.includes(limit as LimitKind) || typeof used !== 'number' || typeof max !== 'number') return null;
  return { limit: limit as LimitKind, used, max };
}
