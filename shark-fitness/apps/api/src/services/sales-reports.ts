import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import {
  LEAD_FUNNEL_STAGES,
  daysInPeriod,
  furthestFunnelIndex,
  median,
  normaliseCampaignCode,
  rateBp,
  toCsv,
  type LeadFunnelStage,
} from '@shark/domain';
import { LeadStage } from '@shark/contracts';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { DAY, localDayRange, now } from '../lib/time.js';
import { branchNames, scopeFor, validateRange, zoneFor, type ReportRange } from './reports.js';

/**
 * Sales reports (S06): the lead funnel and where leads come from.
 *
 * **The cohort is the leads created in the range** (branch-local dates, as
 * every report), followed to where they stand now. "Of the 40 enquiries in
 * March, 9 joined" is the question an owner asks; counting March's joins
 * against March's enquiries mixes two groups of people.
 *
 * **Reaching a stage** means being at it or beyond it at any time: a lead that
 * went from nurture straight to a booked trial passed "qualified" on the way.
 * History comes from the lead's stage-change activity, plus its current stage
 * (a seeded or imported lead may have no history). Stage-to-stage conversion is
 * reached(stage) / reached(previous stage).
 *
 * **Win rate** is won / closed (won + lost + disqualified); open leads are not
 * failures yet. **Conversion** is won / all leads in the cohort. Rates are basis
 * points (`rateBp`), null when the denominator is zero. **Days to won** runs
 * from the lead's creation to the stage change that made it won (its last
 * update when the history has none), median, in whole and half days.
 *
 * **A trial** is a lead that reached `trial_booked`, or whose website trial
 * request was confirmed by staff. A request nobody confirmed is not a trial.
 *
 * Only counts leave this module: no names, phones or addresses.
 */

export interface SalesMeta {
  period: { from: string; to: string; days: number; label: string };
  timeZone: string;
  branchIds: string[];
  scopeNote: string;
  computedAt: string;
  canExport: boolean;
}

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

export interface FunnelReport {
  meta: SalesMeta;
  totals: Totals;
  funnel: Array<{ stage: LeadFunnelStage; reached: number; conversionFromPreviousBp: number | null; conversionFromStartBp: number | null }>;
  byStage: Array<{ stage: string; count: number }>;
  /** Each branch's totals, and how many of its leads reached each funnel stage (in LEAD_FUNNEL_STAGES order). */
  byBranch: Array<{ branchId: string; branchName: string; reached: number[] } & Totals>;
}

interface SourceRow {
  leads: number;
  trials: number;
  won: number;
  conversionBp: number | null;
}

export interface SourcesReport {
  meta: SalesMeta;
  totals: Totals;
  bySource: Array<{ source: string } & SourceRow>;
  byUtm: Array<{ utmSource: string | null; utmMedium: string | null; utmCampaign: string | null } & SourceRow>;
  byCampaign: Array<{ code: string; campaignId: string | null; campaignName: string | null } & SourceRow>;
}

export interface CohortLead {
  id: string;
  branchId: string;
  source: string;
  stage: string;
  campaign: string | null;
  utm: { source: string | null; medium: string | null; campaign: string | null } | null;
  furthest: number;
  trial: boolean;
  wonAt: number | null;
  createdAt: number;
}

const CLOSED_LOST = new Set(['lost', 'disqualified']);
const TRIAL_INDEX = LEAD_FUNNEL_STAGES.indexOf('trial_booked');

/**
 * The leads created in [from, to) at these branches, each with how far it got.
 * No permission check: callers scope and authorise (the sales reports here,
 * owner analytics in S10, which runs it once per time zone).
 */
export function leadCohortAt(tenantId: string, branchIds: string[], window: { from: number; to: number }): CohortLead[] {
  const rows = branchIds.length
    ? db
        .select()
        .from(schema.leads)
        .where(
          and(
            eq(schema.leads.tenantId, tenantId),
            inArray(schema.leads.branchId, branchIds),
            gte(schema.leads.createdAt, window.from),
            lt(schema.leads.createdAt, window.to),
          ),
        )
        .all()
    : [];
  const history = new Map<string, Array<{ to: string; at: number }>>();
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 500) {
    for (const a of db
      .select({ leadId: schema.leadActivities.leadId, toStage: schema.leadActivities.toStage, at: schema.leadActivities.at })
      .from(schema.leadActivities)
      .where(and(eq(schema.leadActivities.tenantId, tenantId), inArray(schema.leadActivities.leadId, ids.slice(i, i + 500))))
      .all()) {
      if (!a.toStage) continue;
      const list = history.get(a.leadId) ?? [];
      list.push({ to: a.toStage, at: a.at });
      history.set(a.leadId, list);
    }
  }
  return rows.map((lead): CohortLead => {
    const moves = history.get(lead.id) ?? [];
    const furthest = furthestFunnelIndex(['new', lead.stage, ...moves.map((m) => m.to)]);
    const wonMove = moves.filter((m) => m.to === 'won').sort((a, b) => a.at - b.at)[0];
    return {
      id: lead.id,
      branchId: lead.branchId,
      source: lead.source,
      stage: lead.stage,
      campaign: lead.campaign,
      utm: lead.utm ? { source: lead.utm.source, medium: lead.utm.medium, campaign: lead.utm.campaign } : null,
      furthest,
      trial: furthest >= TRIAL_INDEX || lead.trialConfirmedAt !== null,
      wonAt: lead.stage === 'won' ? (wonMove?.at ?? lead.updatedAt) : null,
      createdAt: lead.createdAt,
    };
  });
}

