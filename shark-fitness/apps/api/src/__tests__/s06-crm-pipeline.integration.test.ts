import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { LeadPoolView, LeadSlaPolicyView, LapsedView, ReferralRow, ReferralsView, RenewalsView, WinBackResult } from '@shark/contracts';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, HOUR, addDays, isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { ORIGIN, TENANT, createMember, get, post, send, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S06 (builder A): the lead pipeline, follow-up pool, renewal desk, win-back
   and referrals, over HTTP. Adversarial throughout: another gym, another
   branch, the wrong role, the licence off, two claims at once, pressing the
   same button twice, a member referring themselves, converting twice.

   This file shares the suite's database: the gym policy, the CRM licence and
   every member it creates are put back or retired in afterAll.
   ========================================================================= */

const KOR = 'br_kor';
const IND = 'br_ind';

let owner: Session;
let manager: Session; // branch manager, Koramangala only
let reception: Session; // Koramangala only, lead.manage but not lead.assign
let trainer: Session; // no lead permissions
let reefOwner: Session;

const tenantPolicyBefore = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy;
const crmLicenceBefore = db
  .select()
  .from(schema.tenantModuleLicences)
  .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'crm')))
  .get();
const createdMemberIds: string[] = [];
const startedAt = now();

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
});

beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  db.update(schema.tenants).set({ policy: tenantPolicyBefore }).where(eq(schema.tenants.id, TENANT)).run();
  setCrmLicence(crmLicenceBefore ? 'active' : 'none');
  if (createdMemberIds.length > 0) {
    db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, createdMemberIds)).run();
  }
  // Leads this file opened are closed, so the pool and boards that later
  // suites read are the seed's own.
  db.update(schema.leads)
    .set({ stage: 'disqualified', lossReason: 'S06 test fixture' })
    .where(and(eq(schema.leads.tenantId, TENANT), inArray(schema.leads.stage, ['new', 'contacted', 'qualified', 'nurture', 'reopened']), inArray(schema.leads.id, createdLeadIds)))
    .run();
});

const createdLeadIds: string[] = [];

function setCrmLicence(status: 'active' | 'none'): void {
  const row = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'crm')))
    .get();
  if (status === 'none') {
    if (row) db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, row.id)).run();
    return;
  }
  if (!row) {
    db.insert(schema.tenantModuleLicences)
      .values(crmLicenceBefore ?? { id: id('lic'), tenantId: TENANT, module: 'crm', status: 'active', trialEndsAt: null, expiresAt: null, createdAt: now(), updatedAt: now() })
      .run();
  }
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function refusal(response: Response): Promise<{ status: number; code: string | undefined; error: string }> {
  const body = (await response.json()) as { error?: { code?: string; details?: { code?: string } } };
  return { status: response.status, code: body.error?.details?.code, error: body.error?.code ?? '' };
}

let seq = 0;
function phone(): string {
  seq += 1;
  return `7${String(Date.now() % 1_000_000).padStart(6, '0')}${String(seq).padStart(3, '0')}`;
}

function member(input: { branchId?: string; state?: string | null; firstName?: string; withLogin?: boolean; tenantId?: string } = {}) {
  const m = createMember({ branchId: input.branchId ?? KOR, state: input.state, firstName: input.firstName ?? 'Crm', withLogin: input.withLogin, tenantId: input.tenantId });
  createdMemberIds.push(m.memberId);
  return m;
}

async function newLead(session: Session, body: Record<string, unknown> = {}): Promise<{ id: string; referralId: string | null }> {
  const response = await post(session, '/v1/admin/leads', { name: 'Pipeline Person', phone: phone(), source: 'walk_in', branchId: KOR, ...body });
  expect(response.status).toBe(201);
  const created = await json<{ id: string; referralId: string | null }>(response);
  createdLeadIds.push(created.id);
  return created;
}

const leadRow = (leadId: string) => db.select().from(schema.leads).where(eq(schema.leads.id, leadId)).get()!;
const memberRow = (memberId: string) => db.select().from(schema.members).where(eq(schema.members.id, memberId)).get()!;
const audits = (entityId: string, action: string) =>
  db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, entityId), eq(schema.auditLog.action, action))).all();

/* — Lead sources ————————————————————————————————————————————————————— */

describe('lead sources', () => {
  it('filters by website and win_back but never lets staff type them on a new lead', async () => {
    expect((await get(owner, '/v1/admin/leads?source=website')).status).toBe(200);
    expect((await get(owner, '/v1/admin/leads?source=win_back')).status).toBe(200);
    for (const source of ['website', 'win_back']) {
      const response = await post(owner, '/v1/admin/leads', { name: 'Typed Source', phone: phone(), source, branchId: KOR });
      expect(response.status).toBe(422);
    }
  });
});

