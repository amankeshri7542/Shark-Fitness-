import { and, desc, eq, isNull } from 'drizzle-orm';
import type { HealthNoteInput, HealthNoteView } from '@shark/contracts/privacy';
import { can } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { decryptField, encryptField } from '../lib/field-encryption.js';
import { forbidden, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { loadMemberInScope } from './members.js';
import { isLicensed } from './licences.js';

/**
 * Health data (S11).
 *
 * Who may read a member's health data, among staff: the owner, and a trainer
 * for a member they coach (assigned, or a PT client). Not a manager, not the
 * desk. Every staff read is written to the audit trail, because "who looked
 * at my injury notes?" must have an answer.
 *
 * Free-text medical notes are encrypted field by field (AES-256-GCM, purpose
 * `health-note`, bound to the note's id), so a database copy alone does not
 * reveal them. They are never in staff exports or analytics; the member's own
 * export package includes them, because it is their copy.
 */

type MemberRow = typeof schema.members.$inferSelect;
type NoteRow = typeof schema.healthNotes.$inferSelect;

function ptClient(ctx: RequestContext, memberId: string): boolean {
  if (!ctx.staffId || !isLicensed(ctx.tenantId, 'pt')) return false;
  return Boolean(
    db
      .select({ id: schema.appointments.id })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.tenantId, ctx.tenantId),
          eq(schema.appointments.memberId, memberId),
          eq(schema.appointments.trainerId, ctx.staffId),
          eq(schema.appointments.kind, 'pt'),
        ),
      )
      .get(),
  );
}

/** The rule itself, for callers that already hold the member (trainer client detail). */
export function mayReadHealth(ctx: RequestContext, member: Pick<MemberRow, 'id' | 'trainerId'>): boolean {
  if (!can(ctx.role, 'member.health.view')) return false;
  if (ctx.role === 'owner') return true;
  if (ctx.role !== 'trainer' || !ctx.staffId) return false;
  return member.trainerId === ctx.staffId || ptClient(ctx, member.id);
}

/** Record that a member of staff read someone's health data, and what. */
export function auditHealthRead(ctx: RequestContext, member: Pick<MemberRow, 'id' | 'firstName' | 'lastName'>, what: string): void {
  audit(ctx, {
    action: 'health.read',
    entityType: 'member',
    entityId: member.id,
    entityLabel: `${member.firstName} ${member.lastName}`.trim(),
    after: { what },
  });
}

function view(row: NoteRow): HealthNoteView {
  return {
    id: row.id,
    kind: row.kind as HealthNoteView['kind'],
    body: decryptField('health-note', row.id, row.bodyCiphertext),
    createdAt: new Date(row.createdAt).toISOString(),
    author: row.author as HealthNoteView['author'],
  };
}

function notesOf(tenantId: string, memberId: string): NoteRow[] {
  return db
    .select()
    .from(schema.healthNotes)
    .where(and(eq(schema.healthNotes.tenantId, tenantId), eq(schema.healthNotes.memberId, memberId), isNull(schema.healthNotes.deletedAt)))
    .orderBy(desc(schema.healthNotes.createdAt))
    .all();
}

function insertNote(ctx: RequestContext, member: MemberRow, input: HealthNoteInput, author: 'member' | 'staff'): HealthNoteView {
  const atMs = now();
  const noteId = id('hnt');
  const row: NoteRow = {
    id: noteId,
    tenantId: ctx.tenantId,
    memberId: member.id,
    kind: input.kind,
    bodyCiphertext: encryptField('health-note', noteId, input.body),
    author,
    createdByUserId: ctx.userId,
    createdAt: atMs,
    deletedAt: null,
  };
  transact(() => {
    db.insert(schema.healthNotes).values(row).run();
    // The kind, never the text.
    audit(ctx, { action: 'health.note_added', entityType: 'member', entityId: member.id, entityLabel: `${member.firstName} ${member.lastName}`.trim(), after: { kind: input.kind, author } });
  });
  return { id: noteId, kind: input.kind, body: input.body, createdAt: new Date(atMs).toISOString(), author };
}

/* ——— The member's own ——————————————————————————————————————— */

function ownMember(ctx: RequestContext): MemberRow {
  if (!ctx.memberId) throw notFound('Your member record');
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, ctx.memberId), eq(schema.members.tenantId, ctx.tenantId), isNull(schema.members.deletedAt)))
    .get();
  if (!member) throw notFound('Your member record');
  return member;
}

export function listOwnHealthNotes(ctx: RequestContext): { notes: HealthNoteView[] } {
  return { notes: notesOf(ctx.tenantId, ownMember(ctx).id).map(view) };
}

export function addOwnHealthNote(ctx: RequestContext, input: HealthNoteInput): HealthNoteView {
  if (ctx.impersonatorId) throw forbidden('A support session cannot write health notes for the account it is using.');
  return insertNote(ctx, ownMember(ctx), input, 'member');
}

export function deleteOwnHealthNote(ctx: RequestContext, noteId: string): { ok: true } {
  if (ctx.impersonatorId) throw forbidden('A support session cannot delete health notes for the account it is using.');
  const member = ownMember(ctx);
  const row = db
    .select()
    .from(schema.healthNotes)
    .where(and(eq(schema.healthNotes.id, noteId), eq(schema.healthNotes.tenantId, ctx.tenantId), eq(schema.healthNotes.memberId, member.id), isNull(schema.healthNotes.deletedAt)))
    .get();
  if (!row) throw notFound('That note');
  transact(() => {
    // Gone, not hidden: the text is removed with the row.
    db.delete(schema.healthNotes).where(eq(schema.healthNotes.id, row.id)).run();
    audit(ctx, { action: 'health.note_deleted', entityType: 'member', entityId: member.id, entityLabel: ctx.name, after: { kind: row.kind } });
  });
  return { ok: true };
}

/* ——— Staff ——————————————————————————————————————————————— */

function memberForHealth(ctx: RequestContext, memberId: string): MemberRow {
  requirePermission(ctx, 'member.health.view');
  const member = loadMemberInScope(ctx, memberId);
  // Not one of yours: the same answer as a member who does not exist.
  if (!mayReadHealth(ctx, member)) throw notFound('That member');
  return member;
}

export function staffHealthNotes(ctx: RequestContext, memberId: string): { notes: HealthNoteView[] } {
  const member = memberForHealth(ctx, memberId);
  const notes = notesOf(ctx.tenantId, member.id).map(view);
  auditHealthRead(ctx, member, 'health notes');
  return { notes };
}

export function addStaffHealthNote(ctx: RequestContext, memberId: string, input: HealthNoteInput): HealthNoteView {
  const member = memberForHealth(ctx, memberId);
  return insertNote(ctx, member, input, 'staff');
}

/** For the member's own export package only. */
export function healthNotesForExport(tenantId: string, memberId: string) {
  return notesOf(tenantId, memberId).map((row) => {
    const note = view(row);
    return { kind: note.kind, body: note.body, author: note.author, createdAt: note.createdAt };
  });
}
