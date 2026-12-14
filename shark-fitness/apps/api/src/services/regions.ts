import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Region, RegionInput } from '@shark/contracts';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { conflict, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import type { RequestContext } from '../lib/context.js';
import { requirePermission } from '../lib/context.js';

/**
 * Regions (S03, PRD-v3 §2): tenant → optional regions → branches.
 *
 * A staff member's reach is still the list of branch ids on their staff row,
 * which about thirty services read directly. A staff member placed in one or
 * more regions has that list *materialised* from the regions: every branch in
 * those regions that is not archived. `recomputeRegionalReach` rewrites the
 * lists whenever a region, a branch's region or a staff member's regions
 * change, so every existing reader stays correct with no edits, and a branch
 * added to a region is reached at once.
 *
 * Region changes need `settings.manage`, which only owners (and platform staff)
 * hold: a regional manager must never widen their own reach.
 *
 * Rule that keeps everyone reachable: a change that would leave a region-scoped
 * staff member with no branch at all is refused, naming how many people it
 * would strand, rather than silently cutting their access.
 */

type Tx = Pick<RequestContext, 'tenantId'>;

function regionRow(ctx: Tx, regionId: string) {
  const row = db
    .select()
    .from(schema.regions)
    .where(and(eq(schema.regions.id, regionId), eq(schema.regions.tenantId, ctx.tenantId), isNull(schema.regions.deletedAt)))
    .get();
  if (!row) throw notFound('That region');
  return row;
}

function liveRegionIds(tenantId: string): Set<string> {
  return new Set(
    db
      .select({ id: schema.regions.id })
      .from(schema.regions)
      .where(and(eq(schema.regions.tenantId, tenantId), isNull(schema.regions.deletedAt)))
      .all()
      .map((row) => row.id),
  );
}

/** Branch ids each region holds now (archived branches excluded). */
function branchesByRegion(tenantId: string, override?: { branchId: string; regionId: string | null }): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const rows = db
    .select({ id: schema.branches.id, regionId: schema.branches.regionId })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, tenantId), ne(schema.branches.state, 'archived')))
    .orderBy(schema.branches.name)
    .all();
  for (const row of rows) {
    const regionId = override && override.branchId === row.id ? override.regionId : row.regionId;
    if (!regionId) continue;
    map.set(regionId, [...(map.get(regionId) ?? []), row.id]);
  }
  return map;
}

function reachOf(regionIds: string[], byRegion: Map<string, string[]>): string[] {
  return [...new Set(regionIds.flatMap((regionId) => byRegion.get(regionId) ?? []))];
}

function regionalStaff(tenantId: string) {
  return db
    .select({ id: schema.staff.id, regionIds: schema.staff.regionIds, branchIds: schema.staff.branchIds })
    .from(schema.staff)
    .where(eq(schema.staff.tenantId, tenantId))
    .all()
    .filter((row) => row.regionIds.length > 0);
}

/** Refuses a change after which some region-scoped staff would reach no branch. */
function assertNobodyStranded(tenantId: string, byRegion: Map<string, string[]>, removedRegionId?: string): void {
  const stranded = regionalStaff(tenantId).filter(
    (row) => reachOf(row.regionIds.filter((r) => r !== removedRegionId), byRegion).length === 0,
  ).length;
  if (stranded > 0) {
    throw conflict(
      `${stranded} staff ${stranded === 1 ? 'member reaches' : 'members reach'} branches only through this region and would be left with none. Change their regions first.`,
    );
  }
}

/**
 * Rewrites the branch list of every region-scoped staff member from their
 * regions. Must run inside the caller's transaction. A list that would come out
 * empty (for instance every branch of the region was archived) is left as it
 * was, because an empty list makes the person unreachable in the console.
 */
export function recomputeRegionalReach(tenantId: string, at = now()): number {
  const byRegion = branchesByRegion(tenantId);
  let changed = 0;
  for (const row of regionalStaff(tenantId)) {
    const next = reachOf(row.regionIds, byRegion);
    if (next.length === 0) continue;
    const same = next.length === row.branchIds.length && next.every((b) => row.branchIds.includes(b));
    if (same) continue;
    db.update(schema.staff).set({ branchIds: next, updatedAt: at }).where(eq(schema.staff.id, row.id)).run();
    changed += 1;
  }
  return changed;
}

export function listRegions(ctx: RequestContext): { items: Region[] } {
  requirePermission(ctx, 'settings.manage');
  const rows = db
    .select()
    .from(schema.regions)
    .where(and(eq(schema.regions.tenantId, ctx.tenantId), isNull(schema.regions.deletedAt)))
    .orderBy(schema.regions.name)
    .all();
  const byRegion = branchesByRegion(ctx.tenantId);
  const staff = regionalStaff(ctx.tenantId);
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      branchIds: byRegion.get(row.id) ?? [],
      staffCount: staff.filter((s) => s.regionIds.includes(row.id)).length,
    })),
  };
}

function regionView(ctx: RequestContext, regionId: string): Region {
  return listRegions(ctx).items.find((item) => item.id === regionId)!;
}

