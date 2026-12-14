import { useCallback } from 'react';
import { ApiError } from './api';
import { useT, type T } from './i18n';
import { limitReachedOf } from './modules';
import { usePermission } from './store';

/**
 * The words a create screen shows for a refusal.
 *
 * A plan limit (409 LIMIT_REACHED, S03) is said from its facts, in the
 * console's language and to the person reading it: the owner can ask Shark
 * support, anyone else has to ask the owner. Every other API answer keeps the
 * server's own message, and anything that is not an API answer (offline, a
 * crash) gets the screen's `fallback`.
 */
export function apiErrorText(t: T, error: unknown, fallback: string, owner: boolean): string {
  const limit = limitReachedOf(error);
  if (limit) {
    const values = { max: limit.max, used: limit.used, owner: owner ? 'yes' : 'no' };
    if (limit.limit === 'branches') return t('licence.limit.branches', values);
    if (limit.limit === 'staffSeats') return t('licence.limit.staffSeats', values);
    return t('licence.limit.activeMembers', values);
  }
  return error instanceof ApiError ? error.message : fallback;
}

/** `const errorText = useApiErrorText(); errorText(create.error, 'Not added.')`. */
export function useApiErrorText(): (error: unknown, fallback: string) => string {
  const t = useT();
  // Raising a limit is the owner's conversation with Shark: `settings.manage`
  // is the owner's permission (platform staff hold it too, and may ask).
  const owner = usePermission('settings.manage');
  return useCallback((error: unknown, fallback: string) => apiErrorText(t, error, fallback, owner), [t, owner]);
}
