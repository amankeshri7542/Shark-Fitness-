import { and, asc, eq, gt, inArray, ne } from 'drizzle-orm';
import type { SessionSpotLayoutBody, SpotLayoutInput } from '@shark/contracts';
import { buildSpotLayout, firstFreeSpot, spotLayoutOf, type SpotLayout } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, invalid, notFound } from '../lib/errors.js';
import { now } from '../lib/time.js';
import { LIVE_BOOKING_STATES } from './booking.js';

/**
 * Spot booking (S07), optional per class. Staff draw a layout on a room (rows
 * and columns, or a list of named spots); a class takes its own copy, which is
 * the one members pick from. With no layout a class has no spots and no
 * picker. A layout must have at least as many spots as the class has seats,
 * so every booking can hold one.
 */

function build(input: SpotLayoutInput): SpotLayout {
  const built = buildSpotLayout(input);
  if (!built.ok) throw invalid(built.message);
  return built.layout;
}

function layoutSummary(layout: SpotLayout | null): Record<string, unknown> {
  return layout ? { rows: layout.rows, cols: layout.cols, spots: layout.spots.length } : { spots: 0 };
}

/** A room's layout, copied into a new class in that room when it fits. */
export function roomLayoutFor(tenantId: string, roomId: string | null, capacity: number): SpotLayout | null {
  if (!roomId) return null;
  const room = db
    .select({ spotLayout: schema.rooms.spotLayout })
    .from(schema.rooms)
    .where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.tenantId, tenantId)))
    .get();
  const layout = spotLayoutOf(room?.spotLayout);
  return layout && layout.spots.length >= capacity ? layout : null;
}

/** A capacity a class with this layout can take. */
export function assertCapacityFitsSpots(layout: unknown, capacity: number): void {
  const spots = spotLayoutOf(layout);
  if (spots && capacity > spots.spots.length) {
    throw invalid(`This class has ${spots.spots.length} spots. Add spots to the layout before raising capacity to ${capacity}.`);
  }
}

export function setRoomSpotLayout(ctx: RequestContext, roomId: string, input: SpotLayoutInput | null) {
  requirePermission(ctx, 'schedule.manage');
  const room = db.select().from(schema.rooms).where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.tenantId, ctx.tenantId))).get();
  if (!room || !branchScope(ctx).includes(room.branchId)) throw notFound('That room');
  const layout = input ? build(input) : null;
  if (layout && layout.spots.length < room.capacity) {
    throw invalid(`This room seats ${room.capacity}, so it needs at least ${room.capacity} spots.`);
  }
  transact(() => {
    db.update(schema.rooms).set({ spotLayout: layout }).where(eq(schema.rooms.id, room.id)).run();
    audit(ctx, {
      action: 'room.spot_layout_updated',
      entityType: 'room',
      entityId: room.id,
      entityLabel: room.name,
      branchId: room.branchId,
      before: layoutSummary(spotLayoutOf(room.spotLayout)),
      after: layoutSummary(layout),
    });
  });
  return { roomId: room.id, layout };
}

/**
 * Puts a layout on one class, or takes it off. Refused when a live booking
 * holds a spot the new layout drops, or when spots are taken away while
 * bookings hold some. Live bookings without a spot (made before the layout)
 * are given the first free spots, in seat order.
 */
function applySessionLayout(
  ctx: RequestContext,
  session: typeof schema.classSessions.$inferSelect,
  layout: SpotLayout | null,
): { assigned: number } {
  const live = db
    .select({ id: schema.bookings.id, spotId: schema.bookings.spotId })
    .from(schema.bookings)
    .where(and(eq(schema.bookings.sessionId, session.id), inArray(schema.bookings.state, [...LIVE_BOOKING_STATES])))
    .orderBy(asc(schema.bookings.seatNo))
    .all();
  const held = live.filter((row) => row.spotId !== null);
  if (!layout) {
    if (held.length > 0) {
      throw new AppError('CONFLICT', `${held.length} booked ${held.length === 1 ? 'member holds a spot' : 'members hold spots'} in this class. Spots stay on while anyone holds one.`, {
        details: { code: 'SPOT_IN_USE' },
      });
    }
  } else {
    if (layout.spots.length < session.capacity) {
      throw invalid(`This class has ${session.capacity} seats, so it needs at least ${session.capacity} spots.`);
    }
    const ids = new Set(layout.spots.map((spot) => spot.id));
    const dropped = held.filter((row) => !ids.has(row.spotId!));
    if (dropped.length > 0) {
      throw new AppError('CONFLICT', 'A booked member holds a spot this layout removes. Keep that spot, or move the member first.', {
        details: { code: 'SPOT_IN_USE', spots: dropped.map((row) => row.spotId) },
      });
    }
  }

  db.update(schema.classSessions).set({ spotLayout: layout, updatedAt: now() }).where(eq(schema.classSessions.id, session.id)).run();
  let assigned = 0;
  if (layout) {
    const taken = new Set(held.map((row) => row.spotId!));
    for (const row of live.filter((r) => r.spotId === null)) {
      const spot = firstFreeSpot(layout, taken);
      if (!spot) break;
      db.update(schema.bookings).set({ spotId: spot.id }).where(eq(schema.bookings.id, row.id)).run();
      taken.add(spot.id);
      assigned += 1;
    }
  }
  return { assigned };
}

