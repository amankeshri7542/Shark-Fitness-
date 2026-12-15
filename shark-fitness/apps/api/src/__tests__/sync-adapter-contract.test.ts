import { describe, expect, it } from 'vitest';
import { SYNC_ADAPTERS } from '@shark/contracts/data-exchange';
import { SyncPullSchema, SyncUnreachableError, type SyncAdapter, type SyncConnectionRef } from '../services/sync/adapter.js';
import { mockGymSoftware } from '../services/sync/mock.js';
import { registeredSyncAdapters, syncAdapterFor } from '../services/sync/registry.js';

/* ============================================================================
   The sync adapter contract (S09). Every registered adapter for other gym
   software must pass this suite unchanged; real software joins the registry
   only when it does. The suite fills the other side through the mock's test
   controls, where a real adapter's suite would drive the vendor's sandbox.
   ========================================================================= */

let counter = 0;
function freshConnection(adapter: SyncAdapter): SyncConnectionRef {
  counter += 1;
  return { id: `syc_contract_${adapter.kind}_${counter}`, tenantId: 'ten_contract', adapter: adapter.kind };
}

const member = (externalId: string) => ({
  externalId,
  firstName: 'Contract',
  lastName: externalId,
  email: null,
  phone: '+91 98765 43210',
  dob: '1990-01-01',
  addressLine: null,
  joinedOn: '2025-01-01',
});

describe('sync adapter registry', () => {
  it('has an adapter for every kind the API accepts, and only mocks', () => {
    for (const kind of SYNC_ADAPTERS) {
      expect(syncAdapterFor(kind).kind).toBe(kind);
      expect(kind.startsWith('mock_')).toBe(true);
    }
    expect(registeredSyncAdapters().map((adapter) => adapter.kind).sort()).toEqual([...SYNC_ADAPTERS].sort());
  });

  it('refuses software nobody registered', () => {
    expect(() => syncAdapterFor('real_vendor')).toThrow(/No sync adapter/);
  });
});

for (const adapter of registeredSyncAdapters()) {
  describe(`sync adapter contract: ${adapter.kind}`, () => {
    it('names itself, and says members go both ways while memberships and visits only come in', () => {
      expect(adapter.label.length).toBeGreaterThan(0);
      expect(adapter.directions).toEqual({ members: 'two_way', memberships: 'pull', attendance: 'pull' });
    });

    it('starts empty, answers its health check, and hands over what the service can validate', async () => {
      const connection = freshConnection(adapter);
      expect(SyncPullSchema.parse(await adapter.pull(connection))).toEqual({ members: [], memberships: [], attendance: [] });
      expect(await adapter.health(connection)).toEqual({ reachable: true, detail: null });

      mockGymSoftware.putMember(connection, member('C-1'));
      mockGymSoftware.putMembership(connection, { externalId: 'CM-1', memberExternalId: 'C-1', plan: 'Monthly', state: 'active', startedOn: '2026-01-01', endsOn: '2026-01-31' });
      mockGymSoftware.putVisit(connection, { externalId: 'CV-1', memberExternalId: 'C-1', enteredAt: '2026-01-02T06:00:00+05:30', exitedAt: null });
      const pulled = SyncPullSchema.parse(await adapter.pull(connection));
      expect(pulled.members.map((row) => row.externalId)).toEqual(['C-1']);
      expect(pulled.memberships.map((row) => row.externalId)).toEqual(['CM-1']);
      expect(pulled.attendance.map((row) => row.externalId)).toEqual(['CV-1']);
    });

    it('keeps connections apart', async () => {
      const one = freshConnection(adapter);
      const two = freshConnection(adapter);
      mockGymSoftware.putMember(one, member('C-2'));
      expect(SyncPullSchema.parse(await adapter.pull(two)).members).toEqual([]);
      expect(SyncPullSchema.parse(await adapter.pull({ ...one, tenantId: 'ten_other' })).members).toEqual([]);
    });

    it('applies a member change once however often it is sent, and never creates a member there', async () => {
      const connection = freshConnection(adapter);
      mockGymSoftware.putMember(connection, member('C-3'));
      const change = { externalId: 'C-3', values: { lastName: 'Changed', dob: null } };
      expect(await adapter.pushMembers(connection, [change])).toEqual({ done: ['C-3'], failed: [] });
      expect(await adapter.pushMembers(connection, [change])).toEqual({ done: ['C-3'], failed: [] });
      const pulled = SyncPullSchema.parse(await adapter.pull(connection)).members;
      expect(pulled).toHaveLength(1);
      expect(pulled[0]).toMatchObject({ externalId: 'C-3', lastName: 'Changed', dob: null, firstName: 'Contract' });

      const unknown = await adapter.pushMembers(connection, [{ externalId: 'C-404', values: { lastName: 'Ghost' } }]);
      expect(unknown.done).toEqual([]);
      expect(unknown.failed).toEqual([{ externalId: 'C-404', reason: expect.any(String) }]);
      expect(SyncPullSchema.parse(await adapter.pull(connection)).members.map((row) => row.externalId)).toEqual(['C-3']);
    });

    it('throws SyncUnreachableError when the other side does not answer, and says so in health', async () => {
      const connection = freshConnection(adapter);
      mockGymSoftware.setOffline(connection, true);
      await expect(adapter.pull(connection)).rejects.toBeInstanceOf(SyncUnreachableError);
      await expect(adapter.pushMembers(connection, [])).rejects.toBeInstanceOf(SyncUnreachableError);
      expect((await adapter.health(connection)).reachable).toBe(false);
      mockGymSoftware.setOffline(connection, false);
      expect((await adapter.health(connection)).reachable).toBe(true);
    });

    it('hands over untrusted data, which the pull schema refuses', async () => {
      const connection = freshConnection(adapter);
      for (const raw of [
        null,
        { members: [{ ...member('C-5'), role: 'owner' }], memberships: [], attendance: [] },
        { members: [{ ...member('C-6'), firstName: '' }], memberships: [], attendance: [] },
        { members: Array.from({ length: 5_001 }, (_, i) => member(`C-${i}`)), memberships: [], attendance: [] },
        { members: [], memberships: [], attendance: [], extra: true },
      ]) {
        mockGymSoftware.setRaw(connection, raw);
        expect(SyncPullSchema.safeParse(await adapter.pull(connection)).success).toBe(false);
      }
      mockGymSoftware.setRaw(connection, undefined);
      expect(SyncPullSchema.safeParse(await adapter.pull(connection)).success).toBe(true);
    });
  });
}