/* — Linking a lead to a member who exists ——————————————————————————————— */

describe('link a lead to a member', () => {
  it('closes the lead as won against the member, records where they came from and audits it', async () => {
    const lead = await newLead(reception, { source: 'campaign', campaign: 'diwali-flyer' });
    const m = member({ firstName: 'Linked' });
    const response = await post(reception, `/v1/admin/leads/${lead.id}/link-member`, { memberId: m.memberId });
    expect(response.status).toBe(200);
    const row = leadRow(lead.id);
    expect(row.stage).toBe('won');
    expect(row.convertedMemberId).toBe(m.memberId);
    expect(memberRow(m.memberId).sourceLeadId).toBe(lead.id);
    expect(audits(lead.id, 'lead.linked_to_member')).toHaveLength(1);

    const detail = await json<{ member: { origin: { leadId: string; source: string; campaign: string | null } | null } }>(
      await get(owner, `/v1/admin/members/${m.memberId}`),
    );
    expect(detail.member.origin).toMatchObject({ leadId: lead.id, source: 'campaign', campaign: 'diwali-flyer' });

    // Linking again, or converting the linked lead, is refused.
    expect(await refusal(await post(reception, `/v1/admin/leads/${lead.id}/link-member`, { memberId: m.memberId }))).toMatchObject({ status: 409, code: 'LEAD_ALREADY_LINKED' });
    expect(await refusal(await post(reception, `/v1/admin/leads/${lead.id}/convert`))).toMatchObject({ status: 409, code: 'LEAD_ALREADY_CONVERTED' });

    // A second lead cannot claim a member who already came from a lead.
    const second = await newLead(reception);
    expect(await refusal(await post(reception, `/v1/admin/leads/${second.id}/link-member`, { memberId: m.memberId }))).toMatchObject({ status: 409, code: 'MEMBER_ALREADY_LINKED' });
    expect(leadRow(second.id).stage).toBe('new');
  });

  it('hides a member of another branch or another gym, and refuses the wrong role and the licence off', async () => {
    const lead = await newLead(manager);
    const elsewhere = member({ branchId: IND, firstName: 'Indira' });
    expect((await post(manager, `/v1/admin/leads/${lead.id}/link-member`, { memberId: elsewhere.memberId })).status).toBe(404);

    // One of the other gym's own seeded members: making one there would change
    // the member count the platform suite checks after it suspends that gym.
    const reefMember = { memberId: db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, 'ten_reef')).get()!.id };
    expect((await post(owner, `/v1/admin/leads/${lead.id}/link-member`, { memberId: reefMember.memberId })).status).toBe(404);
    expect((await post(reefOwner, `/v1/admin/leads/${lead.id}/link-member`, { memberId: reefMember.memberId })).status).toBe(404);

    const local = member({ firstName: 'Local' });
    expect((await post(trainer, `/v1/admin/leads/${lead.id}/link-member`, { memberId: local.memberId })).status).toBe(403);

    setCrmLicence('none');
    try {
      const off = await post(owner, `/v1/admin/leads/${lead.id}/link-member`, { memberId: local.memberId });
      expect(off.status).toBe(403);
      expect((await json<{ error: { code: string } }>(off)).error.code).toBe('MODULE_NOT_LICENSED');
      // Without CRM the member profile carries no origin or referral code at all.
      const profile = await json<{ member: Record<string, unknown> }>(await get(owner, `/v1/admin/members/${local.memberId}`));
      expect('origin' in profile.member || 'referralCode' in profile.member).toBe(false);
    } finally {
      setCrmLicence('active');
    }
    expect(leadRow(lead.id).convertedMemberId).toBeNull();
  });

  it('records where a converted lead came from on the new member', async () => {
    const lead = await newLead(reception, { source: 'call' });
    const converted = await json<{ memberId: string }>(await post(reception, `/v1/admin/leads/${lead.id}/convert`));
    createdMemberIds.push(converted.memberId);
    expect(memberRow(converted.memberId).sourceLeadId).toBe(lead.id);
    expect(await refusal(await post(reception, `/v1/admin/leads/${lead.id}/convert`))).toMatchObject({ status: 409, code: 'LEAD_ALREADY_CONVERTED' });
  });
});

/* — Follow-up pool —————————————————————————————————————————————————————— */

