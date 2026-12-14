import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, MINUTE, now } from '../lib/time.js';
import { testTotp } from './helpers/mfa.js';
import { call, signIn, userIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S06 sales reports: the lead funnel and lead sources, proved against a fixed
   cohort of leads made in March 2019 (no seeded lead is that old), and the CSV
   export with its formula guard. Every row made here is removed in afterAll.
   ========================================================================= */

const SHARK = 'ten_shark';
const RANGE = 'from=2019-03-01&to=2019-03-31';
const leadIds: string[] = [];
let campaignId = '';
let owner: TestSession;
let manager: TestSession;
let trainer: TestSession;
let reefOwner: TestSession;
let licenceRow: typeof schema.tenantModuleLicences.$inferSelect | undefined;

const at = (iso: string) => Date.parse(iso);

interface Fixture {
  key: string;
  branchId: string;
  source: string;
  stage: string;
  createdAt: string;
  campaign?: string;
  utm?: { source: string | null; medium: string | null; campaign: string | null };
  history?: Array<{ to: string; afterDays: number }>;
  updatedAfterDays?: number;
  trialConfirmed?: boolean;
}

/**
 * The cohort. In March 2019 (IST): A, B, C, D, I at Koramangala; E, F, G at
 * Indiranagar. H and J fall outside (J is 1 April in India, 31 March in UTC).
 */
const FIXTURES: Fixture[] = [
  { key: 'A', branchId: 'br_kor', source: 'web_form', stage: 'won', createdAt: '2019-03-02T06:00:00Z', utm: { source: 'google', medium: 'cpc', campaign: 's06t-spring' }, history: [{ to: 'contacted', afterDays: 1 }, { to: 'won', afterDays: 4 }] },
  { key: 'B', branchId: 'br_kor', source: 'web_form', stage: 'won', createdAt: '2019-03-03T06:00:00Z', utm: { source: 'google', medium: 'cpc', campaign: 's06t-spring' }, history: [{ to: 'won', afterDays: 10 }] },
  { key: 'C', branchId: 'br_kor', source: 'walk_in', stage: 'lost', createdAt: '2019-03-04T06:00:00Z', history: [{ to: 'trial_booked', afterDays: 2 }, { to: 'lost', afterDays: 5 }] },
  { key: 'D', branchId: 'br_kor', source: 'web_form', stage: 'qualified', createdAt: '2019-03-05T06:00:00Z', utm: { source: '=HYPERLINK("http://x.invalid")', medium: 'cpc', campaign: 's06t-spring' } },
  { key: 'E', branchId: 'br_ind', source: 'referral', stage: 'new', createdAt: '2019-03-06T06:00:00Z', trialConfirmed: true },
  { key: 'F', branchId: 'br_ind', source: 'call', stage: 'disqualified', createdAt: '2019-03-07T06:00:00Z', campaign: 'S06T-Radio', history: [{ to: 'contacted', afterDays: 1 }, { to: 'disqualified', afterDays: 2 }] },
  { key: 'G', branchId: 'br_ind', source: 'walk_in', stage: 'won', createdAt: '2019-03-10T06:00:00Z', updatedAfterDays: 7 },
  { key: 'H', branchId: 'br_kor', source: 'call', stage: 'won', createdAt: '2019-04-05T06:00:00Z' },
  { key: 'I', branchId: 'br_kor', source: 'call', stage: 'contacted', createdAt: '2019-03-31T18:00:00Z' },
  { key: 'J', branchId: 'br_kor', source: 'call', stage: 'contacted', createdAt: '2019-03-31T19:00:00Z' },
];

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function setReportsLicence(on: boolean) {
  const reports = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'reports')))
    .get();
  if (!on && reports) db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, reports.id)).run();
  if (on && !reports && licenceRow) db.insert(schema.tenantModuleLicences).values(licenceRow).run();
}

