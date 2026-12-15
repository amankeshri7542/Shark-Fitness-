import { z } from 'zod';
import type { SyncAdapterKind } from '@shark/contracts/data-exchange';

/* ============================================================================
   Sync with other gym software (S09), modelled on the device adapters
   (services/devices/, ADR 0008).

   The product never reads another system's API outside an adapter. An
   adapter hands over that system's members, memberships and visits, accepts
   member changes made here, and says whether the system answers. What a
   record means here, what conflicts and what is written, is decided by the
   sync service through the same rules as the CSV import
   (services/data-exchange/records.ts).

   Only a mock adapter exists: in this process, no network. A real adapter
   makes every outbound call through lib/safe-http.ts (no private or
   loopback addresses, bounded time and size), implements this interface and
   must pass the shared contract suite (`__tests__/sync-adapter-contract`).

   Whatever an adapter returns is untrusted input from another system: the
   service validates it against `SyncPullSchema` before reading a field.
   ========================================================================= */

/** What an adapter needs to find the other system's data. Never a secret in clear. */
export interface SyncConnectionRef {
  id: string;
  tenantId: string;
  adapter: SyncAdapterKind;
}

const Id = z.string().trim().min(1).max(100);
const Text = (max: number) => z.string().max(max).nullable();
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const ExternalMemberSchema = z
  .object({
    externalId: Id,
    firstName: z.string().trim().min(1).max(100),
    lastName: Text(100),
    email: Text(254),
    phone: Text(24),
    dob: Day,
    addressLine: Text(500),
    joinedOn: Day,
  })
  .strict();
export type ExternalMember = z.infer<typeof ExternalMemberSchema>;

export const ExternalMembershipSchema = z
  .object({
    externalId: Id,
    memberExternalId: Id,
    /** Their name for the plan; mapped through the connection's plan map. */
    plan: z.string().trim().min(1).max(100),
    /** Their word for the state; one of ours (active, frozen, expired, cancelled) or unmappable. */
    state: z.string().trim().min(1).max(40),
    startedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endsOn: Day,
  })
  .strict();
export type ExternalMembership = z.infer<typeof ExternalMembershipSchema>;

export const ExternalVisitSchema = z
  .object({
    externalId: Id,
    memberExternalId: Id,
    /** ISO 8601 with an offset. */
    enteredAt: z.string().max(40),
    exitedAt: z.string().max(40).nullable(),
  })
  .strict();
export type ExternalVisit = z.infer<typeof ExternalVisitSchema>;

/** The most records of one kind one pull may hand over. More is refused, not truncated. */
export const SYNC_PULL_MAX = 5_000;

export const SyncPullSchema = z
  .object({
    members: z.array(ExternalMemberSchema).max(SYNC_PULL_MAX),
    memberships: z.array(ExternalMembershipSchema).max(SYNC_PULL_MAX),
    attendance: z.array(ExternalVisitSchema).max(SYNC_PULL_MAX),
  })
  .strict();
export type SyncPull = z.infer<typeof SyncPullSchema>;

/** A member change sent from here: their id and the fields that changed. */
export interface MemberPush {
  externalId: string;
  values: Partial<Record<'firstName' | 'lastName' | 'dob' | 'addressLine' | 'joinedOn', string | null>>;
}

export interface PushResult {
  /** External ids the other system accepted. */
  done: string[];
  /** External ids it refused, with its reason. */
  failed: Array<{ externalId: string; reason: string }>;
}

export interface SyncHealth {
  reachable: boolean;
  detail: string | null;
}

export class SyncUnreachableError extends Error {
  constructor(message = 'The other software did not answer.') {
    super(message);
    this.name = 'SyncUnreachableError';
  }
}

export interface SyncAdapter {
  readonly kind: SyncAdapterKind;
  /** The software's name, for the console. */
  readonly label: string;
  /** Which entities flow which way. Members are two-way; memberships and visits only come in. */
  readonly directions: { members: 'two_way'; memberships: 'pull'; attendance: 'pull' };
  /** Every record the other system holds for this connection, of each kind. */
  pull(connection: SyncConnectionRef): Promise<unknown>;
  /** Updates members there. Idempotent: the same change twice is applied once. Never creates a member there. */
  pushMembers(connection: SyncConnectionRef, changes: MemberPush[]): Promise<PushResult>;
  health(connection: SyncConnectionRef): Promise<SyncHealth>;
}