function resolveLayout(ctx: RequestContext, body: SessionSpotLayoutBody, roomId: string | null, capacity: number): SpotLayout | null {
  if (body.source === 'none') return null;
  if (body.source === 'custom') {
    if (!body.layout) throw invalid('Describe the spots for this class.');
    return build(body.layout);
  }
  const room = roomId
    ? db.select({ spotLayout: schema.rooms.spotLayout }).from(schema.rooms).where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.tenantId, ctx.tenantId))).get()
    : null;
  const layout = spotLayoutOf(room?.spotLayout);
  if (!layout) throw invalid('This room has no spot layout. Draw one on the room first, or set spots for this class alone.');
  if (layout.spots.length < capacity) throw invalid(`The room has ${layout.spots.length} spots and this class has ${capacity} seats.`);
  return layout;
}

export function setSessionSpotLayout(ctx: RequestContext, sessionId: string, body: SessionSpotLayoutBody) {
  requirePermission(ctx, 'schedule.manage');
  const session = db
    .select()
    .from(schema.classSessions)
    .where(and(eq(schema.classSessions.id, sessionId), eq(schema.classSessions.tenantId, ctx.tenantId)))
    .get();
  if (!session || !branchScope(ctx).includes(session.branchId)) throw notFound('That class');
  if (session.state === 'cancelled') throw invalid('That class was cancelled.');
  const layout = resolveLayout(ctx, body, session.roomId, session.capacity);
  const result = transact(() => {
    const out = applySessionLayout(ctx, session, layout);
    audit(ctx, {
      action: 'session.spot_layout_updated',
      entityType: 'class_session',
      entityId: session.id,
      branchId: session.branchId,
      before: layoutSummary(spotLayoutOf(session.spotLayout)),
      after: { ...layoutSummary(layout), source: body.source, assigned: out.assigned },
    });
    return out;
  });
  return { sessionId: session.id, layout, assigned: result.assigned };
}

/**
 * A series' layout, copied into the classes it generates from now on, and put
 * on its future classes where that fits. A future class where it cannot go
 * (a booked member holds a spot it drops, or it has more seats than spots) is
 * left as it is and listed, so staff can deal with it by hand.
 */
export function setSeriesSpotLayout(ctx: RequestContext, seriesId: string, body: SessionSpotLayoutBody) {
  requirePermission(ctx, 'schedule.manage');
  const series = db
    .select()
    .from(schema.classSeries)
    .where(and(eq(schema.classSeries.id, seriesId), eq(schema.classSeries.tenantId, ctx.tenantId)))
    .get();
  if (!series || !branchScope(ctx).includes(series.branchId)) throw notFound('That series');
  const layout = resolveLayout(ctx, body, series.roomId, series.capacity);
  const atMs = now();

  return transact(() => {
    db.update(schema.classSeries).set({ spotLayout: layout }).where(eq(schema.classSeries.id, series.id)).run();
    const future = db
      .select()
      .from(schema.classSessions)
      .where(
        and(
          eq(schema.classSessions.seriesId, series.id),
          gt(schema.classSessions.startsAt, atMs),
          ne(schema.classSessions.state, 'cancelled'),
        ),
      )
      .all();
    let applied = 0;
    const skipped: Array<{ sessionId: string; startsAt: string; reason: string }> = [];
    for (const session of future) {
      try {
        applySessionLayout(ctx, session, layout);
        applied += 1;
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        skipped.push({ sessionId: session.id, startsAt: new Date(session.startsAt).toISOString(), reason: err.message });
      }
    }
    audit(ctx, {
      action: 'series.spot_layout_updated',
      entityType: 'class_series',
      entityId: series.id,
      branchId: series.branchId,
      before: layoutSummary(spotLayoutOf(series.spotLayout)),
      after: { ...layoutSummary(layout), source: body.source, applied, skipped: skipped.length },
    });
    return { seriesId: series.id, layout, applied, skipped };
  });
}
