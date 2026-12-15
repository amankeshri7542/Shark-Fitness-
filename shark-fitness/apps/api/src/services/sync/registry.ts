import type { SyncAdapterKind } from '@shark/contracts/data-exchange';
import type { SyncAdapter } from './adapter.js';
import { mockGymSoftwareAdapter } from './mock.js';

/**
 * Adapter kind → adapter (S09). Adding real software is one entry here, one
 * value in `SYNC_ADAPTERS`, and the contract suite passing against it. Which
 * software to support first is the owner's decision; only the mock is registered.
 */
const ADAPTERS: Record<SyncAdapterKind, SyncAdapter> = {
  mock_gym_software: mockGymSoftwareAdapter,
};

export function syncAdapterFor(kind: string): SyncAdapter {
  const adapter = (ADAPTERS as Record<string, SyncAdapter | undefined>)[kind];
  if (!adapter) throw new Error(`No sync adapter is registered for "${kind}".`);
  return adapter;
}

export function registeredSyncAdapters(): SyncAdapter[] {
  return Object.values(ADAPTERS);
}
