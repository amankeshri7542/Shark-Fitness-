import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * K-55: the member app's query cache starts from the browser's own idea of
 * the network, so an app opened offline pauses its queries (and resumes them
 * on reconnect) rather than assuming it is online until an 'offline' event.
 */
async function freshClient(onLine: boolean) {
  Object.defineProperty(navigator, 'onLine', { value: onLine, configurable: true });
  vi.resetModules();
  const { onlineManager } = await import('@tanstack/react-query');
  const { queryClient } = await import('../query-client');
  return { onlineManager, queryClient };
}

afterEach(async () => {
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(true);
});

describe('query client online state', () => {
  it('starts offline when the browser is offline, and pauses a query instead of failing it', async () => {
    const { onlineManager, queryClient } = await freshClient(false);
    expect(onlineManager.isOnline()).toBe(false);
    queryClient.mount(); // as QueryClientProvider does: subscribes to online changes

    const queryFn = vi.fn(() => Promise.resolve('fresh'));
    const query = queryClient.fetchQuery({ queryKey: ['k55'], queryFn });
    await Promise.resolve();
    expect(queryFn).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(['k55'])?.fetchStatus).toBe('paused');

    // The line comes back: the paused query runs by itself.
    onlineManager.setOnline(true);
    await expect(query).resolves.toBe('fresh');
    expect(queryFn).toHaveBeenCalledTimes(1);
    queryClient.unmount();
  });

  it('starts online when the browser is online', async () => {
    const { onlineManager } = await freshClient(true);
    expect(onlineManager.isOnline()).toBe(true);
  });
});
