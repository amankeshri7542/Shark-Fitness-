import type { DeviceVendor } from '@shark/contracts';
import type { DeviceAdapter } from './adapter.js';
import { mockEsslAdapter, mockZktecoAdapter } from './mock.js';

/**
 * Vendor → adapter (ADR 0008). Adding a real vendor is one entry here, one
 * value in `DeviceVendor`, and the contract suite passing against it. Until
 * the owner chooses one (PRD-v3 §13.6) only the mocks are registered.
 */
const ADAPTERS: Record<DeviceVendor, DeviceAdapter> = {
  mock_essl: mockEsslAdapter,
  mock_zkteco: mockZktecoAdapter,
};

export function adapterFor(vendor: string): DeviceAdapter {
  const adapter = (ADAPTERS as Record<string, DeviceAdapter | undefined>)[vendor];
  if (!adapter) throw new Error(`No device adapter is registered for "${vendor}".`);
  return adapter;
}

export function registeredAdapters(): DeviceAdapter[] {
  return Object.values(ADAPTERS);
}
