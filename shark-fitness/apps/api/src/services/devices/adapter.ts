import type { DeviceVendor } from '@shark/contracts';

/* ============================================================================
   Door and biometric device adapters (S05, ADR 0008).

   The product never talks to a device's own protocol outside an adapter. An
   adapter does four things: put members on the device, take them off, hand
   over punches the device logged, and say whether the device answers.
   Everything else (who is allowed, what a punch means, what is recorded) is
   decided by the API, through the same access rule the door scan uses.

   Only mock adapters exist. They keep their state in this process and never
   open a socket. Which real vendor to build first is the gym owner's decision
   (PRD-v3 §13, open decision 6); a real adapter implements this interface and
   must pass the shared contract suite (`__tests__/device-adapter-contract`).

   Every method is asynchronous because a real device is reached over a
   network, even though the mocks answer at once.
   ========================================================================= */

/** What an adapter needs to find its device. Never the intake key. */
export interface DeviceRef {
  id: string;
  tenantId: string;
  vendor: DeviceVendor;
}

/** A member as the device knows them: a user number and a display label. */
export interface DeviceUser {
  deviceUserId: string;
  /** Shown on the device's own screen. Initials only: the device is not ours to secure. */
  label: string;
}

/** A punch as the device logged it, in the device's own clock. */
export interface RawPunch {
  deviceUserId: string;
  punchedAt: number;
}

export interface DeviceHealth {
  reachable: boolean;
  /** How many users the device holds, when it answers. */
  users: number | null;
  detail: string | null;
}

export interface AdapterChange {
  /** User numbers the device accepted. */
  done: string[];
  /** User numbers the device refused, with its reason. */
  failed: Array<{ deviceUserId: string; reason: string }>;
}

export class DeviceUnreachableError extends Error {
  constructor(message = 'The device did not answer.') {
    super(message);
    this.name = 'DeviceUnreachableError';
  }
}

export interface DeviceAdapter {
  readonly vendor: DeviceVendor;
  /** The largest number of users the device can hold. */
  readonly capacity: number;
  /** Whether a user number is one this vendor's devices accept. Null when it is; otherwise why not. */
  checkUserId(deviceUserId: string): string | null;
  /** Users the device holds now. Sync compares this with who should be there. */
  listUsers(device: DeviceRef): Promise<DeviceUser[]>;
  /** Adds or updates users. Idempotent: pushing a user twice holds them once. */
  pushUsers(device: DeviceRef, users: DeviceUser[]): Promise<AdapterChange>;
  /** Removes users. Idempotent: removing an absent user is done, not failed. */
  removeUsers(device: DeviceRef, deviceUserIds: string[]): Promise<AdapterChange>;
  /**
   * Punches logged since the last call, oldest first, each handed over once.
   * Devices that push punches to the intake route themselves return none.
   */
  takePunches(device: DeviceRef): Promise<RawPunch[]>;
  health(device: DeviceRef): Promise<DeviceHealth>;
}
