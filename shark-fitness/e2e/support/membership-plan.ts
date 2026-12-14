import { expect, request, type TestInfo } from '@playwright/test';
import { clientAddress } from './fixtures';
import type { ApiSession } from './api';

/**
 * S04 membership rules (pauses, transfers, plan changes) are the gym owner's
 * choices and every one starts off, and a member's terms are frozen when they
 * buy. So a spec that exercises them sets up its own SAMPLE plan with the
 * rules switched on, and a new member who buys it, through the owner's API.
 * Names, emails and phones carry the project, the retry and a stamp, so the
 * two projects of a pair and a retried test never meet each other's data.
 */

export interface SamplePlanRules {
  freeze?: { maxDaysPerTerm: number; minDaysPerFreeze: number };
  branchTransfer?: { maxPerTerm: number; minGapDays: number; feeMinor: number };
}

export interface SampleMember {
  memberId: string;
  name: string;
  email: string;
  password: string;
}

/** A label unique to this test run: project, retry and a stamp. */
export function runLabel(testInfo: TestInfo): string {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  return `${testInfo.project.name}-r${testInfo.retry}-${stamp}`.replace(/[^a-z0-9-]/gi, '').toLowerCase();
}

/** Creates and publishes a SAMPLE monthly membership sold at every branch, with the given rules on. */
export async function samplePlan(owner: ApiSession, label: string, rules: SamplePlanRules): Promise<{ id: string; name: string }> {
  const name = `SAMPLE S04 ${label}`;
  const created = await owner.send<{ id: string }>('POST', '/v1/admin/billing/products', {
    kind: 'membership',
    name,
    description: 'SAMPLE plan created by an end-to-end spec.',
    priceMinor: 100000,
    cadence: 'monthly',
    durationDays: 30,
    access: {
      allBranches: true,
      branchIds: [],
      windowStartMin: null,
      windowEndMin: null,
      visitsPerWeek: null,
      guestPassesPerMonth: 0,
      classPriorityTier: 1,
      bookingWindowHours: 24,
    },
    freeze: rules.freeze
      ? { allowed: true, maxDaysPerTerm: rules.freeze.maxDaysPerTerm, minDaysPerFreeze: rules.freeze.minDaysPerFreeze, extendsExpiry: true, feeMinor: 0 }
      : { allowed: false, maxDaysPerTerm: 0, minDaysPerFreeze: 1, extendsExpiry: true, feeMinor: 0 },
    cancellation: { noticeDays: 0, commitmentMonths: 0, earlyExitFeeMinor: 0, refundable: false, description: 'SAMPLE: non-refundable.' },
    transfer: {
      branch: rules.branchTransfer ? { allowed: true, ...rules.branchTransfer } : { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 },
      person: { allowed: false, feeMinor: 0 },
    },
    planChange: { upgradeAllowed: false, downgradeAllowed: false },
  });
  expect(created.status, `create ${name}`).toBe(201);
  const published = await owner.send('PATCH', `/v1/admin/billing/products/${created.body.id}`, { status: 'active' });
  expect(published.status, `publish ${name}`).toBe(200);
  return { id: created.body.id, name };
}

/**
 * A new member at `branchId` on the plan, paid in cash so the membership is
 * active, and with an app password set through the activation link the desk
 * would send.
 */
export async function memberOnPlan(owner: ApiSession, baseURL: string, productId: string, label: string, branchId = 'br_kor'): Promise<SampleMember> {
  const email = `s04-${label}@example.com`;
  const name = `Sample Member ${label.slice(-6)}`;
  const phone = `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
  const added = await owner.send<{ member: { id: string }; membership: { invoiceId: string; totalMinor: number; activated: boolean } }>(
    'POST',
    '/v1/admin/members/quick-add',
    { name, phone, email, branchId, productId },
    { 'idempotency-key': `e2e-s04-add-${label}` },
  );
  expect(added.status, `quick add ${email}`).toBe(201);
  const { member, membership } = added.body;

  if (!membership.activated) {
    const paid = await owner.send('POST', `/v1/admin/billing/invoices/${membership.invoiceId}/payments`, {
      method: 'cash',
      amountMinor: membership.totalMinor,
      idempotencyKey: `e2e-s04-cash-${label}`,
      note: 'SAMPLE: paid at the desk by an end-to-end spec.',
    });
    expect(paid.status, `cash payment for ${email}`).toBe(200);
  }

  const issued = await owner.send<{ activationId: string; token: string }>('POST', '/v1/auth/activation/issue', { memberId: member.id });
  expect(issued.status, `activation for ${email}`).toBe(200);
  const password = `Sample-${label}-pw`;
  // Redeeming signs the browser-less client in as the member: its own cookie jar and address.
  const device = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL, 'x-forwarded-for': clientAddress(`activation:${label}`) } });
  const redeemed = await device.post('/v1/auth/activation/redeem', { data: { activationId: issued.body.activationId, token: issued.body.token, password } });
  expect(redeemed.status(), `redeem activation for ${email}`).toBe(200);
  await device.dispose();
  return { memberId: member.id, name, email, password };
}