beforeAll(async () => {
  [owner, manager, trainer, reefOwner] = await Promise.all([
    signIn('owner@sharkfitness.in', 'shark', true),
    signIn('manager@sharkfitness.in', 'shark', true),
    signIn('rehan@sharkfitness.in', 'shark', true),
    signIn('owner@reefathletic.in', 'reef', true),
  ]);
  licenceRow = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'reports')))
    .get();
  expect(licenceRow, 'Shark is licensed for reports in the seed').toBeTruthy();

  for (const f of FIXTURES) {
    const leadId = id('lead');
    leadIds.push(leadId);
    const created = at(f.createdAt);
    db.insert(schema.leads)
      .values({
        id: leadId,
        tenantId: SHARK,
        branchId: f.branchId,
        name: `SAMPLE S06 report ${f.key}`,
        phone: null,
        email: null,
        phoneNormalized: null,
        emailNormalized: null,
        source: f.source,
        campaign: f.campaign ?? null,
        stage: f.stage,
        tags: [],
        utm: f.utm ? { ...f.utm, term: null, content: null } : null,
        trialConfirmedAt: f.trialConfirmed ? created + DAY : null,
        createdAt: created,
        updatedAt: created + (f.updatedAfterDays ?? 0) * DAY,
      })
      .run();
    for (const move of f.history ?? []) {
      db.insert(schema.leadActivities)
        .values({ id: id('lact'), tenantId: SHARK, leadId, kind: 'stage_change', body: `Moved to ${move.to}`, actorId: null, actorName: 'SAMPLE', fromStage: null, toStage: move.to, at: created + move.afterDays * DAY })
        .run();
    }
  }
  // A campaign record whose code the spring leads carry.
  const template = db.select({ id: schema.messageTemplates.id }).from(schema.messageTemplates).where(eq(schema.messageTemplates.tenantId, SHARK)).get()!;
  campaignId = id('cmp');
  db.insert(schema.campaigns)
    .values({
      id: campaignId,
      tenantId: SHARK,
      name: 'SAMPLE S06 spring',
      code: 's06t-spring',
      channel: 'sms',
      purpose: 'promotional',
      templateId: template.id,
      title: 'SAMPLE',
      audienceKind: 'leads',
      audience: {},
      branchIds: ['br_kor', 'br_ind', 'br_hsr'],
      state: 'sent',
      createdByUserId: userIdFor('owner@sharkfitness.in'),
      createdAt: now(),
      updatedAt: now(),
    })
    .run();
});

afterAll(() => {
  setReportsLicence(true);
  db.delete(schema.leadActivities).where(inArray(schema.leadActivities.leadId, leadIds)).run();
  db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  if (campaignId) db.delete(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).run();
});

interface Totals {
  leads: number;
  open: number;
  trials: number;
  won: number;
  lost: number;
  winRateBp: number | null;
  conversionBp: number | null;
  medianDaysToWon: number | null;
}
interface Funnel {
  meta: { branchIds: string[]; timeZone: string; canExport: boolean };
  totals: Totals;
  funnel: Array<{ stage: string; reached: number; conversionFromPreviousBp: number | null; conversionFromStartBp: number | null }>;
  byStage: Array<{ stage: string; count: number }>;
  byBranch: Array<{ branchId: string; reached: number[] } & Totals>;
}
interface Sources {
  totals: Totals;
  bySource: Array<{ source: string; leads: number; trials: number; won: number; conversionBp: number | null }>;
  byUtm: Array<{ utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; leads: number; won: number }>;
  byCampaign: Array<{ code: string; campaignId: string | null; campaignName: string | null; leads: number; trials: number; won: number; conversionBp: number | null }>;
}

