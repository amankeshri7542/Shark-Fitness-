import { and, eq, isNull } from 'drizzle-orm';
import type { ScheduleFeedView, ScheduleFeedsView } from '@shark/contracts/data-exchange';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requireBranch, requirePermission, type RequestContext } from '../lib/context.js';
import { can } from '@shark/domain';
import { forbidden, notFound } from '../lib/errors.js';
import { hashToken } from '../lib/crypto.js';
import { id, token } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { CALENDAR_FEED_PATH, SCHEDULE_FEED_PREFIX } from './calendar-feed.js';

/* ============================================================================
   Calendar feeds for staff (S09): a person's own schedule (classes they
   teach, PT sessions, shifts) and a branch's public class timetable.

   Same rules as the member's feed (services/calendar-feed.ts, which also
   answers these addresses): a random token in the address, only its SHA-256
   stored, shown once; reset makes a new one and revokes the old in one
   transaction; a revoked or unknown token is a 404 either way. One live
   feed per person and per branch.

   A staff feed names no member: a PT session reads "PT session". A branch
   timetable carries class name, times, room and branch only.
   ========================================================================= */

type FeedRow = typeof schema.scheduleFeeds.$inferSelect;

function view(feed: FeedRow | undefined, path?: string): ScheduleFeedView {
  return {
    active: Boolean(feed),
    createdAt: feed ? new Date(feed.createdAt).toISOString() : null,
    lastUsedAt: feed?.lastUsedAt ? new Date(feed.lastUsedAt).toISOString() : null,
    ...(path ? { path } : {}),
  };
}

function liveStaffFeed(tenantId: string, staffId: string): FeedRow | undefined {
  return db
    .select()
    .from(schema.scheduleFeeds)
    .where(and(eq(schema.scheduleFeeds.tenantId, tenantId), eq(schema.scheduleFeeds.kind, 'staff'), eq(schema.scheduleFeeds.staffId, staffId), isNull(schema.scheduleFeeds.revokedAt)))
    .get();
}

function liveBranchFeed(tenantId: string, branchId: string): FeedRow | undefined {
  return db
    .select()
    .from(schema.scheduleFeeds)
    .where(and(eq(schema.scheduleFeeds.tenantId, tenantId), eq(schema.scheduleFeeds.kind, 'branch'), eq(schema.scheduleFeeds.branchId, branchId), isNull(schema.scheduleFeeds.revokedAt)))
    .get();
}

function ownStaffId(ctx: RequestContext): string {
  requirePermission(ctx, 'schedule.view');
  if (!ctx.staffId) throw forbidden('Only staff have a schedule feed.');
  return ctx.staffId;
}

function manageableBranch(ctx: RequestContext, branchId: string): { id: string; name: string } {
  requirePermission(ctx, 'schedule.manage');
  const branch = db.select({ id: schema.branches.id, name: schema.branches.name }).from(schema.branches).where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, branchId))).get();
  if (!branch) throw notFound('That branch');
  requireBranch(ctx, branch.id);
  return branch;
}

export function scheduleFeeds(ctx: RequestContext): ScheduleFeedsView {
  requirePermission(ctx, 'schedule.view');
  const mine = ctx.staffId ? view(liveStaffFeed(ctx.tenantId, ctx.staffId)) : null;
  const branches = can(ctx.role, 'schedule.manage')
    ? db
        .select({ id: schema.branches.id, name: schema.branches.name })
        .from(schema.branches)
        .where(eq(schema.branches.tenantId, ctx.tenantId))
        .orderBy(schema.branches.name)
        .all()
        .filter((branch) => branchScope(ctx).includes(branch.id))
        .map((branch) => ({ branchId: branch.id, name: branch.name, ...view(liveBranchFeed(ctx.tenantId, branch.id)) }))
    : [];
  return { mine, branches };
}

function issue(ctx: RequestContext, target: { kind: 'staff'; staffId: string } | { kind: 'branch'; branchId: string }): ScheduleFeedView {
  const raw = `${SCHEDULE_FEED_PREFIX}${token(32)}`;
  const atMs = now();
  const feedId = id('sfd');
  const feed = transact(() => {
    const previous = target.kind === 'staff' ? liveStaffFeed(ctx.tenantId, target.staffId) : liveBranchFeed(ctx.tenantId, target.branchId);
    if (previous) db.update(schema.scheduleFeeds).set({ revokedAt: atMs }).where(eq(schema.scheduleFeeds.id, previous.id)).run();
    db.insert(schema.scheduleFeeds)
      .values({
        id: feedId,
        tenantId: ctx.tenantId,
        kind: target.kind,
        staffId: target.kind === 'staff' ? target.staffId : null,
        branchId: target.kind === 'branch' ? target.branchId : null,
        tokenHash: hashToken(raw),
        createdByUserId: ctx.userId,
        createdAt: atMs,
        revokedAt: null,
        lastUsedAt: null,
      })
      .run();
    audit(ctx, {
      action: previous ? 'schedule_feed.reset' : 'schedule_feed.created',
      entityType: 'schedule_feed',
      entityId: feedId,
      entityLabel: target.kind === 'staff' ? 'Staff schedule feed' : 'Branch timetable feed',
      branchId: target.kind === 'branch' ? target.branchId : null,
      before: previous ? { feedId: previous.id } : null,
      after: { feedId, kind: target.kind },
    });
    return db.select().from(schema.scheduleFeeds).where(eq(schema.scheduleFeeds.id, feedId)).get()!;
  });
  return view(feed, `${CALENDAR_FEED_PATH}/${raw}.ics`);
}

function revoke(ctx: RequestContext, feed: FeedRow | undefined): ScheduleFeedView {
  if (feed) {
    transact(() => {
      db.update(schema.scheduleFeeds).set({ revokedAt: now() }).where(eq(schema.scheduleFeeds.id, feed.id)).run();
      audit(ctx, { action: 'schedule_feed.revoked', entityType: 'schedule_feed', entityId: feed.id, branchId: feed.branchId, before: { active: true }, after: { active: false } });
    });
  }
  return view(undefined);
}

export function resetMyScheduleFeed(ctx: RequestContext): ScheduleFeedView {
  return issue(ctx, { kind: 'staff', staffId: ownStaffId(ctx) });
}

export function revokeMyScheduleFeed(ctx: RequestContext): ScheduleFeedView {
  return revoke(ctx, liveStaffFeed(ctx.tenantId, ownStaffId(ctx)));
}

export function resetBranchFeed(ctx: RequestContext, branchId: string): ScheduleFeedView {
  const branch = manageableBranch(ctx, branchId);
  return issue(ctx, { kind: 'branch', branchId: branch.id });
}

export function revokeBranchFeed(ctx: RequestContext, branchId: string): ScheduleFeedView {
  const branch = manageableBranch(ctx, branchId);
  return revoke(ctx, liveBranchFeed(ctx.tenantId, branch.id));
}
