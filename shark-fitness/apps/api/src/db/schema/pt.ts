import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/* ============================================================================
   Personal training and the trainer app (S07, PRD-v3 §8). Migration 0034.

   PT sessions themselves stay in `appointments` (operations.ts), which gains
   the booking columns; these tables hold what a trainer sets up around them:
   when they can be booked, the diet plans they coach and their private notes.
   ========================================================================= */

/**
 * A trainer's weekly recurring availability at one branch: a window on one
 * weekday, in branch-local minutes past midnight, cut into bookable slots of
 * `slot_minutes`. Set by the trainer for themselves or by a manager. Removing
 * a window keeps the row (`state = 'removed'`) so a booking made against it
 * still explains itself.
 */
export const trainerAvailability = sqliteTable(
  'trainer_availability',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    trainerId: text('trainer_id').notNull(),
    /** 0 = Monday … 6 = Sunday, as `localDayIndex`. */
    weekday: integer('weekday').notNull(),
    startMinute: integer('start_minute').notNull(),
    endMinute: integer('end_minute').notNull(),
    slotMinutes: integer('slot_minutes').notNull(),
    /** active | removed */
    state: text('state').notNull().default('active'),
    createdById: text('created_by_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byTrainer: index('trainer_availability_trainer_idx').on(t.tenantId, t.trainerId, t.branchId, t.state) }),
);

/**
 * One date that differs from the weekly pattern: `off` takes a whole day
 * (no minutes) or a part of it away; `extra` adds a window on that date.
 */
export const trainerAvailabilityExceptions = sqliteTable(
  'trainer_availability_exceptions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    trainerId: text('trainer_id').notNull(),
    /** Branch-local date, YYYY-MM-DD. */
    onDate: text('on_date').notNull(),
    /** off | extra */
    kind: text('kind').notNull(),
    startMinute: integer('start_minute'),
    endMinute: integer('end_minute'),
    slotMinutes: integer('slot_minutes'),
    reason: text('reason'),
    /** active | removed */
    state: text('state').notNull().default('active'),
    createdById: text('created_by_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byTrainerDate: index('trainer_avail_exc_trainer_idx').on(t.tenantId, t.trainerId, t.onDate) }),
);

/**
 * A diet plan a trainer coaches for a member: daily targets and notes per
 * meal. Versioned: saving writes a new version and supersedes the previous
 * one, so the member and the trainer can always see what was set when. The
 * member reads the active version; their own self-set `nutrition_targets`
 * stay theirs and are untouched.
 */
export const dietPlans = sqliteTable(
  'diet_plans',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    /** The trainer (staff) the plan is from. */
    trainerId: text('trainer_id').notNull(),
    version: integer('version').notNull(),
    kcal: integer('kcal'),
    proteinG: integer('protein_g'),
    carbsG: integer('carbs_g'),
    fatG: integer('fat_g'),
    waterMl: integer('water_ml'),
    meals: text('meals', { mode: 'json' }).$type<Array<{ name: string; note: string }>>().notNull(),
    notes: text('notes').notNull().default(''),
    /** active | superseded | withdrawn */
    state: text('state').notNull().default('active'),
    createdById: text('created_by_id').notNull(),
    createdAt: integer('created_at').notNull(),
    endedAt: integer('ended_at'),
  },
  (t) => ({
    versionUq: uniqueIndex('diet_plans_member_version_uq').on(t.tenantId, t.memberId, t.version),
    byMember: index('diet_plans_member_idx').on(t.tenantId, t.memberId, t.state),
  }),
);

/**
 * A trainer's private note on a client (`training.notes.private`). Read only
 * by its author and by managers who hold the permission; never by the member
 * and never through a member route. Every write and every read is audited.
 */
export const trainerNotes = sqliteTable(
  'trainer_notes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    memberId: text('member_id').notNull(),
    authorStaffId: text('author_staff_id').notNull(),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byMember: index('trainer_notes_member_idx').on(t.tenantId, t.memberId, t.createdAt) }),
);
