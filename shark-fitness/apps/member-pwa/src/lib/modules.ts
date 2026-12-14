import { useCallback } from 'react';
import { create } from 'zustand';
import { moduleForMemberRoute } from '@shark/domain';
import { appPath } from './paths';
import { useSession } from './store';

/**
 * Per-gym module licences in the member app (S03).
 *
 * The server decides: it refuses every member route of a module the gym does
 * not hold. The app only mirrors that, so a member is not shown a tab or a
 * tile that would lead to a refusal. `viewer.modules` absent means the server
 * did not say (a server older than S03): then everything shows and the server
 * still answers for itself.
 */

/** Whether a PWA route (`/train`, `/messages/…`) is part of what the gym has. */
export function routeLicensed(modules: readonly string[] | undefined, path: string): boolean {
  if (!modules) return true;
  const module = moduleForMemberRoute(path);
  // Home, Profile, Help, Notifications need only the member app. They stay,
  // so "Back to Home" always has somewhere to go; the server answers for them.
  if (module === 'member_app') return true;
  return modules.includes('member_app') && modules.includes(module);
}

/** `licensed('/pack')` for the signed-in member's gym. */
export function useRouteLicensed(): (path: string) => boolean {
  const modules = useSession((s) => s.viewer?.modules);
  return useCallback((path: string) => routeLicensed(modules, path), [modules]);
}

/* — A refusal from the server ———————————————————————————————————— */

export interface LicenceRefusal {
  /** The PWA route on screen when the server refused. */
  path: string;
  module: string;
}

export const useLicenceRefusal = create<{ refusal: LicenceRefusal | null }>(() => ({ refusal: null }));

export function clearLicenceRefusal(): void {
  useLicenceRefusal.setState({ refusal: null });
}

/**
 * Whether a refusal is about the screen at `path`. Only a refusal of that
 * screen's own module (or of the member app itself) replaces the screen: a
 * tile on Home that asks another area and is refused just stays empty.
 */
export function refusalApplies(refusal: LicenceRefusal | null, path: string): boolean {
  if (!refusal || refusal.path !== path) return false;
  return refusal.module === 'member_app' || refusal.module === moduleForMemberRoute(path);
}

/**
 * Remembers that the server refused `module` for the screen on display.
 * ui/NotLicensed registers this with lib/api's `onModuleNotLicensed`.
 */
export function recordLicenceRefusal(module: string): void {
  const path = typeof window === 'undefined' ? '/' : appPath(window.location.pathname);
  useLicenceRefusal.setState({ refusal: { path, module } });
}
