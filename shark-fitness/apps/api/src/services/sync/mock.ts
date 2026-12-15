import type { SyncAdapterKind } from '@shark/contracts/data-exchange';
import {
  SyncUnreachableError,
  type ExternalMember,
  type ExternalMembership,
  type ExternalVisit,
  type MemberPush,
  type PushResult,
  type SyncAdapter,
  type SyncConnectionRef,
  type SyncHealth,
} from './adapter.js';

/* ============================================================================
   The mock "other gym software" (S09). In memory, per process and per
   connection; it never opens a socket. It starts empty: tests and local
   trials fill it through `mockGymSoftware`, the way the device mocks take a
   punch at the turnstile.
   ========================================================================= */

interface Store {
  members: Map<string, ExternalMember>;
  memberships: Map<string, ExternalMembership>;
  attendance: Map<string, ExternalVisit>;
  offline: boolean;
  /** When set, pull returns this as is: lets the contract suite hand the service bad data. */
  raw: unknown;
}

const stores = new Map<string, Store>();

function storeOf(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>): Store {
  const key = `${connection.tenantId}:${connection.id}`;
  let store = stores.get(key);
  if (!store) {
    store = { members: new Map(), memberships: new Map(), attendance: new Map(), offline: false, raw: undefined };
    stores.set(key, store);
  }
  return store;
}

class MockGymSoftware implements SyncAdapter {
  readonly kind: SyncAdapterKind = 'mock_gym_software';
  readonly label = 'Mock gym software';
  readonly directions = { members: 'two_way', memberships: 'pull', attendance: 'pull' } as const;

  private reach(connection: SyncConnectionRef): Store {
    const store = storeOf(connection);
    if (store.offline) throw new SyncUnreachableError();
    return store;
  }

  async pull(connection: SyncConnectionRef): Promise<unknown> {
    const store = this.reach(connection);
    if (store.raw !== undefined) return store.raw;
    return {
      members: [...store.members.values()].map((m) => ({ ...m })),
      memberships: [...store.memberships.values()].map((m) => ({ ...m })),
      attendance: [...store.attendance.values()].map((v) => ({ ...v })),
    };
  }

  async pushMembers(connection: SyncConnectionRef, changes: MemberPush[]): Promise<PushResult> {
    const store = this.reach(connection);
    const result: PushResult = { done: [], failed: [] };
    for (const change of changes) {
      const member = store.members.get(change.externalId);
      if (!member) {
        result.failed.push({ externalId: change.externalId, reason: 'No such member there.' });
        continue;
      }
      store.members.set(change.externalId, { ...member, ...change.values, firstName: change.values.firstName ?? member.firstName });
      result.done.push(change.externalId);
    }
    return result;
  }

  async health(connection: SyncConnectionRef): Promise<SyncHealth> {
    const store = storeOf(connection);
    return store.offline ? { reachable: false, detail: 'Offline (mock).' } : { reachable: true, detail: null };
  }
}

export const mockGymSoftwareAdapter = new MockGymSoftware();

/** Test controls: what the other system holds, and whether it answers. */
export const mockGymSoftware = {
  putMember(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, member: ExternalMember): void {
    storeOf(connection).members.set(member.externalId, { ...member });
  },
  putMembership(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, membership: ExternalMembership): void {
    storeOf(connection).memberships.set(membership.externalId, { ...membership });
  },
  putVisit(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, visit: ExternalVisit): void {
    storeOf(connection).attendance.set(visit.externalId, { ...visit });
  },
  member(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, externalId: string): ExternalMember | undefined {
    const member = storeOf(connection).members.get(externalId);
    return member ? { ...member } : undefined;
  },
  setOffline(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, offline: boolean): void {
    storeOf(connection).offline = offline;
  },
  /** Makes the next pulls return exactly this (untrusted data for tests). Undefined restores normal answers. */
  setRaw(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>, raw: unknown): void {
    storeOf(connection).raw = raw;
  },
  reset(connection: Pick<SyncConnectionRef, 'id' | 'tenantId'>): void {
    stores.delete(`${connection.tenantId}:${connection.id}`);
  },
};
