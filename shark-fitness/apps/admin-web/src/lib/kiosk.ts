import type { ErrorEnvelope, KioskResult, KioskUnlockResult } from '@shark/contracts';
import { API_ORIGIN, ApiError, OfflineError } from './api';
import type { DeskSendResult } from './desk-outbox';

/* ============================================================================
   The self-scan kiosk's side of the API (S05). A kiosk has no session cookie:
   it holds the credential its unlock returned and sends it in
   `x-kiosk-token`, to `/v1/kiosk` only (apps/api/src/routes/kiosk.ts). The
   credential is kept in this browser's localStorage until the kiosk is left
   or the server says it is locked.
   ========================================================================= */

const KEY = 'shark.kiosk';

export interface StoredKiosk {
  token: string;
  branchId: string;
  branchName: string;
}

export function readKiosk(): StoredKiosk | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredKiosk;
    return typeof parsed.token === 'string' && typeof parsed.branchId === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function storeKiosk(result: KioskUnlockResult): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ token: result.kioskToken, branchId: result.branch.id, branchName: result.branch.name } satisfies StoredKiosk));
  } catch {
    /* without storage the kiosk cannot survive a reload; it still runs */
  }
}

export function forgetKiosk(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing stored */
  }
}

export async function kioskApi<T>(
  token: string,
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', 'x-kiosk-token': token };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/v1/kiosk${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers,
      // Never the console's cookies: the kiosk is not a staff session.
      credentials: 'omit',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new OfflineError();
  }
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;
  if (!response.ok) throw new ApiError(response.status, payload as ErrorEnvelope);
  return payload as T;
}

/** What the kiosk's offline queue makes of a sync answer. */
export function kioskSendResult(result: KioskResult): DeskSendResult {
  return result.outcome === 'refused'
    ? { outcome: 'refused', reason: result.reason, memberName: result.firstName }
    : { outcome: 'synced', reason: result.outcome === 'already_checked_in' ? 'already_checked_in' : null, memberName: result.firstName };
}