function cohort(ctx: RequestContext, range: ReportRange): { leads: CohortLead[]; meta: SalesMeta } {
  requirePermission(ctx, 'report.view');
  validateRange(range);
  const branchIds = scopeFor(ctx, range.branchId);
  const timeZone = zoneFor(ctx, branchIds);
  const leads = leadCohortAt(ctx.tenantId, branchIds, localDayRange(range.from, range.to, timeZone));
  const names = branchNames(ctx.tenantId);
  return {
    leads,
    meta: {
      period: { from: range.from, to: range.to, days: daysInPeriod(range.from, range.to), label: `${range.from} to ${range.to}` },
      timeZone,
      branchIds,
      scopeNote: branchIds.length === 1 ? `${names.get(branchIds[0]!) ?? 'This branch'} only.` : `All ${branchIds.length} branches you can see.`,
      computedAt: new Date(now()).toISOString(),
      canExport: ctx.permissions.includes('report.export'),
    },
  };
}

function totalsOf(leads: CohortLead[]): Totals {
  const won = leads.filter((l) => l.stage === 'won');
  const lost = leads.filter((l) => CLOSED_LOST.has(l.stage)).length;
  const days = won.map((l) => Math.max(0, (l.wonAt ?? l.createdAt) - l.createdAt) / DAY);
  const mid = median(days);
  return {
    leads: leads.length,
    open: leads.length - won.length - lost,
    trials: leads.filter((l) => l.trial).length,
    won: won.length,
    lost,
    winRateBp: rateBp(won.length, won.length + lost),
    conversionBp: rateBp(won.length, leads.length),
    // Half-day precision: "4.5 days" is useful, "4.4791 days" is noise.
    medianDaysToWon: mid === null ? null : Math.round(mid * 2) / 2,
  };
}

function sourceRow(leads: CohortLead[]): SourceRow {
  const won = leads.filter((l) => l.stage === 'won').length;
  return { leads: leads.length, trials: leads.filter((l) => l.trial).length, won, conversionBp: rateBp(won, leads.length) };
}

function groupBy<K>(leads: CohortLead[], keyOf: (lead: CohortLead) => K | null, keyString: (key: K) => string): Array<{ key: K; leads: CohortLead[] }> {
  const groups = new Map<string, { key: K; leads: CohortLead[] }>();
  for (const lead of leads) {
    const key = keyOf(lead);
    if (key === null) continue;
    const k = keyString(key);
    const group = groups.get(k) ?? { key, leads: [] };
    group.leads.push(lead);
    groups.set(k, group);
  }
  // Most leads first; ties in a stable order.
  return [...groups.entries()].sort(([ak, a], [bk, b]) => b.leads.length - a.leads.length || ak.localeCompare(bk)).map(([, g]) => g);
}

export function leadFunnelReport(ctx: RequestContext, range: ReportRange): FunnelReport {
  const { leads, meta } = cohort(ctx, range);
  const reachedOf = (group: CohortLead[]) => LEAD_FUNNEL_STAGES.map((_, index) => group.filter((l) => l.furthest >= index).length);
  const reached = reachedOf(leads);
  const names = branchNames(ctx.tenantId);
  return {
    meta,
    totals: totalsOf(leads),
    funnel: LEAD_FUNNEL_STAGES.map((stage, index) => ({
      stage,
      reached: reached[index]!,
      conversionFromPreviousBp: index === 0 ? null : rateBp(reached[index]!, reached[index - 1]!),
      conversionFromStartBp: rateBp(reached[index]!, reached[0]!),
    })),
    byStage: LeadStage.options.map((stage) => ({ stage, count: leads.filter((l) => l.stage === stage).length })),
    byBranch: meta.branchIds.map((branchId) => {
      const mine = leads.filter((l) => l.branchId === branchId);
      return { branchId, branchName: names.get(branchId) ?? branchId, reached: reachedOf(mine), ...totalsOf(mine) };
    }),
  };
}

