/** The public API, same origin. The tenant slug is printed on <body data-tenant> at build. */
export function tenant(): string {
  return document.body.dataset.tenant ?? 'shark';
}

export function publicUrl(path: string): string {
  return `/v1/public/${encodeURIComponent(tenant())}${path}`;
}

export async function getJson<T>(path: string, timeoutMs = 6_000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(publicUrl(path), { headers: { accept: 'application/json' }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export const SPOTS_LABEL: Record<string, string> = { available: 'Spaces', few_left: 'Few left', full: 'Full' };
