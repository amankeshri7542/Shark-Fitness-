import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/* ============================================================================
   CRM (S06, PRD-v3 §7): the renewal desk's contact log. Migration 0031.
   The lead pipeline itself lives in members.ts (`leads`, `lead_activities`).
   ========================================================================= */

/**
 * One call or message from the renewal desk to a member whose membership is
 * ending or has ended: what came of it, and when to try again. Append-only
 * by use: a later contact is a new row, so the desk sees the whole trail.
 */
export const renewalContacts = sqliteTable(
  'renewal_contacts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    memberId: text('member_id').notNull(),
    /** The membership the conversation was about, when there was one. */
    membershipId: text('membership_id'),
    /** reached | no_answer | will_renew | declined | wrong_number */
    outcome: text('outcome').notNull(),
    note: text('note'),
    followUpAt: integer('follow_up_at'),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byMember: index('renewal_contacts_member_idx').on(t.tenantId, t.memberId, t.createdAt),
  }),
);