describe('lead funnel', () => {
  it('counts the March cohort by branch-local day, stage reached, win rate and median days to won', async () => {
    const response = await call(owner, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}`);
    expect(response.status).toBe(200);
    const report = await json<Funnel>(response);
    // A, B, C, D, E, F, G, I. H is April; J is 1 April in India.
    expect(report.totals).toEqual({ leads: 8, open: 3, trials: 5, won: 3, lost: 2, winRateBp: 6000, conversionBp: 3750, medianDaysToWon: 7 });
    expect(report.funnel.map((f) => [f.stage, f.reached])).toEqual([
      ['new', 8], ['contacted', 7], ['qualified', 5], ['trial_booked', 4], ['trial_completed', 3], ['won', 3],
    ]);
    expect(report.funnel.map((f) => f.conversionFromPreviousBp)).toEqual([null, 8750, 7143, 8000, 7500, 10000]);
    expect(report.funnel.at(-1)!.conversionFromStartBp).toBe(3750);
    const stage = Object.fromEntries(report.byStage.map((s) => [s.stage, s.count]));
    expect(stage).toMatchObject({ won: 3, lost: 1, disqualified: 1, qualified: 1, new: 1, contacted: 1, trial_booked: 0 });

    const kor = report.byBranch.find((b) => b.branchId === 'br_kor')!;
    expect({ leads: kor.leads, won: kor.won, lost: kor.lost, winRateBp: kor.winRateBp, medianDaysToWon: kor.medianDaysToWon }).toEqual({ leads: 5, won: 2, lost: 1, winRateBp: 6667, medianDaysToWon: 7 });
    expect(kor.reached).toEqual([5, 5, 4, 3, 2, 2]);
    const ind = report.byBranch.find((b) => b.branchId === 'br_ind')!;
    expect({ leads: ind.leads, won: ind.won, lost: ind.lost, winRateBp: ind.winRateBp, medianDaysToWon: ind.medianDaysToWon, trials: ind.trials }).toEqual({ leads: 3, won: 1, lost: 1, winRateBp: 5000, medianDaysToWon: 7, trials: 2 });
    const hsr = report.byBranch.find((b) => b.branchId === 'br_hsr')!;
    expect(hsr.leads).toBe(0);
    expect(hsr.winRateBp).toBeNull();
    expect(hsr.medianDaysToWon).toBeNull();
  });

  it('narrows to one branch and answers an empty range with nulls, not zeros', async () => {
    const one = await json<Funnel>(await call(owner, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}&branchId=br_ind`));
    expect(one.meta.branchIds).toEqual(['br_ind']);
    expect(one.totals.leads).toBe(3);
    const empty = await json<Funnel>(await call(owner, 'GET', '/v1/admin/reports/leads/funnel?from=2019-01-01&to=2019-01-31'));
    expect(empty.totals).toEqual({ leads: 0, open: 0, trials: 0, won: 0, lost: 0, winRateBp: null, conversionBp: null, medianDaysToWon: null });
    expect(empty.funnel.every((f) => f.reached === 0 && f.conversionFromStartBp === null)).toBe(true);
  });

  it('refuses a range that ends before it starts', async () => {
    expect((await call(owner, 'GET', '/v1/admin/reports/leads/funnel?from=2019-03-31&to=2019-03-01')).status).toBe(422);
  });
});

describe('lead sources', () => {
  it('groups by source, by UTM triple and by campaign code, joined to the campaign record', async () => {
    const response = await call(owner, 'GET', `/v1/admin/reports/leads/sources?${RANGE}`);
    expect(response.status).toBe(200);
    const report = await json<Sources>(response);
    expect(report.bySource.map((s) => [s.source, s.leads, s.trials, s.won, s.conversionBp])).toEqual([
      ['web_form', 3, 2, 2, 6667],
      ['call', 2, 0, 0, 0],
      ['walk_in', 2, 2, 1, 5000],
      ['referral', 1, 1, 0, 0],
    ]);
    expect(report.byUtm.map((u) => [u.utmSource, u.utmMedium, u.utmCampaign, u.leads, u.won])).toEqual([
      ['google', 'cpc', 's06t-spring', 2, 2],
      ['=HYPERLINK("http://x.invalid")', 'cpc', 's06t-spring', 1, 0],
    ]);
    expect(report.byCampaign).toEqual([
      { code: 's06t-spring', campaignId, campaignName: 'SAMPLE S06 spring', leads: 3, trials: 2, won: 2, conversionBp: 6667 },
      // The lead said "S06T-Radio": codes are compared in lower case. No record carries it.
      { code: 's06t-radio', campaignId: null, campaignName: null, leads: 1, trials: 0, won: 0, conversionBp: 0 },
    ]);
  });
});