export function leadSourcesReport(ctx: RequestContext, range: ReportRange): SourcesReport {
  const { leads, meta } = cohort(ctx, range);
  const codeOf = (lead: CohortLead): string | null => {
    const raw = lead.campaign ?? lead.utm?.campaign ?? null;
    return raw && raw.trim() ? normaliseCampaignCode(raw) : null;
  };
  const records = new Map(
    db
      .select({ id: schema.campaigns.id, code: schema.campaigns.code, name: schema.campaigns.name })
      .from(schema.campaigns)
      .where(eq(schema.campaigns.tenantId, ctx.tenantId))
      .all()
      .map((c) => [c.code, c]),
  );
  return {
    meta,
    totals: totalsOf(leads),
    bySource: groupBy(leads, (l) => l.source, (k) => k).map((g) => ({ source: g.key, ...sourceRow(g.leads) })),
    byUtm: groupBy(
      leads,
      (l) => (l.utm && (l.utm.source || l.utm.medium || l.utm.campaign) ? [l.utm.source, l.utm.medium, l.utm.campaign] as const : null),
      (k) => JSON.stringify(k),
    ).map((g) => ({ utmSource: g.key[0], utmMedium: g.key[1], utmCampaign: g.key[2], ...sourceRow(g.leads) })),
    byCampaign: groupBy(leads, codeOf, (k) => k).map((g) => {
      const record = records.get(g.key);
      return { code: g.key, campaignId: record?.id ?? null, campaignName: record?.name ?? null, ...sourceRow(g.leads) };
    }),
  };
}

/* ——— Export ————————————————————————————————————————————————————— */

export type SalesExportKind = 'funnel' | 'sources';

/**
 * The sales reports as CSV, by the same rules as the other report exports
 * (services/reports.ts `exportReport`): `report.export`, the complete set, and
 * an audit row with the filters. Fields go through `toCsv`, which prefixes a
 * leading = + - @ with a quote, because lead sources and UTM values come from
 * the public website and must not run as formulas in a spreadsheet.
 */
export function exportSalesReport(ctx: RequestContext, input: ReportRange & { kind: SalesExportKind }) {
  requirePermission(ctx, 'report.view');
  requirePermission(ctx, 'report.export');
  const range: ReportRange = { from: input.from, to: input.to, branchId: input.branchId };
  let headers: string[];
  let rows: Array<Array<unknown>>;
  let branchIds: string[];
  if (input.kind === 'funnel') {
    const report = leadFunnelReport(ctx, range);
    branchIds = report.meta.branchIds;
    headers = ['scope', 'leads', 'trials', 'won', 'lost', 'open', 'win_rate_bp', 'conversion_bp', 'median_days_to_won', ...LEAD_FUNNEL_STAGES.map((s) => `reached_${s}`)];
    const row = (scope: string, t: Totals, reached: number[]) => [scope, t.leads, t.trials, t.won, t.lost, t.open, t.winRateBp, t.conversionBp, t.medianDaysToWon, ...reached];
    rows = [row('All branches in scope', report.totals, report.funnel.map((f) => f.reached)), ...report.byBranch.map((b) => row(b.branchName, b, b.reached))];
  } else {
    const report = leadSourcesReport(ctx, range);
    branchIds = report.meta.branchIds;
    headers = ['dimension', 'source', 'utm_source', 'utm_medium', 'utm_campaign', 'campaign_code', 'campaign_name', 'leads', 'trials', 'won', 'conversion_bp'];
    rows = [
      ...report.bySource.map((r) => ['source', r.source, null, null, null, null, null, r.leads, r.trials, r.won, r.conversionBp]),
      ...report.byUtm.map((r) => ['utm', null, r.utmSource, r.utmMedium, r.utmCampaign, null, null, r.leads, r.trials, r.won, r.conversionBp]),
      ...report.byCampaign.map((r) => ['campaign', null, null, null, null, r.code, r.campaignName, r.leads, r.trials, r.won, r.conversionBp]),
    ];
  }
  audit(ctx, {
    action: 'report.export',
    entityType: 'report',
    entityId: `leads_${input.kind}`,
    branchId: range.branchId ?? null,
    after: { kind: `leads_${input.kind}`, from: range.from, to: range.to, branchIds, rows: rows.length },
  });
  return {
    filename: `shark-leads-${input.kind}-${range.from}-to-${range.to}.csv`,
    contentType: 'text/csv',
    rows: rows.length,
    csv: toCsv(headers, rows),
  };
}
