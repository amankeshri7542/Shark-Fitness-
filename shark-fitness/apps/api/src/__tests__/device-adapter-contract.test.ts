import { describe, expect, it } from 'vitest';
import { DeviceVendor } from '@shark/contracts';
import { DeviceUnreachableError, type DeviceAdapter, type DeviceRef } from '../services/devices/adapter.js';
import { mockDeviceControl } from '../services/devices/mock.js';
import { adapterFor, registeredAdapters } from '../services/devices/registry.js';

/* ============================================================================
   The device adapter contract (S05, ADR 0008). Every registered adapter must
   pass this suite unchanged; a real vendor's adapter joins the registry only
   when it does. The suite drives the mock's test controls (a punch at the
   turnstile, the device dropping off the network) where a real adapter's
   suite would drive a bench device or the vendor's simulator.
   ========================================================================= */

let counter = 0;
function freshDevice(adapter: DeviceAdapter): DeviceRef {
  counter += 1;
  return { id: `dev_contract_${adapter.vendor}_${counter}`, tenantId: 'ten_contract', vendor: adapter.vendor };
}

/** A user number every vendor accepts: digits only, short. */
const userId = (n: number) => String(1000 + n);

describe('device adapter registry', () => {
  it('has an adapter for every vendor the API accepts, and only mocks', () => {
    for (const vendor of DeviceVendor.options) {
      expect(adapterFor(vendor).vendor).toBe(vendor);
      expect(vendor.startsWith('mock_')).toBe(true);
    }
    expect(registeredAdapters().map((a) => a.vendor).sort()).toEqual([...DeviceVendor.options].sort());
  });

  it('refuses a vendor nobody registered', () => {
    expect(() => adapterFor('real_vendor')).toThrow(/No device adapter/);
  });
});

for (const adapter of registeredAdapters()) {
  describe(`device adapter contract: ${adapter.vendor}`, () => {
    it('starts empty and answers its health check', async () => {
      const device = freshDevice(adapter);
      expect(await adapter.listUsers(device)).toEqual([]);
      expect(await adapter.health(device)).toEqual({ reachable: true, users: 0, detail: null });
    });

    it('holds pushed users once, however often they are pushed', async () => {
      const device = freshDevice(adapter);
      const users = [
        { deviceUserId: userId(1), label: 'AB' },
        { deviceUserId: userId(2), label: 'CD' },
      ];
      expect((await adapter.pushUsers(device, users)).done).toEqual([userId(1), userId(2)]);
      expect((await adapter.pushUsers(device, users)).failed).toEqual([]);
      const listed = (await adapter.listUsers(device)).map((u) => u.deviceUserId).sort();
      expect(listed).toEqual([userId(1), userId(2)]);
      expect((await adapter.health(device)).users).toBe(2);
    });

    it('removes users, and treats removing an absent user as done', async () => {
      const device = freshDevice(adapter);
      await adapter.pushUsers(device, [{ deviceUserId: userId(3), label: 'EF' }]);
      const change = await adapter.removeUsers(device, [userId(3), userId(4)]);
      expect(change).toEqual({ done: [userId(3), userId(4)], failed: [] });
      expect(await adapter.listUsers(device)).toEqual([]);
    });

    it('reports a user number it cannot hold as failed, and keeps the rest', async () => {
      const device = freshDevice(adapter);
      const bad = 'not a number!';
      expect(adapter.checkUserId(bad)).toEqual(expect.any(String));
      expect(adapter.checkUserId(userId(5))).toBeNull();
      const change = await adapter.pushUsers(device, [
        { deviceUserId: bad, label: 'XX' },
        { deviceUserId: userId(5), label: 'GH' },
      ]);
      expect(change.done).toEqual([userId(5)]);
      expect(change.failed).toEqual([{ deviceUserId: bad, reason: expect.any(String) }]);
    });

    it('hands over each logged punch once, oldest first', async () => {
      const device = freshDevice(adapter);
      mockDeviceControl.punch(device, userId(6), 2_000);
      mockDeviceControl.punch(device, userId(7), 1_000);
      expect(await adapter.takePunches(device)).toEqual([
        { deviceUserId: userId(7), punchedAt: 1_000 },
        { deviceUserId: userId(6), punchedAt: 2_000 },
      ]);
      expect(await adapter.takePunches(device)).toEqual([]);
    });

    it('keeps one device apart from another, and one gym from another', async () => {
      const a = freshDevice(adapter);
      const b = { ...a, tenantId: 'ten_other' };
      await adapter.pushUsers(a, [{ deviceUserId: userId(8), label: 'IJ' }]);
      expect(await adapter.listUsers(b)).toEqual([]);
      expect(await adapter.listUsers(freshDevice(adapter))).toEqual([]);
    });

    it('throws DeviceUnreachableError on every change when the device does not answer, and says so in health', async () => {
      const device = freshDevice(adapter);
      mockDeviceControl.setOffline(device, true);
      await expect(adapter.listUsers(device)).rejects.toBeInstanceOf(DeviceUnreachableError);
      await expect(adapter.pushUsers(device, [{ deviceUserId: userId(9), label: 'KL' }])).rejects.toBeInstanceOf(DeviceUnreachableError);
      await expect(adapter.removeUsers(device, [userId(9)])).rejects.toBeInstanceOf(DeviceUnreachableError);
      await expect(adapter.takePunches(device)).rejects.toBeInstanceOf(DeviceUnreachableError);
      expect(await adapter.health(device)).toEqual({ reachable: false, users: null, detail: expect.any(String) });
      mockDeviceControl.setOffline(device, false);
      expect(await adapter.listUsers(device)).toEqual([]);
    });

    it('stops at its capacity and says the device is full', async () => {
      const device = freshDevice(adapter);
      const users = Array.from({ length: adapter.capacity + 1 }, (_, i) => ({ deviceUserId: String(i + 1), label: 'ZZ' }));
      const change = await adapter.pushUsers(device, users);
      expect(change.done).toHaveLength(adapter.capacity);
      expect(change.failed).toEqual([{ deviceUserId: String(adapter.capacity + 1), reason: expect.any(String) }]);
    });
  });
}