async function unownedLead(): Promise<string> {
  const lead = await newLead(owner);
  expect((await send(owner, 'PATCH', `/v1/admin/leads/${lead.id}`, { ownerId: null })).status).toBe(200);
  return lead.id;
}

describe('follow-up pool', () => {
  it('lists unowned open leads with a due time measured from the server clock', async () => {
    const leadId = await unownedLead();
    const pool = await json<LeadPoolView>(await get(reception, '/v1/admin/leads/pool'));
    const item = pool.items.find((i) => i.id === leadId);
    expect(item).toBeTruthy();
    expect(Date.parse(pool.serverNow)).toBeGreaterThanOrEqual(startedAt);
    // The shipped rule: three days untouched.
    const row = leadRow(leadId);
    expect(Date.parse(item!.dueAt!) - (row.lastTouchedAt ?? row.createdAt)).toBe(72 * HOUR);
    expect(item!.overdue).toBe(false);
    expect(pool.canAssign).toBe(false);
    expect((await json<LeadPoolView>(await get(manager, '/v1/admin/leads/pool'))).canAssign).toBe(true);
    expect((await get(trainer, '/v1/admin/leads/pool')).status).toBe(403);
  });

  it('gives a lead to exactly one of two people claiming it at once', async () => {
    const leadId = await unownedLead();
    const [a, b] = await Promise.all([post(reception, `/v1/admin/leads/${leadId}/claim`), post(manager, `/v1/admin/leads/${leadId}/claim`)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect((await refusal(loser)).code).toBe('LEAD_ALREADY_CLAIMED');
    expect(leadRow(leadId).ownerId).toBeTruthy();
    expect(audits(leadId, 'lead.claimed')).toHaveLength(1);
    expect((await json<LeadPoolView>(await get(reception, '/v1/admin/leads/pool'))).items.some((i) => i.id === leadId)).toBe(false);
  });

  it('lets a manager assign, refuses reception, a staff member of another branch and a lead out of scope', async () => {
    const leadId = await unownedLead();
    const staff = db
      .select({ id: schema.staff.id, branchIds: schema.staff.branchIds, email: schema.users.email })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.tenantId, TENANT))
      .all();
    const receptionStaff = staff.find((s) => s.email === 'reception@sharkfitness.in')!;
    const indOnly = staff.find((s) => !s.branchIds.includes(KOR));

    expect((await post(reception, `/v1/admin/leads/${leadId}/assign`, { ownerId: receptionStaff.id })).status).toBe(403);
    if (indOnly) expect((await post(manager, `/v1/admin/leads/${leadId}/assign`, { ownerId: indOnly.id })).status).toBe(422);
    const assigned = await post(manager, `/v1/admin/leads/${leadId}/assign`, { ownerId: receptionStaff.id });
    expect(assigned.status).toBe(200);
    expect(leadRow(leadId).ownerId).toBe(receptionStaff.id);
    expect(audits(leadId, 'lead.assigned')).toHaveLength(1);

    const indLead = await newLead(owner, { branchId: IND });
    expect((await post(manager, `/v1/admin/leads/${indLead.id}/assign`, { ownerId: receptionStaff.id })).status).toBe(404);
    expect((await post(manager, `/v1/admin/leads/${indLead.id}/claim`)).status).toBe(404);
    expect((await post(reefOwner, `/v1/admin/leads/${leadId}/claim`)).status).toBe(404);
  });

  it('needs lead.assign to give a lead to someone else or clear its owner through the edit route (K-58)', async () => {
    const staff = db
      .select({ id: schema.staff.id, email: schema.users.email })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.tenantId, TENANT))
      .all();
    const receptionStaff = staff.find((s) => s.email === 'reception@sharkfitness.in')!;
    const managerStaff = staff.find((s) => s.email === 'manager@sharkfitness.in')!;

    // Reception (lead.manage, not lead.assign): taking a lead, leaving the owner as it is, editing other fields.
    const leadId = await unownedLead();
    expect((await send(reception, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: receptionStaff.id })).status).toBe(200);
    expect(leadRow(leadId).ownerId).toBe(receptionStaff.id);
    expect((await send(reception, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: receptionStaff.id, nextActionLabel: 'Call back' })).status).toBe(200);
    expect((await send(reception, 'PATCH', `/v1/admin/leads/${leadId}`, { nextActionLabel: 'Call again' })).status).toBe(200);
    expect(leadRow(leadId).nextActionLabel).toBe('Call again');

    // …but not handing it to someone else or leaving it with nobody; nothing changes.
    const toOther = await send(reception, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: managerStaff.id, nextActionLabel: 'Sneaky' });
    expect(await refusal(toOther)).toMatchObject({ status: 403, code: 'LEAD_ASSIGN_REQUIRED' });
    expect(await refusal(await send(reception, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: null }))).toMatchObject({ status: 403, code: 'LEAD_ASSIGN_REQUIRED' });
    expect(leadRow(leadId)).toMatchObject({ ownerId: receptionStaff.id, nextActionLabel: 'Call again' });

    // An unowned lead left unowned is no change.
    const unowned = await unownedLead();
    expect((await send(reception, 'PATCH', `/v1/admin/leads/${unowned}`, { ownerId: null, nextActionLabel: 'Still nobody' })).status).toBe(200);
    expect((await send(reception, 'PATCH', `/v1/admin/leads/${unowned}`, { ownerId: managerStaff.id })).status).toBe(403);
    expect(leadRow(unowned).ownerId).toBeNull();

    // A manager (lead.assign) may do both.
    expect((await send(manager, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: managerStaff.id })).status).toBe(200);
    expect(leadRow(leadId).ownerId).toBe(managerStaff.id);
    expect((await send(manager, 'PATCH', `/v1/admin/leads/${leadId}`, { ownerId: null })).status).toBe(200);
    expect(leadRow(leadId).ownerId).toBeNull();
  });

  it('follows the owner-set hours per stage, and only the owner may set them', async () => {
    const before = await json<LeadSlaPolicyView>(await get(reception, '/v1/admin/leads/sla-policy'));
    expect(before.slaHoursByStage).toBeNull();
    expect(before.source).toBe('default');

    expect((await send(manager, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: { new: 2 } })).status).toBe(403);
    expect((await send(owner, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: { new: 0 } })).status).toBe(422);
    expect((await send(owner, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: { new: 100_000 } })).status).toBe(422);
    expect((await send(owner, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: { won: 4 } })).status).toBe(422);

    const leadId = await unownedLead();
    db.update(schema.leads).set({ lastTouchedAt: now() - 3 * HOUR, nextActionAt: null }).where(eq(schema.leads.id, leadId)).run();
    const pool = async () => (await json<LeadPoolView>(await get(owner, '/v1/admin/leads/pool'))).items.find((i) => i.id === leadId)!;
    expect((await pool()).overdue).toBe(false);

    const saved = await send(owner, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: { new: 2 } });
    expect(saved.status).toBe(200);
    expect((await pool()).overdue).toBe(true);
    const list = await json<{ items: Array<{ id: string; slaBreached: boolean }> }>(await get(owner, '/v1/admin/leads?stage=new&limit=500'));
    expect(list.items.find((i) => i.id === leadId)?.slaBreached).toBe(true);

    expect((await send(owner, 'PUT', '/v1/admin/leads/sla-policy', { slaHoursByStage: null })).status).toBe(200);
    expect((await pool()).overdue).toBe(false);
  });
});