function assertNameFree(ctx: RequestContext, name: string, exceptId?: string): void {
  const clash = db
    .select({ id: schema.regions.id, name: schema.regions.name })
    .from(schema.regions)
    .where(and(eq(schema.regions.tenantId, ctx.tenantId), isNull(schema.regions.deletedAt)))
    .all()
    .some((row) => row.id !== exceptId && row.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (clash) throw conflict('Another region already has that name.');
}

export function createRegion(ctx: RequestContext, input: RegionInput): Region {
  requirePermission(ctx, 'settings.manage');
  const name = input.name.trim();
  assertNameFree(ctx, name);
  const regionId = id('reg');
  const at = now();
  transact(() => {
    db.insert(schema.regions).values({ id: regionId, tenantId: ctx.tenantId, name, createdAt: at, updatedAt: at }).run();
    audit(ctx, { action: 'region.created', entityType: 'region', entityId: regionId, entityLabel: name, after: { name } });
  });
  return regionView(ctx, regionId);
}

export function renameRegion(ctx: RequestContext, regionId: string, input: RegionInput): Region {
  requirePermission(ctx, 'settings.manage');
  const row = regionRow(ctx, regionId);
  const name = input.name.trim();
  assertNameFree(ctx, name, regionId);
  transact(() => {
    db.update(schema.regions).set({ name, updatedAt: now() }).where(eq(schema.regions.id, regionId)).run();
    audit(ctx, { action: 'region.renamed', entityType: 'region', entityId: regionId, entityLabel: name, before: { name: row.name }, after: { name } });
  });
  return regionView(ctx, regionId);
}

/** Removes a region. Its branches stay, with no region; staff keep the
 *  regions they had besides this one. Refused while it would strand anyone. */
export function deleteRegion(ctx: RequestContext, regionId: string): { deleted: true } {
  requirePermission(ctx, 'settings.manage');
  const row = regionRow(ctx, regionId);
  const at = now();
  transact(() => {
    assertNobodyStranded(ctx.tenantId, branchesByRegion(ctx.tenantId), regionId);
    db.update(schema.branches).set({ regionId: null, updatedAt: at })
      .where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.regionId, regionId))).run();
    for (const s of regionalStaff(ctx.tenantId).filter((r) => r.regionIds.includes(regionId))) {
      db.update(schema.staff).set({ regionIds: s.regionIds.filter((r) => r !== regionId), updatedAt: at }).where(eq(schema.staff.id, s.id)).run();
    }
    db.update(schema.regions).set({ deletedAt: at, updatedAt: at }).where(eq(schema.regions.id, regionId)).run();
    recomputeRegionalReach(ctx.tenantId, at);
    audit(ctx, { action: 'region.deleted', entityType: 'region', entityId: regionId, entityLabel: row.name, before: { name: row.name } });
  });
  return { deleted: true };
}

/** Puts a branch in a region (or takes it out with `null`). */
export function setBranchRegion(ctx: RequestContext, branchId: string, regionId: string | null) {
  requirePermission(ctx, 'settings.manage');
  const branch = db
    .select()
    .from(schema.branches)
    .where(and(eq(schema.branches.id, branchId), eq(schema.branches.tenantId, ctx.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');
  if (regionId) regionRow(ctx, regionId);
  if ((branch.regionId ?? null) === regionId) return { branchId, regionId };
  const at = now();
  transact(() => {
    assertNobodyStranded(ctx.tenantId, branchesByRegion(ctx.tenantId, { branchId, regionId }));
    db.update(schema.branches).set({ regionId, updatedAt: at }).where(eq(schema.branches.id, branchId)).run();
    recomputeRegionalReach(ctx.tenantId, at);
    audit(ctx, {
      action: 'branch.region_changed', entityType: 'branch', entityId: branchId, entityLabel: branch.name,
      branchId, before: { regionId: branch.regionId ?? null }, after: { regionId },
    });
  });
  return { branchId, regionId };
}

/**
 * Makes a staff member's reach follow regions. An empty list returns them to
 * branch-by-branch reach and keeps the branches they had at that moment.
 */
export function setStaffRegions(ctx: RequestContext, staffId: string, regionIds: string[]) {
  requirePermission(ctx, 'settings.manage');
  const staff = db
    .select()
    .from(schema.staff)
    .where(and(eq(schema.staff.id, staffId), eq(schema.staff.tenantId, ctx.tenantId)))
    .get();
  if (!staff) throw notFound('That staff member');
  const unique = [...new Set(regionIds)];
  const live = liveRegionIds(ctx.tenantId);
  if (unique.some((r) => !live.has(r))) throw invalid('Choose regions from this gym.');
  const reach = reachOf(unique, branchesByRegion(ctx.tenantId));
  if (unique.length > 0 && reach.length === 0) throw invalid('Those regions have no open branches yet. Add a branch to a region first.');
  const at = now();
  transact(() => {
    db.update(schema.staff)
      .set({ regionIds: unique, branchIds: unique.length > 0 ? reach : staff.branchIds, updatedAt: at })
      .where(eq(schema.staff.id, staffId))
      .run();
    audit(ctx, {
      action: 'staff.regions_changed', entityType: 'staff', entityId: staffId, branchId: staff.branchIds[0] ?? '',
      before: { regionIds: staff.regionIds, branchIds: staff.branchIds },
      after: { regionIds: unique, branchIds: unique.length > 0 ? reach : staff.branchIds },
    });
  });
  return { staffId, regionIds: unique, branchIds: unique.length > 0 ? reach : staff.branchIds };
}

/** Used by staff edits: a region-scoped person's branches come from regions. */
export function assertNotRegionScoped(staff: { regionIds: string[] }): void {
  if (staff.regionIds.length > 0) {
    throw invalid('This person’s branches follow their regions. Change their regions, or clear them to pick branches one by one.');
  }
}