describe('scope, permission and licence', () => {
  it('shows a branch manager their own branch only, and refuses another branch', async () => {
    const mine = await json<Funnel>(await call(manager, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}`));
    expect(mine.meta.branchIds).toEqual(['br_kor']);
    expect(mine.totals.leads).toBe(5);
    const other = await call(manager, 'GET', `/v1/admin/reports/leads/sources?${RANGE}&branchId=br_ind`);
    expect([403, 404]).toContain(other.status);
  });

  it('shows another gym none of these leads', async () => {
    const reef = await json<Funnel>(await call(reefOwner, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}`));
    expect(reef.totals.leads).toBe(0);
    const reefSources = await call(reefOwner, 'GET', `/v1/admin/reports/leads/sources?${RANGE}`);
    const text = await reefSources.text();
    expect(text).not.toContain('s06t-spring');
    expect(text).not.toContain('HYPERLINK');
    const named = await call(reefOwner, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}&branchId=br_kor`);
    expect([403, 404]).toContain(named.status);
  });

  it('refuses a role without report.view', async () => {
    const response = await call(trainer, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}`);
    expect(response.status).toBe(403);
    expect((await call(trainer, 'POST', '/v1/admin/reports/leads/export', { kind: 'funnel', from: '2019-03-01', to: '2019-03-31' })).status).toBe(403);
  });

  it('refuses everything when the gym is not licensed for reports', async () => {
    setReportsLicence(false);
    try {
      for (const path of [`/v1/admin/reports/leads/funnel?${RANGE}`, `/v1/admin/reports/leads/sources?${RANGE}`]) {
        const response = await call(owner, 'GET', path);
        expect(response.status).toBe(403);
        expect((await json<{ error: { code: string } }>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      setReportsLicence(true);
    }
    expect((await call(owner, 'GET', `/v1/admin/reports/leads/funnel?${RANGE}`)).status).toBe(200);
  });
});

describe('CSV export', () => {
  it('needs a fresh sign-in, is audited, and defuses a formula in a UTM value', async () => {
    const ownerId = userIdFor('owner@sharkfitness.in');
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 10 * MINUTE }).where(eq(schema.sessions.userId, ownerId)).run();
    const stale = await call(owner, 'POST', '/v1/admin/reports/leads/export', { kind: 'sources', from: '2019-03-01', to: '2019-03-31' });
    expect(stale.status).toBe(401);
    expect((await json<{ error: { code: string } }>(stale)).error.code).toBe('STEP_UP_REQUIRED');
    expect((await call(owner, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(ownerId) })).status).toBe(200);

    const response = await call(owner, 'POST', '/v1/admin/reports/leads/export', { kind: 'sources', from: '2019-03-01', to: '2019-03-31' });
    expect(response.status).toBe(200);
    const body = await json<{ filename: string; rows: number; csv: string }>(response);
    expect(body.filename).toBe('shark-leads-sources-2019-03-01-to-2019-03-31.csv');
    const lines = body.csv.trim().split('\n');
    expect(lines[0]).toBe('dimension,source,utm_source,utm_medium,utm_campaign,campaign_code,campaign_name,leads,trials,won,conversion_bp');
    expect(lines).toContain('source,web_form,,,,,,3,2,2,6667');
    // The website's UTM value starts with "=": it is quoted so a spreadsheet shows it as text.
    expect(body.csv).toContain(`utm,,"'=HYPERLINK(""http://x.invalid"")",cpc,s06t-spring,,,1,0,0,0`);
    expect(lines.some((line) => /(^|,)=/.test(line))).toBe(false);
    expect(lines).toContain('campaign,,,,,s06t-spring,SAMPLE S06 spring,3,2,2,6667');

    const funnel = await json<{ csv: string }>(await call(owner, 'POST', '/v1/admin/reports/leads/export', { kind: 'funnel', from: '2019-03-01', to: '2019-03-31' }));
    expect(funnel.csv.split('\n')[1]).toBe('All branches in scope,8,5,3,2,3,6000,3750,7,8,7,5,4,3,3');

    const audits = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.tenantId, SHARK), eq(schema.auditLog.action, 'report.export'), inArray(schema.auditLog.entityId, ['leads_sources', 'leads_funnel'])))
      .all();
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses an unknown export kind and extra fields', async () => {
    expect((await call(owner, 'POST', '/v1/admin/reports/leads/export', { kind: 'members', from: '2019-03-01', to: '2019-03-31' })).status).toBe(422);
    expect((await call(owner, 'POST', '/v1/admin/reports/leads/export', { kind: 'funnel', from: '2019-03-01', to: '2019-03-31', columns: ['phone'] })).status).toBe(422);
  });
});