/* — Renewal desk ————————————————————————————————————————————————————————— */

function endMembership(membershipId: string, endsOn: string, state = 'active'): void {
  db.update(schema.memberships).set({ endsOn, state }).where(eq(schema.memberships.id, membershipId)).run();
}

const today = () => isoDate(now(), 'Asia/Kolkata');

describe('renewal desk', () => {
  it('lists memberships ending in the window with risk and reasons, dues by permission, and skips renewed ones', async () => {
    const soon = member({ firstName: 'Soon' });
    endMembership(soon.membershipId!, addDays(today(), 5));
    const later = member({ firstName: 'Later' });
    endMembership(later.membershipId!, addDays(today(), 20));
    const renewed = member({ firstName: 'Renewed' });
    endMembership(renewed.membershipId!, addDays(today(), 3));
    const next = db.select().from(schema.memberships).where(eq(schema.memberships.id, renewed.membershipId!)).get()!;
    db.insert(schema.memberships).values({ ...next, id: id('msh'), state: 'pending_payment', startedOn: addDays(today(), 4), endsOn: addDays(today(), 34), previousMembershipId: next.id }).run();
    const indSoon = member({ branchId: IND, firstName: 'IndSoon' });
    endMembership(indSoon.membershipId!, addDays(today(), 5));

    const seven = await json<RenewalsView>(await get(owner, '/v1/admin/renewals?within=7'));
    const row = seven.items.find((i) => i.memberId === soon.memberId);
    expect(row).toMatchObject({ daysLeft: 5, membershipId: soon.membershipId });
    expect(typeof row!.risk.score).toBe('number');
    expect(Array.isArray(row!.risk.reasons)).toBe(true);
    expect(typeof row!.duesMinor).toBe('number');
    expect(seven.items.some((i) => i.memberId === later.memberId)).toBe(false);
    expect(seven.items.some((i) => i.memberId === renewed.memberId)).toBe(false);
    expect(seven.items.some((i) => i.memberId === indSoon.memberId)).toBe(true);

    const thirty = await json<RenewalsView>(await get(owner, '/v1/admin/renewals?within=30'));
    expect(thirty.items.some((i) => i.memberId === later.memberId)).toBe(true);

    const managerView = await json<RenewalsView>(await get(manager, '/v1/admin/renewals?within=7'));
    expect(managerView.items.some((i) => i.memberId === indSoon.memberId)).toBe(false);
    expect((await get(owner, '/v1/admin/renewals?within=9')).status).toBe(422);
    expect((await get(trainer, '/v1/admin/renewals?within=7')).status).toBe(403);
    expect((await json<RenewalsView>(await get(reefOwner, '/v1/admin/renewals?within=30'))).items.some((i) => i.memberId === soon.memberId)).toBe(false);
  });

  it('logs a contact, audited, and shows it as the last contact', async () => {
    const m = member({ firstName: 'Called' });
    endMembership(m.membershipId!, addDays(today(), 2));
    const logged = await post(reception, `/v1/admin/renewals/${m.memberId}/contacts`, { outcome: 'will_renew', note: 'Paying Friday' });
    expect(logged.status).toBe(201);
    expect(audits(m.memberId, 'renewal.contact_logged')).toHaveLength(1);
    const row = (await json<RenewalsView>(await get(reception, '/v1/admin/renewals?within=7'))).items.find((i) => i.memberId === m.memberId);
    expect(row?.lastContact).toMatchObject({ outcome: 'will_renew', note: 'Paying Friday' });
    const history = await json<{ items: Array<{ outcome: string }> }>(await get(reception, `/v1/admin/renewals/${m.memberId}/contacts`));
    expect(history.items.map((c) => c.outcome)).toEqual(['will_renew']);
    expect((await get(reefOwner, `/v1/admin/renewals/${m.memberId}/contacts`)).status).toBe(404);

    expect((await post(reception, `/v1/admin/renewals/${m.memberId}/contacts`, { outcome: 'maybe' })).status).toBe(422);
    expect((await post(reception, `/v1/admin/renewals/${m.memberId}/contacts`, { outcome: 'reached', followUpAt: new Date(now() - DAY).toISOString() })).status).toBe(422);
    expect((await post(trainer, `/v1/admin/renewals/${m.memberId}/contacts`, { outcome: 'reached' })).status).toBe(403);
    expect((await post(reefOwner, `/v1/admin/renewals/${m.memberId}/contacts`, { outcome: 'reached' })).status).toBe(404);
    const ind = member({ branchId: IND, firstName: 'IndCall' });
    expect((await post(reception, `/v1/admin/renewals/${ind.memberId}/contacts`, { outcome: 'reached' })).status).toBe(404);
  });

  it('lists lapsed members, opens one win-back lead per member, and converts it without enrolling anyone', async () => {
    const lapsed = member({ firstName: 'Lapsed' });
    endMembership(lapsed.membershipId!, addDays(today(), -10), 'expired');
    const active = member({ firstName: 'StillHere' });

    const view = await json<LapsedView>(await get(owner, '/v1/admin/renewals/lapsed?days=30'));
    const row = view.items.find((i) => i.memberId === lapsed.memberId);
    expect(row).toMatchObject({ daysSince: 10, winBackLeadId: null });
    expect(view.items.some((i) => i.memberId === active.memberId)).toBe(false);
    expect((await get(owner, '/v1/admin/renewals/lapsed?days=45')).status).toBe(422);

    const first = await post(reception, `/v1/admin/renewals/${lapsed.memberId}/win-back`);
    expect(first.status).toBe(201);
    const opened = await json<WinBackResult>(first);
    createdLeadIds.push(opened.leadId);
    const again = await post(manager, `/v1/admin/renewals/${lapsed.memberId}/win-back`);
    expect(again.status).toBe(200);
    expect(await json<WinBackResult>(again)).toEqual({ leadId: opened.leadId, created: false });
    expect(leadRow(opened.leadId)).toMatchObject({ source: 'win_back', memberId: lapsed.memberId, stage: 'new' });
    expect((await json<LapsedView>(await get(owner, '/v1/admin/renewals/lapsed?days=30'))).items.find((i) => i.memberId === lapsed.memberId)?.winBackLeadId).toBe(opened.leadId);

    expect(await refusal(await post(reception, `/v1/admin/renewals/${active.memberId}/win-back`))).toMatchObject({ status: 409, code: 'MEMBER_STILL_ACTIVE' });
    expect((await post(trainer, `/v1/admin/renewals/${lapsed.memberId}/win-back`)).status).toBe(403);

    const membersBefore = db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, TENANT)).all().length;
    const converted = await post(reception, `/v1/admin/leads/${opened.leadId}/convert`);
    expect(converted.status).toBe(200);
    expect(await json<{ memberId: string; winBack: boolean }>(converted)).toMatchObject({ memberId: lapsed.memberId, winBack: true });
    expect(db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, TENANT)).all().length).toBe(membersBefore);
    expect(leadRow(opened.leadId)).toMatchObject({ stage: 'won', convertedMemberId: lapsed.memberId });
    expect(memberRow(lapsed.memberId).sourceLeadId).toBeNull();
    expect(audits(opened.leadId, 'lead.won_back')).toHaveLength(1);
    expect(await refusal(await post(reception, `/v1/admin/leads/${opened.leadId}/convert`))).toMatchObject({ status: 409, code: 'LEAD_ALREADY_CONVERTED' });
  });

  it('is behind the CRM licence', async () => {
    setCrmLicence('none');
    try {
      for (const path of ['/v1/admin/renewals?within=7', '/v1/admin/renewals/lapsed?days=30', '/v1/admin/referrals']) {
        const response = await get(owner, path);
        expect(response.status).toBe(403);
        expect((await json<{ error: { code: string } }>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      setCrmLicence('active');
    }
  });
});

/* — Referrals ————————————————————————————————————————————————————————————— */

async function referralCode(memberId: string): Promise<string> {
  const response = await post(reception, `/v1/admin/members/${memberId}/referral-code`);
  expect([200, 201]).toContain(response.status);
  return (await json<{ code: string }>(response)).code;
}

const referral = (referralId: string) => db.select().from(schema.referrals).where(eq(schema.referrals.id, referralId)).get()!;
const grants = (referralId: string) =>
  db.select().from(schema.credits).where(and(eq(schema.credits.refType, 'referral'), eq(schema.credits.refId, referralId))).all();

const REWARD = { enabled: true, rewardKind: 'class', rewardUnits: 2, rewardValidDays: 30, requiresApproval: true };

describe('referrals', () => {
  it('gives a member one code, idempotently, shown in the member app', async () => {
    const m = member({ firstName: 'Referrer', withLogin: true });
    const first = await post(reception, `/v1/admin/members/${m.memberId}/referral-code`);
    expect(first.status).toBe(201);
    const { code } = await json<{ code: string }>(first);
    const second = await post(owner, `/v1/admin/members/${m.memberId}/referral-code`);
    expect(second.status).toBe(200);
    expect(await json<{ code: string; created: boolean }>(second)).toMatchObject({ code, created: false });
    expect(audits(m.memberId, 'member.referral_code_created')).toHaveLength(1);

    expect((await post(trainer, `/v1/admin/members/${m.memberId}/referral-code`)).status).toBe(403);
    expect((await post(reefOwner, `/v1/admin/members/${m.memberId}/referral-code`)).status).toBe(404);
    setCrmLicence('none');
    try {
      expect((await post(owner, `/v1/admin/members/${m.memberId}/referral-code`)).status).toBe(403);
    } finally {
      setCrmLicence('active');
    }

    const memberSession = await signIn(m.email!);
    const mine = await get(memberSession, '/v1/member/engagement/referrals');
    expect(mine.status).toBe(200);
    expect((await json<{ code: string }>(mine)).code).toBe(code);
    const detail = await json<{ member: { referralCode: string | null } }>(await get(owner, `/v1/admin/members/${m.memberId}`));
    expect(detail.member.referralCode).toBe(code);
  });

  it('keeps the code a member already shared before S06', async () => {
    const m = member({ firstName: 'Legacy' });
    const template = db.select().from(schema.referrals).where(eq(schema.referrals.tenantId, TENANT)).get()!;
    const legacyCode = `LEGACY-${Date.now().toString(36).toUpperCase()}`;
    const rowId = id('ref');
    db.insert(schema.referrals)
      .values({ ...template, id: rowId, memberId: m.memberId, code: legacyCode, inviteeContact: `${rowId}@example.com`, leadId: null, referredMemberId: null, createdAt: now() })
      .run();
    try {
      expect(await referralCode(m.memberId)).toBe(legacyCode);
    } finally {
      db.delete(schema.referrals).where(eq(schema.referrals.id, rowId)).run();
    }
  });

  it('records a pending referral from the desk and the website, flags self-referral and converts with the lead', async () => {
    const referrer = member({ firstName: 'Amara' });
    const referrerPhone = phone();
    db.update(schema.members).set({ phone: referrerPhone, phoneNormalized: referrerPhone }).where(eq(schema.members.id, referrer.memberId)).run();
    const code = await referralCode(referrer.memberId);

    const desk = await newLead(reception, { referralCode: ` ${code.toLowerCase()} `, source: 'referral' });
    expect(desk.referralId).toBeTruthy();
    expect(referral(desk.referralId!)).toMatchObject({ state: 'pending', memberId: referrer.memberId, leadId: desk.id, suspiciousReason: null });
    expect(audits(desk.referralId!, 'referral.recorded')).toHaveLength(1);

    const unknown = await newLead(reception, { referralCode: 'NOPE-0000' });
    expect(unknown.referralId).toBeNull();

    const self = await newLead(reception, { referralCode: code, phone: referrerPhone });
    expect(referral(self.referralId!).suspiciousReason).toMatch(/same phone or email/);

    const webPhone = phone();
    const web = await app.request('/v1/public/shark/trial-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'user-agent': 'S06 test browser' },
      body: JSON.stringify({
        name: 'Web Friend',
        phone: webPhone,
        branchId: KOR,
        preferredTime: 'evening',
        consent: { processing: true, marketing: false, noticeVersion: 'web-2026-11' },
        utm: {},
        referralCode: code,
        formStartedAt: Date.now() - 30_000,
      }),
    });
    expect(web.status).toBe(202);
    const webLead = db.select().from(schema.leads).where(eq(schema.leads.phoneNormalized, webPhone.slice(-10))).get()!;
    createdLeadIds.push(webLead.id);
    const webReferral = db.select().from(schema.referrals).where(eq(schema.referrals.leadId, webLead.id)).get()!;
    expect(webReferral).toMatchObject({ state: 'pending', memberId: referrer.memberId });
    expect(webReferral.deviceFingerprint).toBeTruthy();

    const converted = await json<{ memberId: string }>(await post(reception, `/v1/admin/leads/${desk.id}/convert`));
    createdMemberIds.push(converted.memberId);
    expect(referral(desk.referralId!)).toMatchObject({ state: 'converted', referredMemberId: converted.memberId });

    const list = await json<ReferralsView>(await get(manager, '/v1/admin/referrals'));
    expect(list.items.find((r) => r.id === desk.referralId)?.state).toBe('converted');
    expect(list.canApprove).toBe(true);
    expect((await json<ReferralsView>(await get(reception, '/v1/admin/referrals'))).canApprove).toBe(false);
    expect((await get(trainer, '/v1/admin/referrals')).status).toBe(403);
    expect((await json<ReferralsView>(await get(reefOwner, '/v1/admin/referrals'))).items.some((r) => r.id === desk.referralId)).toBe(false);
  });

  it('issues a reward only by the owner rule and approval, once, as credits; refuses self-referral, unconverted and rejected', async () => {
    const referrer = member({ firstName: 'Bhavna' });
    const code = await referralCode(referrer.memberId);
    const lead = await newLead(reception, { referralCode: code });
    const converted = await json<{ memberId: string }>(await post(reception, `/v1/admin/leads/${lead.id}/convert`));
    createdMemberIds.push(converted.memberId);
    const referralId = lead.referralId!;

    // The rule is off by default: nothing to issue.
    const settings = await json<{ enabled: boolean; rewardKind: string | null; configured: boolean }>(await get(reception, '/v1/admin/referrals/settings'));
    expect(settings).toMatchObject({ enabled: false, rewardKind: null, configured: false });
    expect(await refusal(await post(owner, `/v1/admin/referrals/${referralId}/approve`))).toMatchObject({ status: 412, code: 'REFERRAL_REWARD_NOT_CONFIGURED' });
    expect((await post(reception, `/v1/admin/referrals/${referralId}/approve`)).status).toBe(403);
    expect((await send(manager, 'PUT', '/v1/admin/referrals/settings', REWARD)).status).toBe(403);
    expect((await send(owner, 'PUT', '/v1/admin/referrals/settings', { ...REWARD, rewardUnits: 0 })).status).toBe(422);

    expect((await send(owner, 'PUT', '/v1/admin/referrals/settings', REWARD)).status).toBe(200);
    expect(grants(referralId)).toHaveLength(0);
    expect((await post(reefOwner, `/v1/admin/referrals/${referralId}/approve`)).status).toBe(404);

    const [a, b] = await Promise.all([post(manager, `/v1/admin/referrals/${referralId}/approve`), post(owner, `/v1/admin/referrals/${referralId}/approve`)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const issued = grants(referralId);
    expect(issued).toHaveLength(1);
    expect(issued[0]).toMatchObject({ memberId: referrer.memberId, kind: 'class', delta: 2 });
    expect(referral(referralId)).toMatchObject({ state: 'approved', rewardUnits: 2, rewardCreditId: issued[0]!.id });
    expect(audits(referralId, 'referral.approved')).toHaveLength(1);
    expect((await json<{ alreadyApproved: boolean }>(await post(owner, `/v1/admin/referrals/${referralId}/approve`))).alreadyApproved).toBe(true);
    expect(grants(referralId)).toHaveLength(1);
    expect(await refusal(await post(owner, `/v1/admin/referrals/${referralId}/reject`, { reason: 'Changed my mind' }))).toMatchObject({ status: 409, code: 'REFERRAL_ALREADY_REWARDED' });

    // Not converted yet.
    const pending = await newLead(reception, { referralCode: code });
    expect(await refusal(await post(owner, `/v1/admin/referrals/${pending.referralId}/approve`))).toMatchObject({ status: 409, code: 'REFERRAL_NOT_CONVERTED' });
    expect((await post(owner, `/v1/admin/referrals/${pending.referralId}/reject`, { reason: 'x' })).status).toBe(422);
    const rejected = await post(owner, `/v1/admin/referrals/${pending.referralId}/reject`, { reason: 'Friend never came in' });
    expect(rejected.status).toBe(200);
    expect((await json<{ referral: ReferralRow }>(rejected)).referral.state).toBe('rejected');
    expect(await refusal(await post(owner, `/v1/admin/referrals/${pending.referralId}/approve`))).toMatchObject({ status: 409, code: 'REFERRAL_REJECTED' });

    // Self-referral: the lead is the referrer; linking it to them converts it, and the reward is refused.
    const selfPhone = phone();
    db.update(schema.members).set({ phone: selfPhone, phoneNormalized: selfPhone }).where(eq(schema.members.id, referrer.memberId)).run();
    const self = await newLead(reception, { referralCode: code, phone: selfPhone });
    db.update(schema.members).set({ sourceLeadId: null }).where(eq(schema.members.id, referrer.memberId)).run();
    expect((await post(reception, `/v1/admin/leads/${self.id}/link-member`, { memberId: referrer.memberId })).status).toBe(200);
    expect(referral(self.referralId!).state).toBe('converted');
    expect(await refusal(await post(owner, `/v1/admin/referrals/${self.referralId}/approve`))).toMatchObject({ status: 409, code: 'REFERRAL_SELF' });
    expect(grants(self.referralId!)).toHaveLength(0);
  });

  it('issues on conversion when the owner switched approval off, but never for a suspicious referral', async () => {
    expect((await send(owner, 'PUT', '/v1/admin/referrals/settings', { ...REWARD, requiresApproval: false })).status).toBe(200);
    const referrer = member({ firstName: 'Chetan' });
    const code = await referralCode(referrer.memberId);
    const lead = await newLead(reception, { referralCode: code });
    const converted = await json<{ memberId: string }>(await post(reception, `/v1/admin/leads/${lead.id}/convert`));
    createdMemberIds.push(converted.memberId);
    expect(referral(lead.referralId!).state).toBe('approved');
    expect(grants(lead.referralId!)).toHaveLength(1);
    expect(audits(lead.referralId!, 'referral.rewarded_automatically')).toHaveLength(1);

    const flagged = await newLead(reception, { referralCode: code });
    db.update(schema.referrals).set({ suspiciousReason: 'More than two sign-ups from one device' }).where(eq(schema.referrals.id, flagged.referralId!)).run();
    const flaggedMember = await json<{ memberId: string }>(await post(reception, `/v1/admin/leads/${flagged.id}/convert`));
    createdMemberIds.push(flaggedMember.memberId);
    expect(referral(flagged.referralId!).state).toBe('converted');
    expect(grants(flagged.referralId!)).toHaveLength(0);
  });
});
