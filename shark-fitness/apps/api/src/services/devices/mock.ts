import type { DeviceVendor } from '@shark/contracts';
import {
  DeviceUnreachableError,
  type AdapterChange,
  type DeviceAdapter,
  type DeviceHealth,
  type DeviceRef,
  type DeviceUser,
  type RawPunch,
} from './adapter.js';

/* ============================================================================
   Mock device adapters (S05, ADR 0008). In memory, per process; nothing here
   opens a socket or reads a vendor SDK. The two mocks differ only where real
   devices of these kinds are known to differ in shape, so the registry and
   the contract suite have something real to hold apart:

   - `mock_essl`: user numbers of letters, digits, `-` and `_`, up to 24.
   - `mock_zkteco`: numeric user numbers only, up to 9 digits, and a smaller
     user store.

   The capacities and formats are illustrations for the mocks, not a claim
   about any vendor's hardware.
   ========================================================================= */

interface MockDeviceState {
  users: Map<string, DeviceUser>;
  log: RawPunch[];
  offline: boolean;
}

const states = new Map<string, MockDeviceState>();

function stateOf(device: DeviceRef): MockDeviceState {
  const key = `${device.tenantId}:${device.id}`;
  let state = states.get(key);
  if (!state) {
    state = { users: new Map(), log: [], offline: false };
    states.set(key, state);
  }
  return state;
}

class MockAdapter implements DeviceAdapter {
  constructor(
    readonly vendor: DeviceVendor,
    readonly capacity: number,
    private readonly userIdPattern: RegExp,
    private readonly userIdRule: string,
  ) {}

  checkUserId(deviceUserId: string): string | null {
    return this.userIdPattern.test(deviceUserId) ? null : this.userIdRule;
  }

  private reach(device: DeviceRef): MockDeviceState {
    const state = stateOf(device);
    if (state.offline) throw new DeviceUnreachableError();
    return state;
  }

  async listUsers(device: DeviceRef): Promise<DeviceUser[]> {
    return [...this.reach(device).users.values()].map((user) => ({ ...user }));
  }

  async pushUsers(device: DeviceRef, users: DeviceUser[]): Promise<AdapterChange> {
    const state = this.reach(device);
    const change: AdapterChange = { done: [], failed: [] };
    for (const user of users) {
      const rule = this.checkUserId(user.deviceUserId);
      if (rule) {
        change.failed.push({ deviceUserId: user.deviceUserId, reason: rule });
        continue;
      }
      if (!state.users.has(user.deviceUserId) && state.users.size >= this.capacity) {
        change.failed.push({ deviceUserId: user.deviceUserId, reason: 'The device is full.' });
        continue;
      }
      state.users.set(user.deviceUserId, { deviceUserId: user.deviceUserId, label: user.label });
      change.done.push(user.deviceUserId);
    }
    return change;
  }

  async removeUsers(device: DeviceRef, deviceUserIds: string[]): Promise<AdapterChange> {
    const state = this.reach(device);
    for (const deviceUserId of deviceUserIds) state.users.delete(deviceUserId);
    return { done: [...deviceUserIds], failed: [] };
  }

  async takePunches(device: DeviceRef): Promise<RawPunch[]> {
    const state = this.reach(device);
    const punches = [...state.log].sort((a, b) => a.punchedAt - b.punchedAt);
    state.log = [];
    return punches;
  }

  async health(device: DeviceRef): Promise<DeviceHealth> {
    const state = stateOf(device);
    if (state.offline) return { reachable: false, users: null, detail: 'The device did not answer.' };
    return { reachable: true, users: state.users.size, detail: null };
  }
}

export const mockEsslAdapter: DeviceAdapter = new MockAdapter(
  'mock_essl',
  5000,
  /^[A-Za-z0-9_-]{1,24}$/,
  'Use letters, digits, - or _, up to 24 characters.',
);

export const mockZktecoAdapter: DeviceAdapter = new MockAdapter('mock_zkteco', 3000, /^[0-9]{1,9}$/, 'Use digits only, up to 9.');

/**
 * Test and demo controls for a mock device: a person at the turnstile (a
 * punch in its log), the device dropping off the network, and a reset.
 * Mock-only; a real adapter has no such thing.
 */
export const mockDeviceControl = {
  punch(device: DeviceRef, deviceUserId: string, punchedAt: number): void {
    stateOf(device).log.push({ deviceUserId, punchedAt });
  },
  setOffline(device: DeviceRef, offline: boolean): void {
    stateOf(device).offline = offline;
  },
  users(device: DeviceRef): string[] {
    return [...stateOf(device).users.keys()].sort();
  },
  reset(): void {
    states.clear();
  },
};
