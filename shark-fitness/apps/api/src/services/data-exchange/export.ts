import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { formatNumber, toCsv } from '@shark/domain';
import { DATA_EXPORT_MAX_ROWS, DATA_FIELDS, DataExportInput, NATIVE_SOURCE, type DataEntity } from '@shark/contracts/data-exchange';
import { db, schema } from '../../db/client.js';
import { audit } from '../../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../../lib/context.js';
import { invalid } from '../../lib/errors.js';
import { branchTimeZone } from '../../lib/branch-time.js';
import { isoDate, localDayRange, now } from '../../lib/time.js';
import { attendanceValues, memberValues, membershipValues } from './records.js';

/* ============================================================================
   CSV export (S09) of members, memberships and attendance, in the columns
   the import reads (DATA_FIELDS), so an export maps itself on import and
   brings nothing new: every row comes back "unchanged".

   - Records that came from other software keep their source and id; records
     made here are written under source `shark` with our own id.
   - Written by the one CSV writer (`@shark/domain` csv): a UTF-8 BOM, CRLF,
     and every cell that a spreadsheet would read as a formula defused with a
     leading apostrophe, which the import takes off again.
   - Only the caller's branches; at most 20,000 rows a file, refused (not cut
     short) above that so nobody keeps a partial file thinking it is whole.
   ========================================================================= */

export interface DataExportFile {
  filename: string;
  csv: string;
  rows: number;
}

type Row = Record<string, string | null>;

export function exportData(ctx: RequestContext, raw: unknown): DataExportFile {
  requirePermission(ctx, 'data.export');
  const input = DataExportInput.parse(raw);
  const branches = branchScope(ctx, input.branchId);
  if (input.from && input.to && input.to < input.from) throw invalid('The end date is before the start date.');
  const rows = input.entity === 'members' ? memberRows(ctx, branches) : input.entity === 'memberships' ? membershipRows(ctx, branches) : visitRows(ctx, branches, input.from, input.to);
  const headers = [...DATA_FIELDS[input.entity]];
  const csv = toCsv(
    headers,
    rows.map((row) => headers.map((header) => row[header] ?? null)),
    { bom: true, eol: '\r\n' },
  );
  const stamp = isoDate(now(), branchTimeZone(ctx.tenantId, branches[0] ?? null));
  audit(ctx, {
    action: 'data.exported',
    entityType: 'data_export',
    entityId: input.entity,
    entityLabel: `${input.entity} export`,
    branchId: input.branchId,
    after: { entity: input.entity, rows: rows.length, branches: branches.length, from: input.from, to: input.to },
  });
  return { filename: `${input.entity}-${stamp}.csv`, csv, rows: rows.length };
}

function refuseIfTooMany(count: number, entity: DataEntity): void {
  if (count > DATA_EXPORT_MAX_ROWS) {
    throw invalid(`This ${entity} export would hold ${formatNumber(count)} rows; one file holds at most ${formatNumber(DATA_EXPORT_MAX_ROWS)}. Export one branch${entity === 'attendance' ? ' or a shorter date range' : ''} at a time.`);
  }
}

function sourceOf(record: { id: string; externalSource: string | null; externalId: string | null }): { externalSource: string; externalId: string } {
  return record.externalSource && record.externalId ? { externalSource: record.externalSource, externalId: record.externalId } : { externalSource: NATIVE_SOURCE, externalId: record.id };
}

function liveMembers(ctx: RequestContext, branches: string[]) {
  return and(eq(schema.members.tenantId, ctx.tenantId), inArray(schema.members.homeBranchId, branches), isNull(schema.members.deletedAt), isNull(schema.members.mergedIntoId));
}

function memberRows(ctx: RequestContext, branches: string[]): Row[] {
  const count = db.select({ n: sql<number>`count(*)` }).from(schema.members).where(liveMembers(ctx, branches)).get()?.n ?? 0;
  refuseIfTooMany(count, 'members');
  return db
    .select()
    .from(schema.members)
    .where(liveMembers(ctx, branches))
    .orderBy(asc(schema.members.memberNo))
    .all()
    .map((member) => ({ ...sourceOf(member), ...memberValues(member) }));
}

function membershipRows(ctx: RequestContext, branches: string[]): Row[] {
  const where = and(eq(schema.memberships.tenantId, ctx.tenantId), liveMembers(ctx, branches));
  const count = db.select({ n: sql<number>`count(*)` }).from(schema.memberships).innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId)).where(where).get()?.n ?? 0;
  refuseIfTooMany(count, 'memberships');
  return db
    .select({ membership: schema.memberships, member: schema.members })
    .from(schema.memberships)
    .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
    .where(where)
    .orderBy(asc(schema.members.memberNo), asc(schema.memberships.startedOn))
    .all()
    .map(({ membership, member }) => {
      const owner = sourceOf(member);
      return { ...sourceOf(membership), memberExternalSource: owner.externalSource, memberExternalId: owner.externalId, ...membershipValues(membership) };
    });
}

function visitRows(ctx: RequestContext, branches: string[], from: string | null, to: string | null): Row[] {
  const tz = branchTimeZone(ctx.tenantId, branches[0] ?? null);
  const range = from || to ? localDayRange(from ?? '2000-01-01', to ?? isoDate(now(), tz), tz) : null;
  const where = and(
    eq(schema.checkIns.tenantId, ctx.tenantId),
    inArray(schema.checkIns.branchId, branches),
    eq(schema.checkIns.decision, 'granted'),
    isNotNull(schema.checkIns.memberId),
    isNull(schema.members.deletedAt),
    isNull(schema.members.mergedIntoId),
    range ? gte(schema.checkIns.enteredAt, range.from) : undefined,
    range ? lte(schema.checkIns.enteredAt, range.to) : undefined,
  );
  const count = db.select({ n: sql<number>`count(*)` }).from(schema.checkIns).innerJoin(schema.members, eq(schema.members.id, schema.checkIns.memberId)).where(where).get()?.n ?? 0;
  refuseIfTooMany(count, 'attendance');
  return db
    .select({ visit: schema.checkIns, member: schema.members })
    .from(schema.checkIns)
    .innerJoin(schema.members, eq(schema.members.id, schema.checkIns.memberId))
    .where(where)
    .orderBy(asc(schema.checkIns.enteredAt))
    .all()
    .map(({ visit, member }) => {
      const owner = sourceOf(member);
      return { ...sourceOf(visit), memberExternalSource: owner.externalSource, memberExternalId: owner.externalId, ...attendanceValues(visit) };
    });
}
