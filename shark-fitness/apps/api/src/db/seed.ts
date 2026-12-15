/**
 * Demo tenant seed.
 *
 * Deterministic: the same `pnpm db:reset` always builds the same gym, so a
 * screenshot, a test and a bug report all describe the same data. The shape is
 * deliberately awkward in places — a member in grace with a failed payment, a
 * class that is full, a lead past its SLA, an overdue service — because empty
 * happy-path data hides exactly the states the PRD asks us to build.
 */

import { and, eq, sql } from 'drizzle-orm';
import type { AccessRules, CancellationPolicy, FreezeRules, Product } from '@shark/contracts';
import {
  computeStreak,
  estimate1rm,
  levelFor,
  retentionRisk,
  roundToLoadable,
  sessionVolumeKg,
  totalsFor,
  XP_AWARDS,
  SELLABLE_MODULES,
} from '@shark/domain';
import { db, schema, sqlite } from './client.js';
import { hashPassword, hashToken } from '../lib/crypto.js';
import { id, initialsOf, normalizeEmail, normalizePhone, referralCode, token } from '../lib/ids.js';
import { DAY, HOUR, MINUTE, addDays, daysBetween, isoDate, startOfWeek } from '../lib/time.js';
import { RESPONSE_MINUTES as SUPPORT_RESPONSE_MINUTES } from '../services/support.js';
import { backfillRollups } from '../services/reports.js';
import { FITNESS_SERVICE_CODE, recordTaxDocument } from '../services/tax-invoice.js';
import { EXERCISES } from './seed/exercises.js';
import { makeRandom } from './seed/random.js';
import { setUnscopedPolicy } from './tenant-scope.js';
import { wipeSeedTables } from './seed-tables.js';
import {
  ACHIEVEMENTS_SEED,
  CLASS_TYPES,
  EQUIPMENT_SEED,
  MEDIA_SEED,
  MEMBER_NAMES,
  RETAIL,
  STAFF_SEED,
} from './seed/people.js';

// The seed is the database administrator: it writes every SAMPLE gym (ADR 0006).
setUnscopedPolicy('system', 'seed script');

const rng = makeRandom();
const TZ = 'Asia/Kolkata';
const NOW = Date.now();
const TODAY = isoDate(NOW, TZ);

/** Wipe in reverse dependency order so a reseed is clean. */
function wipe(): void {
  wipeSeedTables(sqlite);
}

console.log('seeding…');
wipe();

/* ============================================================================
   Tenant and branches
   ========================================================================= */

const tenantId = 'ten_shark';

db.insert(schema.tenants)
  .values({
    id: tenantId,
    slug: 'shark',
    legalName: 'Shark Fitness Clubs Private Limited',
    displayName: 'Shark Fitness',
    plan: 'growth',
    locale: 'en-IN',
    currency: 'INR',
    timezone: TZ,
    unitSystem: 'metric',
    status: 'active',
    featureFlags: {
      classes: true,
      community: true,
      challenges: true,
      nutrition: true,
      liveVideo: false,
      whatsapp: false,
      sms: true,
      pos: true,
      adaptiveTraining: true,
    },
    quotas: { smsPerMonth: 2000, videoMinutesPerMonth: 0, aiCallsPerMonth: 500, storageMb: 5000 },
    branding: { accent: '#46c8dd', wordmark: 'SHARK' },
    policy: {
      graceDays: 7,
      photoRetentionDaysAfterWithdrawal: 30,
      graceAllowsEntry: false,
      antiPassbackSeconds: 90,
      quietHoursFrom: '21:00',
      quietHoursTo: '08:00',
      waitlistOfferMinutes: 30,
      waitlistOfferCutoffMinutes: 60,
      holdSeconds: 120,
      /** PF-POS-004. Off by default: a shop that never decided has not
       *  consented to selling stock it does not have. */
      allowNegativeStock: false,
    },
    /* PF-TEN-001. A gym raising invoices has a registration number on them. */
    taxProfile: {
      registrationNumber: '29AABCS1429B1ZQ',
      label: 'GST',
      defaultRateBp: 1800,
      // Catalogue prices are before tax: every invoice adds 18% on top.
      pricesIncludeTax: false,
      invoicePrefix: 'SF',
    },
    dataProcessing: {
      privacyContact: 'privacy@sharkfitness.in',
      retentionDays: 1095,
      consentVersion: '2026-01',
      jurisdiction: 'India — DPDP Act 2023',
    },
    createdAt: NOW - 900 * DAY,
    updatedAt: NOW,
  })
  .run();

const BRANCHES = [
  { id: 'br_kor', name: 'Koramangala Depot', slug: 'koramangala', address: '80 Feet Road, 5th Block', capacity: 120 },
  { id: 'br_ind', name: 'Indiranagar Reef', slug: 'indiranagar', address: '12th Main, HAL 2nd Stage', capacity: 90 },
  { id: 'br_hsr', name: 'HSR Trench', slug: 'hsr', address: '27th Main, Sector 2', capacity: 75 },
];

/* Every module licensed and open-ended (S03): the demo gym shows the whole
   product. One SAMPLE region holds all three branches so region scoping has
   something to act on. */
for (const module of SELLABLE_MODULES) {
  db.insert(schema.tenantModuleLicences)
    .values({ id: `lic_${tenantId}_${module}`, tenantId, module, status: 'active', trialEndsAt: null, expiresAt: null, createdAt: NOW - 900 * DAY, updatedAt: NOW })
    .run();
}
db.insert(schema.regions)
  .values({ id: 'reg_blr', tenantId, name: 'Bengaluru (SAMPLE)', deletedAt: null, createdAt: NOW - 900 * DAY, updatedAt: NOW })
  .run();

for (const b of BRANCHES) {
  db.insert(schema.branches)
    .values({
      id: b.id,
      tenantId,
      regionId: 'reg_blr',
      name: b.name,
      slug: b.slug,
      addressLine: b.address,
      city: 'Bengaluru',
      timezone: TZ,
      capacity: b.capacity,
      opensMinutes: 5 * 60,
      closesMinutes: 23 * 60,
      state: 'active',
      amenities: ['Showers', 'Lockers', 'Parking', 'Cafe', b.id === 'br_ind' ? 'Pool' : 'Sauna'],
      holidays: ['2026-08-15', '2026-10-02'],
      phone: '+91 80 4000 1000',
      email: `${b.slug}@sharkfitness.in`,
      /* Real gyms do not keep one set of hours all week. Weekends open later
         and shut earlier, and the door reads these rather than the typical-day
         pair above (PF-TEN-002). Kept wider than any seeded class or check-in
         so the demo shows per-day hours without denying anybody at the door. */
      hours: {
        mon: { open: 5 * 60, close: 23 * 60, closed: false },
        tue: { open: 5 * 60, close: 23 * 60, closed: false },
        wed: { open: 5 * 60, close: 23 * 60, closed: false },
        thu: { open: 5 * 60, close: 23 * 60, closed: false },
        fri: { open: 5 * 60, close: 23 * 60, closed: false },
        sat: { open: 6 * 60, close: 22 * 60, closed: false },
        sun: { open: 6 * 60, close: 22 * 60, closed: false },
      },
      /* One override, so the console's inheritance indicator has something
         true to show: HSR is a small floor with a single turnstile, and a
         90-second anti-passback window queues people out of the door. */
      policy: b.id === 'br_hsr' ? { antiPassbackSeconds: 30 } : {},
      stateChangedAt: NOW - 900 * DAY,
      stateNote: 'Opened',
      createdAt: NOW - 900 * DAY,
      updatedAt: NOW,
    })
    .run();
}

/* ============================================================================
   Staff
   ========================================================================= */

const staffByEmail = new Map<string, { userId: string; staffId: string; name: string }>();

for (const s of STAFF_SEED) {
  const userId = id('usr');
  const staffId = id('stf');
  db.insert(schema.users)
    .values({
      id: userId,
      tenantId,
      email: s.email,
      phone: `+91 98${rng.int(10000000, 99999999)}`,
      name: s.name,
      initials: initialsOf(s.name),
      role: s.role,
      accountState: 'active',
      // Every demo staff account: shark1234
      passwordHash: hashPassword('shark1234'),
      preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: true },
      lastSeenAt: NOW - rng.int(1, 300) * MINUTE,
      createdAt: NOW - 800 * DAY,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.staff)
    .values({
      id: staffId,
      tenantId,
      userId,
      employmentStatus: 'active',
      branchIds: s.role === 'branch_manager' || s.role === 'reception' ? ['br_kor'] : BRANCHES.map((b) => b.id),
      specialties: [...s.specialties],
      certifications:
        s.role === 'trainer'
          ? [
              { name: 'NASM-CPT', expiresOn: '2027-04-30' },
              { name: 'First aid & CPR', expiresOn: s.name === 'Nikhil Rao' ? '2026-09-15' : '2027-11-02' },
            ]
          : [],
      commissionRules:
        s.role === 'trainer'
          ? [{ kind: 'session', ratePct: 40 }, { kind: 'package', ratePct: 12 }]
          : s.role === 'reception'
            ? [{ kind: 'sale', ratePct: 5 }]
            : [],
      hourlyRateMinor: s.role === 'trainer' ? 90_000 : null,
      joinedOn: addDays(TODAY, -rng.int(200, 800)),
      createdAt: NOW - 800 * DAY,
      updatedAt: NOW,
    })
    .run();

  staffByEmail.set(s.email, { userId, staffId, name: s.name });
}

const coachRehan = staffByEmail.get('rehan@sharkfitness.in')!;
const coachNikhil = staffByEmail.get('nikhil@sharkfitness.in')!;
const coachPriya = staffByEmail.get('priya@sharkfitness.in')!;
const reception = staffByEmail.get('reception@sharkfitness.in')!;
const owner = staffByEmail.get('owner@sharkfitness.in')!;
const branchManager = staffByEmail.get('manager@sharkfitness.in')!;
const TRAINERS = [coachRehan, coachNikhil, coachPriya];

/* S10 franchise (SAMPLE). HSR Trench is shown as a franchise branch so the
   franchise screens and the royalty report have something true to show. The
   franchisee is a SAMPLE name with no GSTIN, and there is deliberately no
   royalty rule: the rate, the fee and the minimum are the owner's figures
   (PRD-v3 §13), so the report says "no royalty rule set" until one is made. */
db.update(schema.branches).set({ ownershipType: 'franchise' }).where(eq(schema.branches.id, 'br_hsr')).run();
db.insert(schema.branchFranchisees)
  .values({
    id: 'frn_sample_hsr',
    tenantId,
    branchId: 'br_hsr',
    legalName: 'SAMPLE Trench Fitness LLP',
    gstin: null,
    contactName: 'SAMPLE franchisee contact',
    contactPhone: null,
    contactEmail: null,
    createdByUserId: owner.userId,
    updatedByUserId: owner.userId,
    createdAt: NOW - 400 * DAY,
    updatedAt: NOW - 400 * DAY,
  })
  .run();

db.insert(schema.commissionRates)
  .values([
    { id: id('cmr'), tenantId, kind: 'session', ratePct: 40, version: 'v2', effectiveFrom: '2026-01-01' },
    { id: id('cmr'), tenantId, kind: 'package', ratePct: 12, version: 'v2', effectiveFrom: '2026-01-01' },
    { id: id('cmr'), tenantId, kind: 'sale', ratePct: 5, version: 'v2', effectiveFrom: '2026-01-01' },
  ])
  .run();

/* ============================================================================
   Catalogue
   ========================================================================= */

const allBranchAccess = (over: Partial<AccessRules> = {}): AccessRules => ({
  allBranches: true,
  branchIds: BRANCHES.map((b) => b.id),
  windowStartMin: null,
  windowEndMin: null,
  visitsPerWeek: null,
  guestPassesPerMonth: 2,
  classPriorityTier: 1,
  bookingWindowHours: 168,
  ...over,
});

const freeze = (over: Partial<FreezeRules> = {}): FreezeRules => ({
  allowed: true,
  maxDaysPerTerm: 30,
  minDaysPerFreeze: 7,
  extendsExpiry: true,
  feeMinor: 0,
  ...over,
});

const cancellation = (over: Partial<CancellationPolicy> = {}): CancellationPolicy => ({
  noticeDays: 30,
  commitmentMonths: 0,
  earlyExitFeeMinor: 0,
  refundable: false,
  description: 'Cancel any time with 30 days notice. The remaining term stays usable.',
  ...over,
});

interface ProductSeed {
  id: string;
  kind: Product['kind'];
  name: string;
  description: string;
  price: number;
  cadence: Product['cadence'];
  durationDays: number | null;
  credits: number | null;
  creditsExpireDays: number | null;
  access: AccessRules;
  freeze: FreezeRules;
  cancellation: CancellationPolicy;
}

const PRODUCTS: ProductSeed[] = [
  {
    id: 'prd_elite_annual',
    kind: 'membership',
    name: 'Elite Annual',
    description: 'Every branch, every class included, priority booking, two guest passes a month.',
    // A year for about eight months of Depot Monthly. The old ₹2,499 sat
    // below a single month, which a gym owner spots on the first screen.
    price: 24_999_00,
    cadence: 'annual',
    durationDays: 365,
    credits: null,
    creditsExpireDays: null,
    access: allBranchAccess({ classPriorityTier: 3, guestPassesPerMonth: 2, bookingWindowHours: 336 }),
    freeze: freeze({ maxDaysPerTerm: 60 }),
    cancellation: cancellation({ commitmentMonths: 12, earlyExitFeeMinor: 500_00 }),
  },
  {
    id: 'prd_monthly',
    kind: 'membership',
    name: 'Depot Monthly',
    description: 'Your home branch, gym floor access, classes charged separately.',
    price: 299_900,
    cadence: 'monthly',
    durationDays: 30,
    credits: null,
    creditsExpireDays: null,
    access: allBranchAccess({ allBranches: false, branchIds: ['br_kor'], classPriorityTier: 1, guestPassesPerMonth: 0 }),
    freeze: freeze({ maxDaysPerTerm: 14 }),
    cancellation: cancellation({ noticeDays: 7 }),
  },
  {
    id: 'prd_offpeak',
    kind: 'membership',
    name: 'Off-Peak Monthly',
    description: 'Weekdays between 10am and 4pm. The quiet floor, at a quiet price.',
    price: 199_900,
    cadence: 'monthly',
    durationDays: 30,
    credits: null,
    creditsExpireDays: null,
    access: allBranchAccess({
      allBranches: false,
      branchIds: ['br_kor', 'br_hsr'],
      windowStartMin: 10 * 60,
      windowEndMin: 16 * 60,
      classPriorityTier: 1,
      guestPassesPerMonth: 0,
    }),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ noticeDays: 7 }),
  },
  {
    id: 'prd_class_10',
    kind: 'class_pack',
    name: 'Class Pack — 10',
    description: 'Ten class credits, good for six months across any branch.',
    price: 599_900,
    cadence: 'one_time',
    durationDays: 180,
    credits: 10,
    creditsExpireDays: 180,
    access: allBranchAccess({ classPriorityTier: 2 }),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ noticeDays: 0, description: 'Unused credits are refundable within 14 days.', refundable: true }),
  },
  {
    id: 'prd_pt_10',
    kind: 'pt_credits',
    name: 'Personal Training — 10 sessions',
    description: 'Ten one-to-one sessions with your assigned coach.',
    // ₹1,200 a session; ₹220 a session read as a typo.
    price: 12_000_00,
    cadence: 'one_time',
    durationDays: 120,
    credits: 10,
    creditsExpireDays: 120,
    access: allBranchAccess(),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ description: 'Unused sessions are refundable, less any already delivered.', refundable: true }),
  },
  {
    id: 'prd_trial',
    kind: 'trial',
    name: '7-Day Trial',
    description: 'A week on the floor, one class included.',
    price: 0,
    cadence: 'one_time',
    durationDays: 7,
    credits: 1,
    creditsExpireDays: 7,
    access: allBranchAccess({ allBranches: false, branchIds: ['br_kor'], guestPassesPerMonth: 0, bookingWindowHours: 48 }),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ noticeDays: 0, description: 'Ends automatically after seven days.' }),
  },
  {
    id: 'prd_daypass',
    kind: 'day_pass',
    name: 'Day Pass',
    description: 'One visit, any branch.',
    price: 79_900,
    cadence: 'one_time',
    durationDays: 1,
    credits: null,
    creditsExpireDays: null,
    access: allBranchAccess({ guestPassesPerMonth: 0, bookingWindowHours: 24 }),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ noticeDays: 0, description: 'Valid on the day of purchase.' }),
  },
  {
    id: 'prd_digital',
    kind: 'digital',
    name: 'Digital Only',
    description: 'Programming, tracking and the on-demand library. No floor access.',
    price: 99_900,
    cadence: 'monthly',
    durationDays: 30,
    credits: null,
    creditsExpireDays: null,
    access: allBranchAccess({ allBranches: false, branchIds: [], guestPassesPerMonth: 0 }),
    freeze: freeze({ allowed: false, maxDaysPerTerm: 0 }),
    cancellation: cancellation({ noticeDays: 0 }),
  },
];

const productRows = new Map<string, Product>();

for (const p of PRODUCTS) {
  const row: Product = {
    id: p.id,
    kind: p.kind,
    name: p.name,
    description: p.description,
    version: 1,
    priceMinor: p.price,
    currency: 'INR',
    taxRateBp: 1800,
    cadence: p.cadence,
    durationDays: p.durationDays,
    credits: p.credits,
    creditsExpireDays: p.creditsExpireDays,
    access: p.access,
    freeze: p.freeze,
    cancellation: p.cancellation,
    eligibility: { minAge: 16, maxAge: null, corporateOnly: false, requiresApproval: false },
    status: 'active',
    branchIds: p.access.branchIds,
  };
  productRows.set(p.id, row);

  db.insert(schema.products)
    .values({
      id: p.id,
      tenantId,
      kind: p.kind,
      name: p.name,
      description: p.description,
      version: 1,
      priceMinor: p.price,
      currency: 'INR',
      taxRateBp: 1800,
      cadence: p.cadence,
      durationDays: p.durationDays,
      credits: p.credits,
      creditsExpireDays: p.creditsExpireDays,
      access: p.access,
      freeze: p.freeze,
      cancellation: p.cancellation,
      eligibility: row.eligibility,
      branchIds: p.access.branchIds,
      status: 'active',
      // Everything a visitor can actually choose is on the website. The free
      // trial is not: the website's own trial request replaces it, and staff
      // assign it after they have spoken to the person.
      isPublic: p.kind !== 'trial',
      createdAt: NOW - 700 * DAY,
      updatedAt: NOW - 40 * DAY,
    })
    .run();
}

/* ============================================================================
   Exercises
   ========================================================================= */

const exerciseIdBySlug = new Map<string, string>();
for (const ex of EXERCISES) exerciseIdBySlug.set(ex.slug, `exr_${ex.slug.replace(/-/g, '_')}`);

for (const ex of EXERCISES) {
  db.insert(schema.exercises)
    .values({
      id: exerciseIdBySlug.get(ex.slug)!,
      tenantId: null,
      slug: ex.slug,
      name: ex.name,
      aliases: ex.aliases,
      equipment: ex.equipment,
      primaryMuscles: ex.primary,
      secondaryMuscles: ex.secondary,
      difficulty: ex.difficulty,
      instructions: ex.instructions,
      cues: ex.cues,
      contraindications: ex.contraindications,
      substitutionIds: ex.subs.map((s) => exerciseIdBySlug.get(s)!).filter(Boolean),
      isUnilateral: ex.isUnilateral,
      usesBarbell: ex.usesBarbell,
      defaultRestSec: ex.restSec,
      loadStepKg: ex.stepKg,
      mediaUrl: null,
      archived: false,
    })
    .run();
}

console.log(`  ${EXERCISES.length} exercises`);

/* ============================================================================
   Members
   ========================================================================= */

interface SeededMember {
  memberId: string;
  userId: string;
  name: string;
  firstName: string;
  branchId: string;
  trainerId: string | null;
  lifecycle: string;
  membershipState: string;
  productId: string;
  joinedOn: string;
  endsOn: string;
  isDemo: boolean;
}

const membersSeeded: SeededMember[] = [];

/** The demo account. Matches the prototype: Aman M · SF-40219. */
const DEMO = {
  first: 'Aman',
  last: 'Mehra',
  memberNo: 'SF-40219',
  email: 'aman@sharkfitness.in',
};

function seedMember(args: {
  firstName: string;
  lastName: string;
  memberNo: string;
  branchId: string;
  productId: string;
  membershipState: string;
  lifecycle: string;
  joinedDaysAgo: number;
  trainerId: string | null;
  email?: string;
  isDemo?: boolean;
}): SeededMember {
  const userId = id('usr');
  const memberId = id('mbr');
  const name = `${args.firstName} ${args.lastName}`;
  const email = args.email ?? `${args.firstName.toLowerCase()}.${args.lastName.toLowerCase()}@example.com`;
  const phone = `+91 9${rng.int(100000000, 899999999)}`;
  const joinedOn = addDays(TODAY, -args.joinedDaysAgo);
  const product = productRows.get(args.productId)!;
  // An entitled member's term has to end in the *future*, so the current period
  // is rolled forward from the join date rather than taken as the first one. A
  // member who joined 420 days ago on an annual plan has renewed since; dating
  // their membership from the first term leaves it `active` with an end date in
  // the past, and every screen that reads the term — the home banner above all
  // — then tells a paying member their membership has ended.
  const durationDays = product.durationDays ?? 365;
  const termsElapsed = Math.floor(Math.max(0, daysBetween(joinedOn, TODAY)) / durationDays) + 1;
  const endsOn =
    args.membershipState === 'grace'
      ? addDays(TODAY, -4)
      : args.membershipState === 'expired'
        ? addDays(TODAY, -40)
        : addDays(joinedOn, durationDays * termsElapsed);

  db.insert(schema.users)
    .values({
      id: userId,
      tenantId,
      email: normalizeEmail(email),
      phone,
      name,
      initials: initialsOf(name),
      role: 'member',
      accountState: 'active',
      passwordHash: args.isDemo ? hashPassword('shark1234') : null,
      preferences: {
        register: 'predator',
        theme: 'dark',
        unitSystem: 'metric',
        haptics: true,
        reducedMotion: false,
      },
      lastSeenAt: NOW - rng.int(5, 4000) * MINUTE,
      createdAt: NOW - args.joinedDaysAgo * DAY,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.members)
    .values({
      id: memberId,
      tenantId,
      userId,
      homeBranchId: args.branchId,
      memberNo: args.memberNo,
      firstName: args.firstName,
      lastName: args.lastName,
      initials: initialsOf(name),
      email: normalizeEmail(email),
      phone,
      phoneNormalized: normalizePhone(phone),
      emailNormalized: normalizeEmail(email),
      dob: `19${rng.int(85, 99)}-${String(rng.int(1, 12)).padStart(2, '0')}-${String(rng.int(1, 28)).padStart(2, '0')}`,
      gender: rng.pick(['female', 'male', 'unspecified']),
      addressLine: `${rng.int(1, 200)}, ${rng.pick(['5th Block', '12th Main', 'Sector 2', '7th Cross'])}, Bengaluru`,
      emergencyContact: { name: 'Emergency contact', phone: `+91 9${rng.int(100000000, 899999999)}`, relationship: rng.pick(['Spouse', 'Parent', 'Sibling', 'Friend']) },
      lifecycle: args.lifecycle,
      tags: rng.chance(0.3) ? [rng.pick(['corporate', 'referred', 'early-bird', 'pt-client'])] : [],
      trainerId: args.trainerId,
      guardianId: null,
      corporateSponsorId: null,
      memberNotes: null,
      staffNotes: rng.chance(0.2) ? 'Prefers a call over a message.' : null,
      riskScore: null,
      riskReasons: null,
      joinedOn,
      lastVisitAt: null,
      mergedIntoId: null,
      version: 1,
      createdAt: NOW - args.joinedDaysAgo * DAY,
      updatedAt: NOW,
    })
    .run();

  if (product.access.allBranches) {
    for (const b of BRANCHES) {
      if (b.id === args.branchId) continue;
      db.insert(schema.memberBranches).values({ memberId, branchId: b.id, tenantId }).run();
    }
  }

  const membershipId = id('msh');
  db.insert(schema.memberships)
    .values({
      id: membershipId,
      tenantId,
      memberId,
      productId: args.productId,
      productName: product.name,
      productSnapshot: product,
      state: args.membershipState,
      startedOn: joinedOn,
      endsOn,
      autoRenew: args.membershipState !== 'grace' && rng.chance(0.8),
      priceMinor: product.priceMinor,
      currency: 'INR',
      freezeDaysUsed: 0,
      freezeStartedOn: null,
      graceEndsOn: args.membershipState === 'grace' ? addDays(TODAY, 3) : null,
      cancelEffectiveOn: null,
      previousMembershipId: null,
      version: 1,
      createdAt: NOW - args.joinedDaysAgo * DAY,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.membershipEvents)
    .values({
      id: id('mev'),
      tenantId,
      membershipId,
      fromState: 'pending_payment',
      toState: 'active',
      reason: 'Payment received',
      actorId: null,
      actorName: 'System',
      source: 'provider',
      effectiveAt: NOW - args.joinedDaysAgo * DAY,
    })
    .run();

  if (args.membershipState === 'grace') {
    db.insert(schema.membershipEvents)
      .values({
        id: id('mev'),
        tenantId,
        membershipId,
        fromState: 'active',
        toState: 'grace',
        reason: 'Renewal payment failed',
        actorId: null,
        actorName: 'System',
        source: 'system',
        effectiveAt: NOW - 4 * DAY,
      })
      .run();
  }

  const seeded: SeededMember = {
    memberId,
    userId,
    name,
    firstName: args.firstName,
    branchId: args.branchId,
    trainerId: args.trainerId,
    lifecycle: args.lifecycle,
    membershipState: args.membershipState,
    productId: args.productId,
    joinedOn,
    endsOn,
    isDemo: args.isDemo ?? false,
  };
  membersSeeded.push(seeded);
  return seeded;
}

const demoMember = seedMember({
  firstName: DEMO.first,
  lastName: DEMO.last,
  memberNo: DEMO.memberNo,
  branchId: 'br_kor',
  productId: 'prd_elite_annual',
  membershipState: 'active',
  lifecycle: 'active',
  joinedDaysAgo: 420,
  trainerId: coachRehan.staffId,
  email: DEMO.email,
  isDemo: true,
});

/** A second demo login that lands on a denial, so the grace/outstanding path
 *  is walkable without editing data by hand. */
const graceMember = seedMember({
  firstName: 'Rohit',
  lastName: 'Bhaskar',
  memberNo: 'SF-40188',
  branchId: 'br_kor',
  productId: 'prd_monthly',
  membershipState: 'grace',
  lifecycle: 'grace',
  joinedDaysAgo: 210,
  trainerId: coachNikhil.staffId,
  email: 'rohit@sharkfitness.in',
  isDemo: true,
});

const STATE_MIX: Array<{ state: string; lifecycle: string; weight: number }> = [
  { state: 'active', lifecycle: 'active', weight: 30 },
  { state: 'active', lifecycle: 'trial', weight: 3 },
  { state: 'frozen', lifecycle: 'frozen', weight: 2 },
  { state: 'grace', lifecycle: 'grace', weight: 2 },
  { state: 'expired', lifecycle: 'expired', weight: 3 },
];

const weighted = STATE_MIX.flatMap((s) => Array<typeof s>(s.weight).fill(s));

/** Whether a member at this branch could hold the plan: it is sold there, or it
 *  has no floor access at all (Digital Only), so the branch does not matter. */
const coversBranch = (productId: string, branchId: string): boolean => {
  const access = productRows.get(productId)!.access;
  return access.allBranches || access.branchIds.length === 0 || access.branchIds.includes(branchId);
};

MEMBER_NAMES.forEach(([first, last], index) => {
  if (last === 'Bhaskar') return; // already seeded as the grace demo
  const mix = weighted[index % weighted.length]!;
  // The trial is sold only at Koramangala. Everyone else holds a plan their own
  // branch sells: picked blind, a third of the members held one their front
  // desk would refuse (Depot Monthly at HSR, say).
  const branchId = mix.lifecycle === 'trial' ? 'br_kor' : rng.pick(['br_kor', 'br_kor', 'br_ind', 'br_hsr']);
  const productId =
    mix.lifecycle === 'trial'
      ? 'prd_trial'
      : rng.pick(['prd_elite_annual', 'prd_monthly', 'prd_monthly', 'prd_offpeak', 'prd_digital'].filter((id) => coversBranch(id, branchId)));
  seedMember({
    firstName: first,
    lastName: last,
    memberNo: `SF-${40220 + index}`,
    branchId,
    productId,
    membershipState: mix.state,
    lifecycle: mix.lifecycle,
    joinedDaysAgo: rng.int(12, 700),
    trainerId: rng.chance(0.45) ? rng.pick(TRAINERS).staffId : null,
  });
});

console.log(`  ${membersSeeded.length} members`);

/* ============================================================================
   Credits
   ========================================================================= */

for (const m of membersSeeded) {
  const product = productRows.get(m.productId)!;
  if (product.credits) {
    db.insert(schema.credits)
      .values({
        id: id('crd'),
        tenantId,
        memberId: m.memberId,
        kind: product.kind === 'pt_credits' ? 'pt' : 'class',
        delta: product.credits,
        reason: `Purchased ${product.name}`,
        refType: 'product',
        refId: product.id,
        expiresOn: addDays(m.joinedOn, product.creditsExpireDays ?? 180),
        createdAt: Date.parse(`${m.joinedOn}T10:00:00Z`),
      })
      .run();
  }
}

// The demo member holds class credits and PT credits, so the booking screen
// can show both the "included" and the "needs a credit" paths.
db.insert(schema.credits)
  .values([
    {
      id: id('crd'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'class',
      delta: 10,
      reason: 'Purchased Class Pack — 10',
      refType: 'product',
      refId: 'prd_class_10',
      expiresOn: addDays(TODAY, 120),
      createdAt: NOW - 60 * DAY,
    },
    {
      id: id('crd'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'class',
      delta: -6,
      reason: 'Class bookings',
      refType: 'bookings',
      refId: null,
      expiresOn: null,
      createdAt: NOW - 20 * DAY,
    },
    {
      id: id('crd'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'pt',
      delta: 10,
      reason: 'Purchased Personal Training — 10 sessions',
      refType: 'product',
      refId: 'prd_pt_10',
      expiresOn: addDays(TODAY, 70),
      createdAt: NOW - 50 * DAY,
    },
    {
      id: id('crd'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'pt',
      delta: -4,
      reason: 'Sessions delivered',
      refType: 'appointments',
      refId: null,
      expiresOn: null,
      createdAt: NOW - 10 * DAY,
    },
  ])
  .run();

/* ============================================================================
   Billing
   ========================================================================= */

let invoiceCounter = 1;

function seedInvoice(args: {
  memberId: string;
  branchId: string;
  productId: string;
  issuedDaysAgo: number;
  paid: boolean;
  failed?: boolean;
}): string {
  const product = productRows.get(args.productId)!;
  const invoiceId = id('inv');
  const number = `SF-2026-${String(invoiceCounter++).padStart(5, '0')}`;
  const issuedOn = addDays(TODAY, -args.issuedDaysAgo);
  const dueOn = addDays(issuedOn, 7);
  const totals = totalsFor([{ quantity: 1, unitMinor: product.priceMinor, taxRateBp: product.taxRateBp }]);

  const state = args.paid ? 'paid' : dueOn < TODAY ? 'overdue' : 'open';

  db.insert(schema.invoices)
    .values({
      id: invoiceId,
      tenantId,
      branchId: args.branchId,
      memberId: args.memberId,
      number,
      state,
      issuedOn,
      dueOn,
      currency: 'INR',
      subtotalMinor: totals.subtotalMinor,
      discountMinor: 0,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      paidMinor: args.paid ? totals.totalMinor : 0,
      refundedMinor: 0,
      voided: false,
      voidReason: null,
      refType: 'membership',
      refId: args.productId,
      createdAt: Date.parse(`${issuedOn}T09:00:00Z`),
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.invoiceLines)
    .values({
      id: id('inl'),
      tenantId,
      invoiceId,
      description: product.name,
      quantity: 1,
      unitMinor: product.priceMinor,
      discountMinor: 0,
      taxRateBp: product.taxRateBp,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      productId: args.productId,
    })
    .run();

  // The GSTIN, branch address and member it was raised under, as a real
  // invoice records them, so the demo prints tax invoices rather than legacy ones.
  recordTaxDocument(tenantId, invoiceId, FITNESS_SERVICE_CODE);

  if (args.paid) {
    db.insert(schema.payments)
      .values({
        id: id('pay'),
        tenantId,
        branchId: args.branchId,
        invoiceId,
        memberId: args.memberId,
        method: rng.pick(['upi', 'card', 'upi', 'cash', 'bank_transfer']),
        state: 'succeeded',
        amountMinor: totals.totalMinor,
        currency: 'INR',
        provider: 'razorpay',
        providerRef: `pay_${token(8)}`,
        idempotencyKey: `seed-${invoiceId}`,
        recordedById: null,
        recordedByName: null,
        failureReason: null,
        note: null,
        createdAt: Date.parse(`${issuedOn}T09:05:00Z`),
        settledAt: Date.parse(`${issuedOn}T09:06:00Z`),
      })
      .run();
  } else if (args.failed) {
    db.insert(schema.payments)
      .values({
        id: id('pay'),
        tenantId,
        branchId: args.branchId,
        invoiceId,
        memberId: args.memberId,
        method: 'card',
        state: 'failed',
        amountMinor: totals.totalMinor,
        currency: 'INR',
        provider: 'razorpay',
        providerRef: `pay_${token(8)}`,
        idempotencyKey: `seed-fail-${invoiceId}`,
        recordedById: null,
        recordedByName: null,
        failureReason: 'Card declined by issuing bank',
        note: null,
        createdAt: Date.parse(`${issuedOn}T09:05:00Z`),
        settledAt: null,
      })
      .run();

    [0, 3, 7].forEach((offset, attempt) => {
      db.insert(schema.dunningAttempts)
        .values({
          id: id('dun'),
          tenantId,
          invoiceId,
          attempt: attempt + 1,
          channel: ['email', 'sms', 'in_app'][attempt] ?? 'in_app',
          scheduledFor: Date.parse(`${addDays(issuedOn, offset)}T10:00:00Z`),
          state: offset <= args.issuedDaysAgo ? 'sent' : 'scheduled',
          sentAt: offset <= args.issuedDaysAgo ? Date.parse(`${addDays(issuedOn, offset)}T10:00:00Z`) : null,
          stopReason: null,
        })
        .run();
    });
  }

  return invoiceId;
}

const billedMonthly = (m: SeededMember): boolean => productRows.get(m.productId)!.cadence === 'monthly';

// Each plan bills on its own cycle. Billing every plan monthly showed an annual
// member paying for a year twelve times over.
for (const m of membersSeeded) {
  const product = productRows.get(m.productId)!;
  if (product.priceMinor === 0) continue; // a free trial raises no invoice

  if (billedMonthly(m)) {
    const history = rng.int(1, 4);
    for (let n = history; n >= 1; n--) {
      seedInvoice({
        memberId: m.memberId,
        branchId: m.branchId,
        productId: m.productId,
        issuedDaysAgo: n * 30 + rng.int(0, 5),
        paid: true,
      });
    }
  } else {
    // Annual and one-time products are paid once, when the current term
    // starts, and never before the member joined: a grace or expired term's
    // end is pinned near today, which can put a year-long term's start before
    // the join date.
    const termStart = addDays(m.endsOn, -(product.durationDays ?? 365));
    seedInvoice({
      memberId: m.memberId,
      branchId: m.branchId,
      productId: m.productId,
      issuedDaysAgo: Math.max(0, Math.min(daysBetween(termStart, TODAY), daysBetween(m.joinedOn, TODAY))),
      paid: true,
    });
  }
}

// Takings inside the current calendar month. Without these the revenue KPI
// reads zero on any day early in a month, which looks like a broken metric
// rather than a quiet month. Monthly plans only: an annual member is not
// billed again mid-term.
const daysIntoMonth = Number(TODAY.slice(8, 10));
for (const m of rng.shuffle(membersSeeded.filter((x) => x.membershipState === 'active' && billedMonthly(x))).slice(0, 14)) {
  seedInvoice({
    memberId: m.memberId,
    branchId: m.branchId,
    productId: m.productId,
    issuedDaysAgo: rng.int(0, Math.max(0, daysIntoMonth - 1)),
    paid: true,
  });
}

// The grace member's failed renewal — the one the denial screen refers to.
const graceInvoiceId = seedInvoice({
  memberId: graceMember.memberId,
  branchId: graceMember.branchId,
  productId: graceMember.productId,
  issuedDaysAgo: 5,
  paid: false,
  failed: true,
});

// A handful of other unpaid invoices so the billing board is not empty: the
// latest monthly renewal, still owed.
for (const m of rng.shuffle(membersSeeded.filter((x) => x.membershipState === 'active' && billedMonthly(x))).slice(0, 5)) {
  seedInvoice({
    memberId: m.memberId,
    branchId: m.branchId,
    productId: m.productId,
    issuedDaysAgo: rng.int(2, 20),
    paid: false,
    failed: rng.chance(0.5),
  });
}

console.log(`  ${invoiceCounter - 1} invoices`);

/* ============================================================================
   Programme: Apex Hypertrophy
   ========================================================================= */

const programId = 'prg_apex_hypertrophy';

db.insert(schema.programs)
  .values({
    id: programId,
    tenantId,
    name: 'Apex Hypertrophy',
    version: 4,
    goal: 'hypertrophy',
    daysPerWeek: 4,
    weeks: 6,
    authorId: coachRehan.staffId,
    authorName: coachRehan.name,
    description:
      'Four days a week across six weeks. Two upper, two lower, with the top set progressing when the previous week came in clean.',
    state: 'published',
    createdAt: NOW - 120 * DAY,
    updatedAt: NOW - 12 * DAY,
  })
  .run();

interface DayPlan {
  dayIndex: number;
  label: string;
  focus: string;
  minutes: number;
  items: Array<{
    slug: string;
    sets: number;
    repLow: number;
    repHigh: number;
    rpe: number;
    load: number;
    rest: number;
    rationale?: string;
    locked?: boolean;
    superset?: string;
  }>;
}

const WEEK_PLAN: DayPlan[] = [
  {
    dayIndex: 0,
    label: 'Pull · Back & Biceps',
    focus: 'pull',
    minutes: 55,
    items: [
      { slug: 'pull-up', sets: 4, repLow: 5, repHigh: 8, rpe: 8, load: 0, rest: 150, rationale: 'Your strongest vertical pull — it leads the day.' },
      { slug: 'barbell-row', sets: 4, repLow: 6, repHigh: 8, rpe: 8, load: 70, rest: 150 },
      { slug: 'lat-pulldown', sets: 3, repLow: 10, repHigh: 12, rpe: 8, load: 60, rest: 90 },
      { slug: 'face-pull', sets: 3, repLow: 12, repHigh: 15, rpe: 7, load: 25, rest: 60, superset: 'A' },
      { slug: 'barbell-curl', sets: 3, repLow: 8, repHigh: 12, rpe: 8, load: 30, rest: 60, superset: 'A' },
    ],
  },
  {
    dayIndex: 1,
    label: 'Lower · Squat focus',
    focus: 'lower',
    minutes: 60,
    items: [
      { slug: 'barbell-back-squat', sets: 4, repLow: 5, repHigh: 8, rpe: 8, load: 110, rest: 180, rationale: 'The main lift of the block. Everything else supports it.' },
      { slug: 'leg-press', sets: 3, repLow: 10, repHigh: 12, rpe: 8, load: 180, rest: 120 },
      { slug: 'seated-leg-curl', sets: 3, repLow: 10, repHigh: 12, rpe: 8, load: 45, rest: 75 },
      { slug: 'standing-calf-raise', sets: 4, repLow: 10, repHigh: 15, rpe: 8, load: 60, rest: 60 },
      { slug: 'cable-crunch', sets: 3, repLow: 12, repHigh: 15, rpe: 8, load: 35, rest: 60 },
    ],
  },
  {
    dayIndex: 3,
    label: 'Push · Chest & Shoulders',
    focus: 'push',
    minutes: 48,
    items: [
      { slug: 'barbell-bench-press', sets: 4, repLow: 6, repHigh: 8, rpe: 8, load: 62.5, rest: 150, rationale: 'Top set drives the whole push day. Keep the last rep clean.' },
      { slug: 'incline-dumbbell-press', sets: 3, repLow: 8, repHigh: 10, rpe: 8, load: 24, rest: 120 },
      { slug: 'seated-shoulder-press', sets: 3, repLow: 8, repHigh: 10, rpe: 8, load: 40, rest: 120 },
      { slug: 'cable-fly', sets: 3, repLow: 12, repHigh: 15, rpe: 8, load: 15, rest: 75, superset: 'B' },
      { slug: 'triceps-rope-pushdown', sets: 3, repLow: 12, repHigh: 15, rpe: 8, load: 30, rest: 60, superset: 'B' },
    ],
  },
  {
    dayIndex: 5,
    label: 'Lower · Hinge focus',
    focus: 'lower',
    minutes: 58,
    items: [
      { slug: 'romanian-deadlift', sets: 4, repLow: 6, repHigh: 8, rpe: 8, load: 92.5, rest: 150, locked: true, rationale: 'Locked while we clean up the lockout. Do not add load yet.' },
      { slug: 'hip-thrust', sets: 3, repLow: 8, repHigh: 12, rpe: 8, load: 100, rest: 120 },
      { slug: 'bulgarian-split-squat', sets: 3, repLow: 8, repHigh: 10, rpe: 8, load: 20, rest: 120 },
      { slug: 'seated-leg-curl', sets: 3, repLow: 12, repHigh: 15, rpe: 8, load: 40, rest: 75 },
      { slug: 'farmers-carry', sets: 3, repLow: 1, repHigh: 1, rpe: 7, load: 32, rest: 90 },
    ],
  },
];

const programDayIds = new Map<string, string>(); // `${week}:${dayIndex}`

for (let week = 1; week <= 6; week++) {
  for (const day of WEEK_PLAN) {
    const dayId = id('pdy');
    programDayIds.set(`${week}:${day.dayIndex}`, dayId);

    db.insert(schema.programDays)
      .values({
        id: dayId,
        tenantId,
        programId,
        week,
        dayIndex: day.dayIndex,
        label: day.label,
        focus: day.focus,
        isRest: false,
        estimatedMin: day.minutes,
      })
      .run();

    day.items.forEach((item, order) => {
      // Load creeps up across the block; deload in week 4.
      const factor = week === 4 ? 0.85 : 1 + (week - 1) * 0.025;
      // Rounded to what a bar can carry: 2.5 kg steps. Quarter-kilo targets
      // such as 97.25 kg cannot be loaded with plates.
      const load = item.load > 0 ? roundToLoadable(item.load * factor) : 0;

      db.insert(schema.programItems)
        .values({
          id: id('pit'),
          tenantId,
          programDayId: dayId,
          orderIndex: order,
          exerciseId: exerciseIdBySlug.get(item.slug)!,
          sets: Array.from({ length: item.sets }, (_, i) => ({
            setIndex: i,
            targetWeightKg: load || null,
            repLow: item.repLow,
            repHigh: item.repHigh,
            targetRpe: item.rpe,
            restSec: item.rest,
            isWarmup: false,
          })),
          targetLabel:
            item.repLow === item.repHigh
              ? `${item.sets} × ${item.repLow} @ RPE ${item.rpe}`
              : `${item.sets} × ${item.repLow}-${item.repHigh} @ RPE ${item.rpe}`,
          supersetGroup: item.superset ?? null,
          tempo: null,
          notes: null,
          rationale: item.rationale ?? null,
          trainerLocked: item.locked ?? false,
          allowedSubstitutionIds: (EXERCISES.find((e) => e.slug === item.slug)?.subs ?? []).map(
            (s) => exerciseIdBySlug.get(s)!,
          ),
        })
        .run();
    });
  }

  // Rest days, so the week view has a shape rather than gaps.
  for (const restDay of [2, 4, 6]) {
    db.insert(schema.programDays)
      .values({
        id: id('pdy'),
        tenantId,
        programId,
        week,
        dayIndex: restDay,
        label: restDay === 6 ? 'Rest · optional mobility' : 'Rest',
        focus: 'rest',
        isRest: true,
        estimatedMin: 0,
      })
      .run();
  }
}

/** Everyone with a trainer gets the programme; the demo member is on week 3. */
const assignmentByMember = new Map<string, string>();

for (const m of membersSeeded) {
  if (!m.trainerId && !m.isDemo) continue;
  const assignmentId = id('asg');
  assignmentByMember.set(m.memberId, assignmentId);
  const week = m.isDemo ? 3 : rng.int(1, 6);
  db.insert(schema.assignments)
    .values({
      id: assignmentId,
      tenantId,
      memberId: m.memberId,
      programId,
      programVersion: 4,
      trainerId: m.trainerId ?? coachRehan.staffId,
      startsOn: addDays(TODAY, -(week - 1) * 7 - 3),
      currentWeek: week,
      currentBlock: week <= 3 ? 'A' : 'B',
      state: 'active',
      createdAt: NOW - (week * 7 + 3) * DAY,
      updatedAt: NOW,
    })
    .run();
}

console.log(`  programme with ${WEEK_PLAN.length * 6} training days, ${assignmentByMember.size} assignments`);

/* ============================================================================
   Workout history
   ========================================================================= */

const benchId = exerciseIdBySlug.get('barbell-bench-press')!;
const squatId = exerciseIdBySlug.get('barbell-back-squat')!;
const rdlId = exerciseIdBySlug.get('romanian-deadlift')!;

interface HistoryResult {
  sessionDates: string[];
  volumeByWeek: number[];
}

function seedHistoryFor(m: SeededMember, weeks: number): HistoryResult {
  const sessionDates: string[] = [];
  const volumeByWeek: number[] = [];
  const assignmentId = assignmentByMember.get(m.memberId) ?? null;

  for (let w = weeks; w >= 1; w--) {
    let weekVolume = 0;
    // Two missed weeks in June for the demo member, so attendance has a story.
    const skipWeek = m.isDemo && (w === 8 || w === 9);
    const daysThisWeek = skipWeek ? [] : rng.shuffle(WEEK_PLAN).slice(0, rng.int(m.isDemo ? 3 : 2, 4));

    for (const day of daysThisWeek) {
      const daysAgo = w * 7 - day.dayIndex;
      if (daysAgo <= 0) continue;
      const onDate = addDays(TODAY, -daysAgo);
      const startedAt = Date.parse(`${onDate}T${String(rng.int(6, 19)).padStart(2, '0')}:${rng.chance(0.5) ? '15' : '45'}:00Z`);
      const workoutId = id('wko');
      const clientId = `seed-${m.memberId}-${onDate}-${day.dayIndex}`;

      const setsForVolume: Array<{ weightKg: number; reps: number; isWarmup: boolean }> = [];
      let totalSets = 0;

      day.items.forEach((item, order) => {
        const exerciseId = exerciseIdBySlug.get(item.slug)!;
        // Load trends up as the weeks come forward.
        const progress = 1 + (weeks - w) * 0.012;
        const base = item.load > 0 ? roundToLoadable(item.load * progress) : 0;

        for (let s = 0; s < item.sets; s++) {
          const reps = rng.int(item.repLow, item.repHigh);
          const weightKg = base;
          setsForVolume.push({ weightKg, reps, isWarmup: false });
          totalSets++;

          db.insert(schema.workoutSets)
            .values({
              id: id('wst'),
              tenantId,
              workoutId,
              memberId: m.memberId,
              clientId: `${clientId}-${order}-${s}`,
              exerciseId,
              orderIndex: order,
              setIndex: s,
              weightKg,
              reps,
              rpe: rng.pick([7, 7.5, 8, 8, 8.5, 9]),
              isWarmup: false,
              doneAt: startedAt + (order * 8 + s * 2) * MINUTE,
            })
            .run();
        }
      });

      const volume = sessionVolumeKg(setsForVolume);
      weekVolume += volume;
      const durationSec = rng.int(38, 68) * 60;

      db.insert(schema.workouts)
        .values({
          id: workoutId,
          tenantId,
          branchId: m.branchId,
          memberId: m.memberId,
          assignmentId,
          programDayId: programDayIds.get(`${Math.min(6, Math.max(1, 7 - (w % 6)))}:${day.dayIndex}`) ?? null,
          clientId,
          title: day.label,
          state: 'completed',
          startedAt,
          finishedAt: startedAt + durationSec * 1000,
          durationSec,
          volumeKg: volume,
          totalSets,
          notes: null,
          sessionRpe: rng.pick([7, 7.5, 8, 8.5]),
          substitutions: [],
          coachNote: null,
          reviewedByTrainerAt: rng.chance(0.3) ? startedAt + 2 * DAY : null,
          syncedAt: startedAt + durationSec * 1000 + MINUTE,
        })
        .run();

      sessionDates.push(onDate);
    }
    volumeByWeek.unshift(weekVolume);
  }

  return { sessionDates, volumeByWeek };
}

const demoHistory = seedHistoryFor(demoMember, 12);
for (const m of membersSeeded) {
  if (m.isDemo) continue;
  if (m.membershipState === 'expired') continue;
  seedHistoryFor(m, rng.int(3, 10));
}

/* — Personal records for the demo member ————————————————————— */

const DEMO_PRS = [
  { exerciseId: exerciseIdBySlug.get('conventional-deadlift')!, value: 182.5, display: '182.5 kg', prev: 175, prevDisplay: '175 kg', daysAgo: 9 },
  { exerciseId: squatId, value: 145, display: '145 kg', prev: 140, prevDisplay: '140 kg', daysAgo: 16 },
  { exerciseId: benchId, value: 102.5, display: '102.5 kg', prev: 100, prevDisplay: '100 kg', daysAgo: 23 },
  { exerciseId: exerciseIdBySlug.get('rowing-machine')!, value: 432, display: '7:12 / 2 km', prev: 450, prevDisplay: '7:30 / 2 km', daysAgo: 30 },
];

for (const pr of DEMO_PRS) {
  db.insert(schema.personalRecords)
    .values({
      id: id('prc'),
      tenantId,
      memberId: demoMember.memberId,
      exerciseId: pr.exerciseId,
      kind: pr.exerciseId === exerciseIdBySlug.get('rowing-machine') ? 'time' : 'weight',
      value: pr.value,
      display: pr.display,
      previousValue: pr.prev,
      previousDisplay: pr.prevDisplay,
      workoutSetId: null,
      achievedAt: NOW - pr.daysAgo * DAY,
      shared: pr.daysAgo < 12,
      retiredAt: null,
    })
    .run();
}

/* — One adaptive decision waiting on the demo member ————————— */

db.insert(schema.adaptiveDecisions)
  .values({
    id: id('adp'),
    tenantId,
    memberId: demoMember.memberId,
    assignmentId: assignmentByMember.get(demoMember.memberId)!,
    programItemId: null,
    rulesVersion: 'v4.2',
    headline: 'Bench top set moved 62.5 → 65 kg',
    explanation:
      'Two sessions at RPE 7 or lower with every set completed, and you hit the top of the rep range both times. One step up.',
    inputs: ['last 3 Barbell Bench Press sessions', 'logged RPE', 'set completion', 'recovery estimate (88%)'],
    changes: [{ exerciseName: 'Barbell Bench Press', field: 'Top set load', from: '62.5 kg', to: '65 kg' }],
    confidence: 'high',
    limitations:
      'Estimates from what you logged. They do not know how you slept, ate or feel. Tell your coach if anything hurts.',
    reviewedById: coachRehan.staffId,
    reviewedByName: coachRehan.name,
    reviewedAt: NOW - 2 * DAY,
    memberDecision: 'pending',
    createdAt: NOW - 2 * DAY,
  })
  .run();

console.log('  workout history + records');

/* ============================================================================
   Schedule
   ========================================================================= */

const classTypeIds = new Map<string, string>();
for (const ct of CLASS_TYPES) {
  const ctId = id('clt');
  classTypeIds.set(ct.name, ctId);
  db.insert(schema.classTypes)
    .values({
      id: ctId,
      tenantId,
      name: ct.name,
      category: ct.category,
      description: ct.desc,
      durationMin: ct.duration,
      intensity: ct.intensity,
      createdAt: NOW - 400 * DAY,
    })
    .run();
}

const roomsByBranch = new Map<string, Array<{ id: string; name: string; capacity: number }>>();
for (const b of BRANCHES) {
  const list = [
    { id: id('rom'), name: 'Studio 1', capacity: 24 },
    { id: id('rom'), name: 'Studio 2', capacity: 18 },
    { id: id('rom'), name: 'Cycle Studio', capacity: 20 },
    ...(b.id === 'br_ind' ? [{ id: id('rom'), name: 'Pool', capacity: 12 }] : []),
  ];
  roomsByBranch.set(b.id, list);
  for (const r of list) {
    db.insert(schema.rooms).values({ id: r.id, tenantId, branchId: b.id, name: r.name, capacity: r.capacity }).run();
  }
}

/** Same weekly grid every day, so the date strip is never empty. */
const DAILY_GRID = [
  { time: 6.5, type: 'Apex HIIT', trainer: coachNikhil, room: 'Studio 1' },
  { time: 7.75, type: 'Open Water Swim', trainer: coachPriya, room: 'Pool', branchOnly: 'br_ind' },
  { time: 8.0, type: 'Foundations', trainer: coachPriya, room: 'Studio 2' },
  { time: 12.0, type: 'Deep Mobility', trainer: coachPriya, room: 'Studio 2' },
  { time: 18.25, type: 'Strength Clinic', trainer: coachRehan, room: 'Studio 1' },
  { time: 19.0, type: 'Apex HIIT', trainer: coachNikhil, room: 'Studio 2' },
  { time: 20.0, type: 'Spin Sprint', trainer: coachNikhil, room: 'Cycle Studio' },
  { time: 20.0, type: 'Cage Boxing', trainer: coachRehan, room: 'Studio 1' },
  { time: 21.0, type: 'Reef Yoga', trainer: coachPriya, room: 'Studio 2' },
];

const sessionsSeeded: Array<{ id: string; branchId: string; startsAt: number; endsAt: number; capacity: number; name: string }> = [];

/** The recurrence rules behind the grid below.
 *
 *  The grid was always a series in spirit — same class, same room, same coach,
 *  same time, every day — but `class_sessions.series_id` was a free-text key
 *  with no row behind it. Collected here as real `class_series` rows so the
 *  demo data matches the model: every seeded occurrence carries the
 *  `occurrence_date` the generator dedupes on, and re-running the generator
 *  over seeded data is the no-op it should be rather than a duplicate
 *  timetable.
 *
 *  Deliberately takes no `rng` draws — this seed is one deterministic stream
 *  and an extra draw here would silently re-roll every later fixture. */
const seriesSeeded = new Map<string, typeof schema.classSeries.$inferInsert>();

for (let dayOffset = -7; dayOffset <= 14; dayOffset++) {
  const date = addDays(TODAY, dayOffset);
  for (const b of BRANCHES) {
    for (const slot of DAILY_GRID) {
      if (slot.branchOnly && slot.branchOnly !== b.id) continue;
      const rooms = roomsByBranch.get(b.id)!;
      const room = rooms.find((r) => r.name === slot.room);
      if (!room) continue;

      const ct = CLASS_TYPES.find((c) => c.name === slot.type)!;
      const hh = Math.floor(slot.time);
      const mm = Math.round((slot.time - hh) * 60);
      // Branch-local time expressed as UTC (IST is +5:30).
      const startsAt = Date.parse(`${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`);
      const sessionId = id('ses');
      const seriesId = `series_${b.id}_${ct.name.replace(/\s+/g, '_')}_${slot.time}`;
      if (!seriesSeeded.has(seriesId)) {
        seriesSeeded.set(seriesId, {
          id: seriesId,
          tenantId,
          branchId: b.id,
          classTypeId: classTypeIds.get(ct.name)!,
          roomId: room.id,
          trainerId: slot.trainer.staffId,
          frequency: 'weekly',
          interval: 1,
          // Every day of the week — the grid runs daily so the date strip is
          // never empty.
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          startDate: addDays(TODAY, -7),
          // Ends where the seeded occurrences end, so the horizon job finds
          // nothing to do rather than extending demo data behind your back.
          endDate: addDays(TODAY, 14),
          occurrenceCount: null,
          startTime: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
          durationMin: ct.duration,
          capacity: room.capacity,
          creditsRequired: ['Deep Mobility', 'Reef Yoga', 'Cage Boxing'].includes(ct.name) ? 1 : 0,
          dropInPriceMinor: ['Deep Mobility', 'Reef Yoga', 'Cage Boxing'].includes(ct.name) ? 35_000 : null,
          lateCancelFeeMinor: 0,
          waitlistEnabled: true,
          bookingOpensMinBefore: 14 * 24 * 60,
          cancelDeadlineMinBefore: 120,
          notes: null,
          state: 'active',
          generatedThrough: addDays(TODAY, 14),
          supersedesSeriesId: null,
          supersededBySeriesId: null,
          version: 1,
          createdAt: NOW - 30 * DAY,
          updatedAt: NOW,
        });
      }

      sessionsSeeded.push({ id: sessionId, branchId: b.id, startsAt, endsAt: startsAt + ct.duration * MINUTE, capacity: room.capacity, name: ct.name });

      db.insert(schema.classSessions)
        .values({
          id: sessionId,
          tenantId,
          branchId: b.id,
          classTypeId: classTypeIds.get(ct.name)!,
          roomId: room.id,
          trainerId: slot.trainer.staffId,
          seriesId,
          occurrenceDate: date,
          startsAt,
          endsAt: startsAt + ct.duration * MINUTE,
          capacity: room.capacity,
          booked: 0,
          state: dayOffset === 3 && ct.name === 'Reef Yoga' && b.id === 'br_kor' ? 'cancelled' : dayOffset < 0 ? 'completed' : 'scheduled',
          bookingOpensAt: startsAt - 14 * DAY,
          cancelDeadlineAt: startsAt - 2 * HOUR,
          creditsRequired: ['Deep Mobility', 'Reef Yoga', 'Cage Boxing'].includes(ct.name) ? 1 : 0,
          dropInPriceMinor: ['Deep Mobility', 'Reef Yoga', 'Cage Boxing'].includes(ct.name) ? 35_000 : null,
          lateCancelFeeMinor: 0,
          waitlistEnabled: true,
          cancelledReason:
            dayOffset === 3 && ct.name === 'Reef Yoga' && b.id === 'br_kor'
              ? 'Studio 2 floor work. Members were notified and credits returned.'
              : null,
          substituteFor: null,
          notes: null,
          version: 1,
          createdAt: NOW - 30 * DAY,
          updatedAt: NOW,
        })
        .run();
    }
  }
}

for (const series of seriesSeeded.values()) {
  db.insert(schema.classSeries).values(series).run();
}

/** Fill seats. One evening class is deliberately full with a waitlist. */
const bookableMembers = membersSeeded.filter((m) => m.membershipState === 'active' || m.membershipState === 'frozen');

/** Seats each member holds. The booking rule refuses a class that overlaps one
 *  the member already holds; the seed inserts rows directly, so it has to keep
 *  the same rule or the demo shows a member in two rooms at 20:00. */
const seatsHeld = new Map<string, Array<{ sessionId: string; startsAt: number; endsAt: number }>>();
const holdsSeatIn = (memberId: string, sessionId: string): boolean =>
  (seatsHeld.get(memberId) ?? []).some((held) => held.sessionId === sessionId);
const overlapsSeat = (memberId: string, s: { startsAt: number; endsAt: number }): boolean =>
  (seatsHeld.get(memberId) ?? []).some((held) => held.startsAt < s.endsAt && s.startsAt < held.endsAt);
const holdSeat = (memberId: string, s: { id: string; startsAt: number; endsAt: number }): void => {
  seatsHeld.set(memberId, [...(seatsHeld.get(memberId) ?? []), { sessionId: s.id, startsAt: s.startsAt, endsAt: s.endsAt }]);
};

/** The demo member's evening booking today — the one Home surfaces. Held
 *  before the fill so no random booking lands on top of it. */
const todayEvening = sessionsSeeded.find(
  (s) => s.branchId === 'br_kor' && s.name === 'Apex HIIT' && isoDate(s.startsAt, TZ) === TODAY && s.startsAt > NOW,
);
if (todayEvening) holdSeat(demoMember.memberId, todayEvening);

for (const s of sessionsSeeded) {
  const isFuture = s.startsAt > NOW;
  const eligible = bookableMembers.filter((m) => m.branchId === s.branchId);
  if (eligible.length === 0) continue;

  const fillTarget = rng.int(Math.floor(s.capacity * 0.3), s.capacity);
  const attendees = rng
    .shuffle(eligible)
    .filter((m) => !overlapsSeat(m.memberId, s))
    .slice(0, Math.min(fillTarget, eligible.length));

  let seat = 0;
  for (const m of attendees) {
    seat++;
    holdSeat(m.memberId, s);
    db.insert(schema.bookings)
      .values({
        id: id('bkg'),
        tenantId,
        sessionId: s.id,
        memberId: m.memberId,
        state: isFuture ? 'confirmed' : rng.chance(0.85) ? 'attended' : 'no_show',
        seatNo: seat,
        bookedAt: s.startsAt - rng.int(1, 96) * HOUR,
        cancelledAt: null,
        heldUntil: null,
        creditsUsed: 0,
        chargeMinor: 0,
        cameFromWaitlist: false,
        idempotencyKey: `seed-${s.id}-${m.memberId}`,
        attendedAt: isFuture ? null : s.startsAt,
      })
      .run();
  }

  db.update(schema.classSessions)
    .set({ booked: seat })
    .where(sql`${schema.classSessions.id} = ${s.id}`)
    .run();
}

if (todayEvening) {
  const already = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.bookings)
    .where(sql`${schema.bookings.sessionId} = ${todayEvening.id} and ${schema.bookings.memberId} = ${demoMember.memberId}`)
    .get();

  if ((already?.n ?? 0) === 0) {
    db.insert(schema.bookings)
      .values({
        id: id('bkg'),
        tenantId,
        sessionId: todayEvening.id,
        memberId: demoMember.memberId,
        state: 'confirmed',
        seatNo: 6,
        bookedAt: NOW - 20 * HOUR,
        cancelledAt: null,
        heldUntil: null,
        creditsUsed: 0,
        chargeMinor: 0,
        cameFromWaitlist: false,
        idempotencyKey: `seed-demo-${todayEvening.id}`,
        attendedAt: null,
      })
      .run();
    db.update(schema.classSessions)
      .set({ booked: sql`${schema.classSessions.booked} + 1` })
      .where(sql`${schema.classSessions.id} = ${todayEvening.id}`)
      .run();
  }
}

/** A full class with a live waitlist, so that path is demonstrable. */
const fullSession = sessionsSeeded.find(
  (s) => s.branchId === 'br_kor' && s.name === 'Spin Sprint' && isoDate(s.startsAt, TZ) === TODAY,
);

if (fullSession) {
  db.update(schema.classSessions)
    .set({ booked: fullSession.capacity })
    .where(sql`${schema.classSessions.id} = ${fullSession.id}`)
    .run();

  // Nobody waits for a seat they already hold.
  const waiters = rng
    .shuffle(bookableMembers.filter((m) => m.memberId !== demoMember.memberId && !holdsSeatIn(m.memberId, fullSession.id)))
    .slice(0, 2);
  waiters.forEach((m, index) => {
    db.insert(schema.waitlistEntries)
      .values({
        id: id('wtl'),
        tenantId,
        sessionId: fullSession.id,
        memberId: m.memberId,
        position: index + 1,
        state: 'waiting',
        joinedAt: NOW - (index + 1) * HOUR,
        offeredAt: null,
        offerExpiresAt: null,
        resolvedAt: null,
      })
      .run();
  });
}

console.log(`  ${sessionsSeeded.length} class sessions`);

/* ============================================================================
   Attendance
   ========================================================================= */

for (const m of membersSeeded) {
  db.insert(schema.accessTokens)
    .values({
      id: id('atk'),
      tenantId,
      memberId: m.memberId,
      seed: token(16),
      issuedAt: NOW,
      expiresAt: NOW + 30 * DAY,
      revokedAt: null,
    })
    .run();
}

const visitCounter = new Map<string, number>();

for (let dayOffset = 90; dayOffset >= 0; dayOffset--) {
  const date = addDays(TODAY, -dayOffset);
  for (const m of membersSeeded) {
    if (m.membershipState === 'expired' && dayOffset < 40) continue;
    if (!rng.chance(m.isDemo ? 0.55 : 0.32)) continue;

    const hour = rng.pick([6, 7, 7, 8, 12, 17, 18, 19, 19, 20]);
    const enteredAt = Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}:00+05:30`);
    if (enteredAt > NOW) continue;

    const n = (visitCounter.get(m.memberId) ?? 0) + 1;
    visitCounter.set(m.memberId, n);
    const durationMin = rng.int(42, 95);

    db.insert(schema.checkIns)
      .values({
        id: id('chk'),
        tenantId,
        branchId: m.branchId,
        memberId: m.memberId,
        method: rng.pick(['qr', 'qr', 'qr', 'staff', 'kiosk']),
        decision: 'granted',
        enteredAt,
        // A visit that would end after the seed's NOW is still in progress: a
        // stored exit in the future made the S09 export round-trip refuse it
        // on an evening run (S11). The random draw stays where it was.
        exitedAt: (dayOffset === 0 && rng.chance(0.35)) || enteredAt + durationMin * MINUTE > NOW ? null : enteredAt + durationMin * MINUTE,
        autoClosed: false,
        overrideById: null,
        overrideByName: null,
        overrideReason: null,
        visitNumber: n,
      })
      .run();

    db.update(schema.members)
      .set({ lastVisitAt: enteredAt })
      .where(sql`${schema.members.id} = ${m.memberId}`)
      .run();
  }
}

// People on the floor right now. Seeded relative to the current clock rather
// than to a fixed hour, so the occupancy trace and the live door feed have
// something real in them whenever the seed is run.
const insideNow = rng.shuffle(membersSeeded.filter((m) => m.membershipState === 'active')).slice(0, rng.int(14, 26));
for (const m of insideNow) {
  const enteredAt = NOW - rng.int(8, 150) * MINUTE;
  const n = (visitCounter.get(m.memberId) ?? 0) + 1;
  visitCounter.set(m.memberId, n);

  db.insert(schema.checkIns)
    .values({
      id: id('chk'),
      tenantId,
      branchId: m.branchId,
      memberId: m.memberId,
      method: rng.pick(['qr', 'qr', 'qr', 'staff']),
      decision: 'granted',
      enteredAt,
      exitedAt: null,
      autoClosed: false,
      overrideById: null,
      overrideByName: null,
      overrideReason: null,
      visitNumber: n,
    })
    .run();

  db.update(schema.members)
    .set({ lastVisitAt: enteredAt })
    .where(sql`${schema.members.id} = ${m.memberId}`)
    .run();
}

// Completed visits earlier today, so today's occupancy trace has a shape and
// not a single spike at the current hour.
for (let hoursBack = 14; hoursBack >= 2; hoursBack--) {
  const arrivals = hoursBack >= 11 && hoursBack <= 13 ? rng.int(3, 7) : hoursBack <= 5 ? rng.int(4, 9) : rng.int(0, 3);
  for (let i = 0; i < arrivals; i++) {
    const m = rng.pick(membersSeeded.filter((x) => x.membershipState === 'active'));
    const enteredAt = NOW - hoursBack * HOUR - rng.int(0, 55) * MINUTE;
    const n = (visitCounter.get(m.memberId) ?? 0) + 1;
    visitCounter.set(m.memberId, n);
    db.insert(schema.checkIns)
      .values({
        id: id('chk'),
        tenantId,
        branchId: m.branchId,
        memberId: m.memberId,
        method: rng.pick(['qr', 'qr', 'kiosk', 'staff']),
        decision: 'granted',
        enteredAt,
        exitedAt: enteredAt + rng.int(38, 92) * MINUTE,
        autoClosed: false,
        overrideById: null,
        overrideByName: null,
        overrideReason: null,
        visitNumber: n,
      })
      .run();
  }
}

// Every branch keeps at least two entitled members off the floor.
//
// The occupancy picks above draw from the whole tenant at random, and the
// smaller branches hold few enough entitled members that a run can put every
// one of them inside at once. A branch where nobody is left to check in is not
// a state the front desk can ever reach in real life, and it strands the desk
// screens (and the tests covering them) with no member to act on. Repairing it
// here rather than biasing the picks keeps the occupancy trace honest.
const DESK_READY = `
  select m.id
  from members m
  join memberships ms on ms.member_id = m.id
  where m.home_branch_id = ?
    and m.deleted_at is null
    and ms.state = 'active'
    and (json_extract(ms.product_snapshot, '$.access.windowStartMin') is null
         or json_extract(ms.product_snapshot, '$.access.windowStartMin') = 'null')
    and not exists (
      select 1 from invoices i
      where i.member_id = m.id
        and i.state in ('open', 'partially_paid', 'overdue')
        and i.total_minor > i.paid_minor)
    and not exists (select 1 from member_branches mb where mb.member_id = m.id)
`;
const IDLE_PER_BRANCH = 2;

for (const b of BRANCHES) {
  const idle = sqlite
    .prepare(`${DESK_READY} and not exists (
        select 1 from check_ins c
        where c.member_id = m.id and c.decision = 'granted' and c.exited_at is null)`)
    .all(b.id) as Array<{ id: string }>;

  let shortfall = IDLE_PER_BRANCH - idle.length;
  if (shortfall <= 0) continue;

  // Send the longest-standing visitors home first: they are the ones whose
  // session would plausibly have ended by now anyway.
  const inside = sqlite
    .prepare(`${DESK_READY} and exists (
        select 1 from check_ins c
        where c.member_id = m.id and c.decision = 'granted' and c.exited_at is null)
      order by (select min(c.entered_at) from check_ins c
                where c.member_id = m.id and c.decision = 'granted' and c.exited_at is null) asc`)
    .all(b.id) as Array<{ id: string }>;

  for (const m of inside) {
    if (shortfall <= 0) break;
    sqlite
      .prepare(
        `update check_ins set exited_at = min(entered_at + ?, ?)
         where member_id = ? and decision = 'granted' and exited_at is null`,
      )
      .run(55 * MINUTE, NOW, m.id);
    shortfall -= 1;
  }
}

// A handful of denials so the Floor screen has exceptions to show.
for (let i = 0; i < 6; i++) {
  const m = rng.pick(membersSeeded.filter((x) => x.membershipState !== 'active'));
  db.insert(schema.checkIns)
    .values({
      id: id('chk'),
      tenantId,
      branchId: m.branchId,
      memberId: m.memberId,
      method: 'qr',
      decision: m.membershipState === 'grace' ? 'denied_grace_outstanding' : 'denied_membership_inactive',
      enteredAt: NOW - rng.int(1, 40) * HOUR,
      exitedAt: null,
      autoClosed: false,
      overrideById: i === 0 ? reception.staffId : null,
      overrideByName: i === 0 ? reception.name : null,
      overrideReason: i === 0 ? 'Member paying at the desk now — receipt SF-2026-00291' : null,
      visitNumber: null,
    })
    .run();
}

console.log('  attendance history');

/* ============================================================================
   Progress, habits, nutrition
   ========================================================================= */

for (let w = 12; w >= 0; w--) {
  const takenOn = addDays(TODAY, -w * 7);
  db.insert(schema.measurements)
    .values({
      id: id('mea'),
      tenantId,
      memberId: demoMember.memberId,
      takenOn,
      weightKg: Math.round((80.2 - (12 - w) * 0.15) * 10) / 10,
      bodyFatPct: Math.round((16.4 - (12 - w) * 0.19) * 10) / 10,
      leanMassKg: Math.round((66.1 + (12 - w) * 0.1) * 10) / 10,
      chestCm: 104 + (12 - w) * 0.05,
      waistCm: Math.round((86 - (12 - w) * 0.25) * 10) / 10,
      hipsCm: 98,
      armCm: 36.5 + (12 - w) * 0.03,
      thighCm: 60,
      source: w % 4 === 0 ? 'assessment' : 'self',
      outlier: false,
      createdAt: Date.parse(`${takenOn}T07:00:00Z`),
    })
    .run();
}

db.insert(schema.goals)
  .values([
    {
      id: id('gol'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'lift',
      title: 'Bench press 110 kg',
      baseline: 95,
      target: 110,
      unit: 'kg',
      targetDate: addDays(TODAY, 55),
      state: 'active',
      coachId: coachRehan.staffId,
      refExerciseId: benchId,
      createdAt: NOW - 60 * DAY,
      updatedAt: NOW,
    },
    {
      id: id('gol'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'attendance',
      title: 'Four sessions a week',
      baseline: 2,
      target: 4,
      unit: 'sessions/week',
      targetDate: addDays(TODAY, 30),
      state: 'active',
      coachId: coachRehan.staffId,
      refExerciseId: null,
      createdAt: NOW - 90 * DAY,
      updatedAt: NOW,
    },
    {
      id: id('gol'),
      tenantId,
      memberId: demoMember.memberId,
      kind: 'bodyweight',
      title: 'Reach 77 kg',
      baseline: 80.2,
      target: 77,
      unit: 'kg',
      targetDate: addDays(TODAY, 70),
      state: 'active',
      coachId: coachRehan.staffId,
      refExerciseId: null,
      createdAt: NOW - 84 * DAY,
      updatedAt: NOW,
    },
  ])
  .run();

db.insert(schema.assessments)
  .values({
    id: id('ass'),
    tenantId,
    memberId: demoMember.memberId,
    template: 'Quarterly review',
    trainerId: coachRehan.staffId,
    values: [
      { label: 'Weight', value: '78.4', unit: 'kg' },
      { label: 'Body fat', value: '14.1', unit: '%' },
      { label: 'Lean mass', value: '67.3', unit: 'kg' },
      { label: 'Resting heart rate', value: '58', unit: 'bpm' },
      { label: 'Overhead squat screen', value: 'Good, slight heel lift', unit: null },
    ],
    trainerOnly: [
      { label: 'Coaching note', value: 'Left hip shifts under fatigue on squats. Watch it in week 5.' },
    ],
    memberNote: 'Feeling stronger on pressing. Sleep has been the limiter.',
    takenAt: NOW - 2 * DAY,
  })
  .run();

const HABITS = [
  { name: 'Protein target', icon: 'protein', target: 150, unit: 'g' },
  { name: 'Water', icon: 'water', target: 3000, unit: 'ml' },
  { name: 'Sleep 7h+', icon: 'sleep', target: 7, unit: 'h' },
  { name: '8,000 steps', icon: 'steps', target: 8000, unit: 'steps' },
  { name: 'Mobility 10 min', icon: 'mobility', target: 10, unit: 'min' },
];

const demoHabitIds: string[] = [];
for (const h of HABITS) {
  const habitId = id('hbt');
  demoHabitIds.push(habitId);
  db.insert(schema.habits)
    .values({
      id: habitId,
      tenantId,
      memberId: demoMember.memberId,
      name: h.name,
      icon: h.icon,
      cadence: 'daily',
      target: h.target,
      unit: h.unit,
      active: true,
      createdAt: NOW - 120 * DAY,
    })
    .run();

  for (let d = 30; d >= 0; d--) {
    if (!rng.chance(0.72)) continue;
    const onDate = addDays(TODAY, -d);
    db.insert(schema.habitLogs)
      .values({
        id: id('hbl'),
        tenantId,
        habitId,
        memberId: demoMember.memberId,
        onDate,
        value: h.target * (rng.chance(0.8) ? 1 : 0.6),
        clientId: `seed-${habitId}-${onDate}`,
        loggedAt: Date.parse(`${onDate}T21:00:00Z`),
      })
      .run();
  }
}

for (let d = 30; d >= 0; d--) {
  const onDate = addDays(TODAY, -d);
  db.insert(schema.dailyMetrics)
    .values({
      id: id('dmt'),
      tenantId,
      memberId: demoMember.memberId,
      onDate,
      waterMl: rng.int(1500, 3600),
      sleepMin: rng.int(330, 500),
      steps: rng.int(4200, 13500),
      kcal: rng.int(2100, 2900),
      proteinG: rng.int(110, 175),
      carbsG: rng.int(180, 320),
      fatG: rng.int(55, 95),
      mood: rng.int(3, 5),
      energy: rng.int(2, 5),
      soreness: rng.int(1, 4),
      lastSource: rng.chance(0.4) ? 'health_connect' : 'manual',
      duplicateSource: null,
      updatedAt: Date.parse(`${onDate}T22:00:00Z`),
    })
    .run();
}

db.insert(schema.nutritionTargets)
  .values({
    id: id('ntr'),
    tenantId,
    memberId: demoMember.memberId,
    enabled: true,
    kcal: 2600,
    proteinG: 150,
    carbsG: 280,
    fatG: 80,
    waterTargetMl: 3000,
    setById: coachRehan.staffId,
    setByName: coachRehan.name,
    safetyFlag: null,
    exclusions: ['beef'],
    allergies: ['shellfish'],
    updatedAt: NOW - 20 * DAY,
  })
  .run();

for (let w = 5; w >= 0; w--) {
  const weekStart = startOfWeek(addDays(TODAY, -w * 7));
  db.insert(schema.weeklyCheckIns)
    .values({
      id: id('wci'),
      tenantId,
      memberId: demoMember.memberId,
      weekStart,
      adherence: w === 0 ? null : rng.int(3, 5),
      energy: w === 0 ? null : rng.int(2, 5),
      hunger: w === 0 ? null : rng.int(2, 4),
      sleep: w === 0 ? null : rng.int(2, 5),
      soreness: w === 0 ? null : rng.int(2, 4),
      mood: w === 0 ? null : rng.int(3, 5),
      note: w === 0 ? '' : rng.pick([
        'Good week. Sleep was the weak point.',
        'Travel Thursday and Friday, made up Saturday.',
        'Legs felt heavy all week but the sessions went in.',
        'Best week in a while.',
      ]),
      submittedAt: w === 0 ? null : Date.parse(`${addDays(weekStart, 6)}T19:00:00Z`),
      coachReply: w > 1 && rng.chance(0.6) ? 'Noted — keeping volume where it is and we push again next week.' : null,
      coachRepliedAt: w > 1 ? Date.parse(`${addDays(weekStart, 7)}T09:00:00Z`) : null,
      safetyEscalated: false,
      safetySignals: [],
    })
    .run();
}

console.log('  progress, habits, nutrition');

/* ============================================================================
   Gamification
   ========================================================================= */

for (const a of ACHIEVEMENTS_SEED) {
  db.insert(schema.achievements)
    .values({
      id: `ach_${a.code}`,
      code: a.code,
      name: a.name,
      description: a.description,
      tier: a.tier,
      criteria: {},
    })
    .run();
}

for (const m of membersSeeded) {
  const dates = db
    .select({ startedAt: schema.workouts.startedAt })
    .from(schema.workouts)
    .where(sql`${schema.workouts.memberId} = ${m.memberId}`)
    .all()
    .map((r) => isoDate(r.startedAt, TZ));

  const streak = computeStreak({ sessionDates: dates, today: TODAY, weeklyTarget: 4, restDaysAllowed: 2 });

  db.insert(schema.streaksTable)
    .values({
      memberId: m.memberId,
      tenantId,
      current: streak.current,
      longest: streak.longest,
      weeklyTarget: 4,
      restDaysAllowed: 2,
      lastSessionOn: streak.lastSessionOn,
      updatedAt: NOW,
    })
    .run();

  // XP from the sessions that actually happened, so the ledger reconciles.
  dates.forEach((d, index) => {
    db.insert(schema.xpLedger)
      .values({
        id: id('xpl'),
        tenantId,
        memberId: m.memberId,
        delta: XP_AWARDS.workout_completed,
        reason: 'workout_completed',
        refType: 'workout',
        refId: `${m.memberId}-${d}-${index}`,
        isCorrection: false,
        at: Date.parse(`${d}T20:00:00Z`),
      })
      .onConflictDoNothing()
      .run();
  });

  for (const code of ['first_session', 'ten_sessions'] as const) {
    if (dates.length >= (code === 'first_session' ? 1 : 10)) {
      db.insert(schema.memberAchievements)
        .values({
          id: id('mac'),
          tenantId,
          memberId: m.memberId,
          achievementId: `ach_${code}`,
          earnedAt: NOW - rng.int(20, 300) * DAY,
        })
        .onConflictDoNothing()
        .run();
    }
  }
}

// Top the demo member up so the level sits at Tiger, matching the prototype.
db.insert(schema.xpLedger)
  .values({
    id: id('xpl'),
    tenantId,
    memberId: demoMember.memberId,
    delta: 3200,
    reason: 'historical_import',
    refType: 'import',
    refId: 'legacy-2025',
    isCorrection: false,
    at: NOW - 200 * DAY,
  })
  .run();

const challengeId = id('chl');
db.insert(schema.challenges)
  .values({
    id: challengeId,
    tenantId,
    branchId: 'br_kor',
    name: 'Deep Water Challenge',
    description: 'A team target across the whole month. Ranked on sessions attended — not on what you lifted.',
    metric: 'team_sessions',
    metricLabel: 'sessions',
    startsOn: addDays(TODAY, -26),
    endsOn: addDays(TODAY, 4),
    visibility: 'branch',
    teamMode: true,
    teamTarget: 180,
    rules: [
      'Every logged session at Koramangala counts once.',
      'Ranked on sessions attended. Volume lifted and body metrics are never ranked.',
      'Join at any point — scores are compared on rate, so a late start is not a loss.',
      'You can keep your name off the board and still take part.',
    ],
    rewardLabel: '₹1,000 store credit each for the winning squad',
    createdAt: NOW - 30 * DAY,
  })
  .run();

const contenders = rng.shuffle(membersSeeded.filter((m) => m.branchId === 'br_kor')).slice(0, 22);
const boardScores = new Map<string, number>([
  [demoMember.memberId, 4610],
]);

for (const m of contenders) {
  if (m.memberId === demoMember.memberId) continue;
  boardScores.set(m.memberId, rng.int(2100, 4900));
}
boardScores.set(contenders[0]?.memberId ?? demoMember.memberId, 4820);

for (const [memberId, score] of boardScores) {
  db.insert(schema.challengeParticipants)
    .values({
      id: id('chp'),
      tenantId,
      challengeId,
      memberId,
      teamId: rng.pick(['team_reef', 'team_trench', 'team_depot']),
      rawCount: Math.round(score / 260),
      score,
      joinedAt: NOW - rng.int(5, 26) * DAY,
      anonymous: rng.chance(0.12),
      flagged: false,
    })
    .onConflictDoNothing()
    .run();
}

// The demo member's sample referrals share one code. It is not written to
// members.referral_code (unique per gym since S06): test fixtures copy seeded
// member rows, and staff make a member's code from the profile when needed.
const demoReferralCode = referralCode(demoMember.firstName);
db.insert(schema.referrals)
  .values([
    {
      id: id('ref'),
      tenantId,
      memberId: demoMember.memberId,
      code: demoReferralCode,
      inviteeName: 'Karan S.',
      inviteeContact: 'karan@example.com',
      state: 'joined',
      rewardMinor: 50_000,
      rewardPaidAt: NOW - 40 * DAY,
      expiresOn: addDays(TODAY, 60),
      deviceFingerprint: null,
      suspiciousReason: null,
      createdAt: NOW - 50 * DAY,
    },
    {
      id: id('ref'),
      tenantId,
      memberId: demoMember.memberId,
      code: demoReferralCode,
      inviteeName: 'Ritu P.',
      inviteeContact: 'ritu@example.com',
      state: 'joined',
      rewardMinor: 50_000,
      rewardPaidAt: null,
      expiresOn: addDays(TODAY, 60),
      deviceFingerprint: null,
      suspiciousReason: null,
      createdAt: NOW - 18 * DAY,
    },
    {
      id: id('ref'),
      tenantId,
      memberId: demoMember.memberId,
      code: demoReferralCode,
      inviteeName: 'Sahil M.',
      inviteeContact: '+91 98765 43210',
      state: 'invited',
      rewardMinor: 50_000,
      rewardPaidAt: null,
      expiresOn: addDays(TODAY, 60),
      deviceFingerprint: null,
      suspiciousReason: null,
      createdAt: NOW - 4 * DAY,
    },
  ])
  .run();

console.log('  gamification');

/* ============================================================================
   Community, messaging, media
   ========================================================================= */

const FEED = [
  {
    member: membersSeeded.find((m) => m.name.startsWith('Meera'))!,
    kind: 'pr',
    badge: 'PR',
    body: 'Deadlift 120 kg × 5. Took four months to get back here after the knee thing.',
    hoursAgo: 0.7,
    kudos: 24,
  },
  {
    member: membersSeeded.find((m) => m.name.startsWith('Rhea'))!,
    kind: 'text',
    badge: null,
    body: 'Six weeks of the 6:30 HIIT and I no longer want to lie down afterwards. Progress.',
    hoursAgo: 5,
    kudos: 11,
  },
  {
    member: membersSeeded.find((m) => m.name.startsWith('Siddharth'))!,
    kind: 'workout',
    badge: null,
    body: 'First full pull day without dropping a set. Rows finally clicking.',
    hoursAgo: 26,
    kudos: 8,
  },
  {
    member: membersSeeded.find((m) => m.name.startsWith('Nikita'))!,
    kind: 'text',
    badge: null,
    body: 'Anyone else find the 8pm boxing class the best hour of the week?',
    hoursAgo: 40,
    kudos: 15,
  },
];

for (const post of FEED) {
  if (!post.member) continue;
  const postId = id('pst');
  db.insert(schema.posts)
    .values({
      id: postId,
      tenantId,
      branchId: post.member.branchId,
      memberId: post.member.memberId,
      staffId: null,
      authorKind: 'member',
      kind: post.kind,
      body: post.body,
      badge: post.badge,
      refType: null,
      refId: null,
      visibility: 'branch',
      state: 'visible',
      kudosCount: post.kudos,
      commentCount: post.kind === 'pr' ? 3 : 0,
      createdAt: NOW - post.hoursAgo * HOUR,
      deletedAt: null,
    })
    .run();

  if (post.kind === 'pr') {
    for (const body of [
      'That is a proper comeback. Well done.',
      'Strong. What did the rehab block look like?',
      'Four months of doing the boring bits right.',
    ]) {
      db.insert(schema.comments)
        .values({
          id: id('cmt'),
          tenantId,
          postId,
          memberId: rng.pick(membersSeeded).memberId,
          body,
          state: 'visible',
          createdAt: NOW - post.hoursAgo * HOUR + rng.int(5, 90) * MINUTE,
          deletedAt: null,
        })
        .run();
    }
  }
}

db.insert(schema.posts)
  .values({
    id: id('pst'),
    tenantId,
    branchId: 'br_kor',
    memberId: null,
    staffId: owner.staffId,
    authorKind: 'gym',
    kind: 'announcement',
    body: 'Cycle studio is closed Sunday 10 August for floor work. Spin classes move to Studio 2 at the same times.',
    badge: null,
    refType: null,
    refId: null,
    visibility: 'branch',
    state: 'visible',
    kudosCount: 4,
    commentCount: 0,
    createdAt: NOW - 30 * HOUR,
    deletedAt: null,
  })
  .run();

/* S08: one SAMPLE gym-wide announcement and one open SAMPLE poll at
   Koramangala, so the member board and the console have something to show.
   Nobody has read or voted on them yet. */
db.insert(schema.posts)
  .values({
    id: 'pst_sample_s08_announcement',
    tenantId,
    branchId: null,
    memberId: null,
    staffId: owner.staffId,
    authorKind: 'gym',
    kind: 'announcement',
    body: 'SAMPLE announcement: new lockers are being fitted at every branch this month. Bring your own lock until then.',
    badge: null,
    refType: null,
    refId: null,
    visibility: 'gym',
    state: 'visible',
    kudosCount: 0,
    commentCount: 0,
    createdAt: NOW - 6 * HOUR,
    deletedAt: null,
  })
  .run();
db.insert(schema.polls)
  .values({
    id: 'pol_sample_s08',
    tenantId,
    branchId: 'br_kor',
    question: 'SAMPLE poll: which extra class time would you use?',
    closesAt: NOW + 7 * DAY,
    createdByUserId: owner.userId,
    createdAt: NOW - 4 * HOUR,
    withdrawnAt: null,
    withdrawnByUserId: null,
  })
  .run();
db.insert(schema.pollOptions)
  .values(
    ['6:00 am weekdays', '1:00 pm weekdays', '9:00 pm weekdays'].map((label, position) => ({
      id: `pop_sample_s08_${position}`,
      tenantId,
      pollId: 'pol_sample_s08',
      position,
      label,
    })),
  )
  .run();

/* S09 data exchange: SAMPLE rows only. A saved import mapping, one committed
   member import, a connection to the mock "other gym software" (schedule
   off, as every new connection starts), its first run and one open conflict
   on Rohit's surname, so the Data screens have something to show. */
db.insert(schema.dataImportMappings)
  .values({
    id: 'dim_sample_s09',
    tenantId,
    entity: 'members',
    name: 'SAMPLE legacy app members',
    externalSource: 'sample-legacy',
    mapping: { externalId: 'Member ID', firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Mobile' },
    planMap: {},
    stateMap: {},
    createdByUserId: owner.userId,
    createdAt: NOW - 3 * DAY,
    updatedAt: NOW - 3 * DAY,
  })
  .run();
db.insert(schema.dataImportRuns)
  .values({
    id: 'dir_sample_s09',
    tenantId,
    entity: 'members',
    branchId: 'br_kor',
    externalSource: 'sample-legacy',
    actorUserId: owner.userId,
    fileSha256: '0'.repeat(64),
    rowCount: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    rejected: 0,
    skipped: 0,
    rows: [],
    createdAt: NOW - 3 * DAY,
  })
  .run();
db.insert(schema.syncConnections)
  .values({
    id: 'syc_sample_s09',
    tenantId,
    adapter: 'mock_gym_software',
    label: 'SAMPLE other gym software',
    externalSource: 'sample-mock',
    branchId: 'br_kor',
    state: 'active',
    scheduleEnabled: false,
    planMap: {},
    lastSyncedAt: NOW - 2 * DAY,
    createdByUserId: owner.userId,
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
  })
  .run();
db.insert(schema.syncRuns)
  .values({
    id: 'syr_sample_s09',
    tenantId,
    connectionId: 'syc_sample_s09',
    trigger: 'manual',
    state: 'succeeded',
    actorUserId: owner.userId,
    counts: { conflicts: 1 },
    problems: [],
    error: null,
    startedAt: NOW - 2 * DAY,
    finishedAt: NOW - 2 * DAY + 2_000,
  })
  .run();
db.insert(schema.syncConflicts)
  .values({
    id: 'syx_sample_s09',
    tenantId,
    connectionId: 'syc_sample_s09',
    entity: 'members',
    externalId: 'SAMPLE-1001',
    localId: graceMember.memberId,
    reason: 'first_link',
    fields: [{ field: 'lastName', base: null, ours: 'Bhaskar', theirs: 'Bhasker' }],
    theirs: { externalId: 'SAMPLE-1001', firstName: 'Rohit', lastName: 'Bhasker' },
    state: 'open',
    resolution: null,
    resolvedByUserId: null,
    resolvedAt: null,
    runId: 'syr_sample_s09',
    createdAt: NOW - 2 * DAY,
  })
  .run();

const coachConversationId = id('cnv');
db.insert(schema.conversations)
  .values({
    id: coachConversationId,
    tenantId,
    kind: 'coach',
    title: coachRehan.name,
    memberId: demoMember.memberId,
    staffId: coachRehan.staffId,
    ticketId: null,
    state: 'open',
    muted: false,
    lastMessageAt: NOW - 2 * HOUR,
    createdAt: NOW - 300 * DAY,
    branchId: 'br_kor',
    topic: 'training',
    assignedStaffId: coachRehan.staffId,
    staffReadAt: NOW - 2 * HOUR,
    startedBy: 'staff',
  })
  .run();

const THREAD: Array<[string, 'coach' | 'member', number]> = [
  ['How did the squat session land on Tuesday?', 'coach', 72],
  ['Solid. Last set was an honest 8, no grinding.', 'member', 71],
  ['Good. Leaving the load there one more week then.', 'coach', 70],
  [
    'Bench felt easy last week — I have moved sets 3 and 4 to 65 kg. Keep the last rep clean and tell me the RPE.',
    'coach',
    2,
  ],
];

for (const [body, who, hoursAgo] of THREAD) {
  db.insert(schema.messages)
    .values({
      id: id('msg'),
      tenantId,
      conversationId: coachConversationId,
      senderUserId: who === 'coach' ? coachRehan.userId : demoMember.userId,
      senderName: who === 'coach' ? coachRehan.name : demoMember.name,
      senderRole: who === 'coach' ? 'trainer' : 'member',
      body,
      attachments: [],
      state: 'read',
      clientId: null,
      createdAt: NOW - hoursAgo * HOUR,
      readAt: NOW - hoursAgo * HOUR + 20 * MINUTE,
      safetyFlagged: false,
    })
    .run();
}

const receptionConversationId = id('cnv');
db.insert(schema.conversations)
  .values({
    id: receptionConversationId,
    tenantId,
    kind: 'reception',
    title: 'Koramangala reception',
    memberId: demoMember.memberId,
    staffId: reception.staffId,
    ticketId: null,
    state: 'open',
    muted: false,
    lastMessageAt: NOW - 5 * DAY,
    createdAt: NOW - 30 * DAY,
    branchId: 'br_kor',
    topic: 'membership',
    assignedStaffId: reception.staffId,
    staffReadAt: NOW - 5 * DAY,
    startedBy: 'member',
  })
  .run();

db.insert(schema.messages)
  .values({
    id: id('msg'),
    tenantId,
    conversationId: receptionConversationId,
    senderUserId: reception.userId,
    senderName: reception.name,
    senderRole: 'reception',
    body: 'Your guest pass for Saturday is on the system. Just bring them to the desk.',
    attachments: [],
    state: 'read',
    clientId: null,
    createdAt: NOW - 5 * DAY,
    readAt: NOW - 5 * DAY + HOUR,
    safetyFlagged: false,
  })
  .run();

db.insert(schema.tickets)
  .values([
    {
      id: id('tkt'),
      tenantId,
      branchId: 'br_kor',
      memberId: demoMember.memberId,
      reference: 'SUP-1042',
      category: 'facility',
      subject: 'Shower 3 running cold',
      priority: 'normal',
      state: 'resolved',
      assigneeId: reception.staffId,
      slaDueAt: NOW - 8 * DAY,
      resolution: 'Thermostat replaced on 30 July.',
      anonymous: false,
      escalated: false,
      openedAt: NOW - 10 * DAY,
      lastUpdateAt: NOW - 8 * DAY,
      closedAt: NOW - 8 * DAY,
    },
    {
      id: id('tkt'),
      tenantId,
      branchId: 'br_kor',
      memberId: rng.pick(membersSeeded).memberId,
      reference: 'SUP-1051',
      category: 'billing',
      subject: 'Charged twice in July',
      priority: 'high',
      state: 'open',
      assigneeId: null,
      slaDueAt: NOW + 4 * HOUR,
      resolution: null,
      anonymous: false,
      escalated: false,
      openedAt: NOW - 20 * HOUR,
      lastUpdateAt: NOW - 20 * HOUR,
      closedAt: null,
    },
    {
      id: id('tkt'),
      tenantId,
      branchId: 'br_ind',
      memberId: null,
      reference: 'SUP-1053',
      category: 'complaint',
      subject: 'Conduct in the free weights area',
      priority: 'urgent',
      state: 'open',
      assigneeId: owner.staffId,
      slaDueAt: NOW + 2 * HOUR,
      resolution: null,
      anonymous: true,
      escalated: true,
      openedAt: NOW - 6 * HOUR,
      lastUpdateAt: NOW - 6 * HOUR,
      closedAt: null,
    },
  ])
  .run();

/* ============================================================================
   Support desk, feedback and retention — Phase 9 (PF-SUP)

   The tickets above predate Phase 9 and carry none of its columns, so they are
   back-filled here rather than rewritten in place, and four more are added so
   the queue opens on the states a desk actually has to work: one breaching its
   promise, one answered inside it, one waiting on the member, one settled.
   ========================================================================= */

{
  const seededTickets = db.select().from(schema.tickets).where(eq(schema.tickets.tenantId, tenantId)).all();
  for (const t of seededTickets) {
    const minutes = SUPPORT_RESPONSE_MINUTES[t.category] ?? 24 * 60;
    db.update(schema.tickets)
      .set({
        slaResponseMinutes: minutes,
        // The resolved one was answered comfortably; the open ones have not
        // been answered at all, which is what makes the breach visible.
        firstResponseAt: t.state === 'resolved' ? t.openedAt + 40 * MINUTE : null,
        resolvedAt: t.state === 'resolved' ? t.closedAt : null,
        resolvedBy: t.state === 'resolved' ? reception.name : null,
        escalatedAt: t.escalated ? t.openedAt : null,
        escalatedBy: t.escalated ? 'Raised by the member' : null,
        escalationReason: t.escalated ? 'Complaint' : null,
        vulnerabilityFlag: false,
        safetyCategories: null,
      })
      .where(eq(schema.tickets.id, t.id))
      .run();
  }

  const extraTickets = [
    {
      id: id('tkt'),
      branchId: 'br_kor',
      memberId: demoMember.memberId,
      reference: 'SUP-1054',
      category: 'class',
      subject: 'Booked spin class was cancelled twice',
      priority: 'high',
      state: 'open',
      assigneeId: null,
      // Promised twelve open hours, opened well over a day ago: breaching, and
      // the queue must lead with it.
      openedAt: NOW - 40 * HOUR,
      slaDueAt: NOW - 16 * HOUR,
      slaResponseMinutes: 12 * 60,
      firstResponseAt: null,
      resolution: null,
      resolvedAt: null,
      resolvedBy: null,
    },
    {
      id: id('tkt'),
      branchId: 'br_kor',
      memberId: rng.pick(membersSeeded).memberId,
      reference: 'SUP-1055',
      category: 'app',
      subject: 'Cannot see my workout history after the update',
      priority: 'normal',
      state: 'pending_member',
      assigneeId: reception.staffId,
      openedAt: NOW - 30 * HOUR,
      slaDueAt: NOW + 18 * HOUR,
      slaResponseMinutes: 48 * 60,
      // Answered inside the promise — the shape the desk should be judged on.
      firstResponseAt: NOW - 27 * HOUR,
      resolution: null,
      resolvedAt: null,
      resolvedBy: null,
    },
    {
      id: id('tkt'),
      branchId: 'br_hsr',
      memberId: rng.pick(membersSeeded).memberId,
      reference: 'SUP-1056',
      category: 'membership',
      subject: 'Cancelling — moving cities next month',
      priority: 'normal',
      state: 'pending_staff',
      assigneeId: branchManager.staffId,
      openedAt: NOW - 9 * HOUR,
      slaDueAt: NOW + 15 * HOUR,
      slaResponseMinutes: 24 * 60,
      firstResponseAt: NOW - 8 * HOUR,
      resolution: null,
      resolvedAt: null,
      resolvedBy: null,
    },
    {
      id: id('tkt'),
      branchId: 'br_ind',
      memberId: rng.pick(membersSeeded).memberId,
      reference: 'SUP-1057',
      category: 'facility',
      subject: 'Locker room bench loose',
      priority: 'normal',
      state: 'closed',
      assigneeId: branchManager.staffId,
      openedAt: NOW - 14 * DAY,
      slaDueAt: NOW - 13 * DAY,
      slaResponseMinutes: 24 * 60,
      firstResponseAt: NOW - 13 * DAY - 2 * HOUR,
      resolution: 'Bench re-bolted and checked by maintenance.',
      resolvedAt: NOW - 12 * DAY,
      resolvedBy: branchManager.name,
    },
  ] as const;

  for (const t of extraTickets) {
    db.insert(schema.tickets)
      .values({
        id: t.id,
        tenantId,
        branchId: t.branchId,
        memberId: t.memberId,
        reference: t.reference,
        category: t.category,
        subject: t.subject,
        priority: t.priority,
        state: t.state,
        assigneeId: t.assigneeId,
        slaDueAt: t.slaDueAt,
        slaResponseMinutes: t.slaResponseMinutes,
        firstResponseAt: t.firstResponseAt,
        resolution: t.resolution,
        resolvedAt: t.resolvedAt,
        resolvedBy: t.resolvedBy,
        anonymous: false,
        escalated: false,
        escalatedAt: null,
        escalatedBy: null,
        escalationReason: null,
        reopenCount: 0,
        vulnerabilityFlag: false,
        safetyCategories: null,
        openedAt: t.openedAt,
        lastUpdateAt: t.firstResponseAt ?? t.openedAt,
        closedAt: t.state === 'closed' ? t.resolvedAt : null,
      })
      .run();

    // Every ticket carries a conversation, because that is the one place the
    // member and the desk read the same history.
    const conversationId = id('cnv');
    db.insert(schema.conversations)
      .values({
        id: conversationId,
        tenantId,
        kind: 'support',
        title: `${t.reference} · ${t.subject}`,
        memberId: t.memberId,
        staffId: t.assigneeId,
        ticketId: t.id,
        state: t.state === 'closed' ? 'closed' : 'open',
        muted: false,
        lastMessageAt: t.firstResponseAt ?? t.openedAt,
        createdAt: t.openedAt,
      })
      .run();

    db.insert(schema.messages)
      .values({
        id: id('msg'),
        tenantId,
        conversationId,
        senderUserId: 'seed',
        senderName: 'Member',
        senderRole: 'member',
        body: t.subject,
        attachments: [],
        state: 'read',
        clientId: null,
        createdAt: t.openedAt,
        readAt: t.openedAt,
        safetyFlagged: false,
      })
      .run();

    if (t.firstResponseAt) {
      db.insert(schema.messages)
        .values({
          id: id('msg'),
          tenantId,
          conversationId,
          senderUserId: 'seed',
          senderName: reception.name,
          senderRole: 'reception',
          body: 'Thanks for flagging this — looking into it now and I will come back to you today.',
          attachments: [],
          state: 'read',
          clientId: null,
          createdAt: t.firstResponseAt,
          readAt: null,
          safetyFlagged: false,
        })
        .run();
    }
  }

  // The immutable timeline for every ticket in the tenant, including the three
  // that predate Phase 9 — a record that starts mid-history is not a record.
  for (const t of db.select().from(schema.tickets).where(eq(schema.tickets.tenantId, tenantId)).all()) {
    db.insert(schema.ticketEvents)
      .values({
        id: id('tev'),
        tenantId,
        ticketId: t.id,
        kind: 'opened',
        actorId: null,
        actorName: t.anonymous ? 'Anonymous' : 'Member',
        actorRole: 'member',
        summary: `${t.reference} opened: ${t.subject}`,
        detail: { category: t.category, priority: t.priority },
        messageId: null,
        at: t.openedAt,
      })
      .run();
    if (t.firstResponseAt) {
      db.insert(schema.ticketEvents)
        .values({
          id: id('tev'),
          tenantId,
          ticketId: t.id,
          kind: 'replied',
          actorId: t.assigneeId,
          actorName: reception.name,
          actorRole: 'reception',
          summary: `${reception.name} replied to the member`,
          detail: { firstResponse: true },
          messageId: null,
          at: t.firstResponseAt,
        })
        .run();
    }
    if (t.resolvedAt) {
      db.insert(schema.ticketEvents)
        .values({
          id: id('tev'),
          tenantId,
          ticketId: t.id,
          kind: 'resolved',
          actorId: t.assigneeId,
          actorName: t.resolvedBy ?? reception.name,
          actorRole: 'reception',
          summary: `Resolved: ${t.resolution ?? 'closed off'}`,
          detail: null,
          messageId: null,
          at: t.resolvedAt,
        })
        .run();
    }
  }

  /* — Feedback (PF-SUP-002). Enough NPS and CSAT to clear the reporting floor,
       a spread of class and trainer ratings, and real cancellation reasons —
       the one report that changes what a gym does next quarter. — */

  const NPS_SCORES = [10, 9, 9, 8, 7, 10, 6, 9, 4, 10, 8, 9, 3, 10, 9, 7, 10, 2];
  for (const [i, score] of NPS_SCORES.entries()) {
    const m = membersSeeded[i % membersSeeded.length]!;
    db.insert(schema.feedback)
      .values({
        id: id('fbk'),
        tenantId,
        branchId: rng.pick(['br_kor', 'br_ind', 'br_hsr']),
        memberId: score <= 4 && i % 3 === 0 ? null : m.memberId,
        kind: 'nps',
        score,
        comment:
          score >= 9
            ? 'Staff know my name and the kit is never broken.'
            : score <= 4
              ? 'Too crowded at 7pm and the showers are hit and miss.'
              : '',
        // A detractor is exactly who most wants to answer without their name on it.
        anonymous: score <= 4 && i % 3 === 0,
        subjectType: null,
        subjectId: null,
        subjectLabel: null,
        ticketId: null,
        createdAt: NOW - rng.int(1, 80) * DAY,
      })
      .run();
  }

  const CSAT_SCORES = [5, 4, 5, 3, 5, 4, 4, 5, 2, 5, 4, 5];
  for (const [i, score] of CSAT_SCORES.entries()) {
    db.insert(schema.feedback)
      .values({
        id: id('fbk'),
        tenantId,
        branchId: 'br_kor',
        memberId: membersSeeded[(i + 3) % membersSeeded.length]!.memberId,
        kind: 'csat',
        score,
        comment: score <= 2 ? 'Took three messages to get an answer.' : '',
        anonymous: false,
        subjectType: 'ticket',
        subjectId: null,
        subjectLabel: 'Support interaction',
        ticketId: null,
        createdAt: NOW - rng.int(1, 45) * DAY,
      })
      .run();
  }

  for (let i = 0; i < 14; i += 1) {
    const session = rng.pick(sessionsSeeded);
    db.insert(schema.feedback)
      .values({
        id: id('fbk'),
        tenantId,
        branchId: session.branchId,
        memberId: membersSeeded[(i * 5) % membersSeeded.length]!.memberId,
        kind: i % 3 === 0 ? 'trainer' : 'class',
        score: rng.pick([5, 5, 4, 4, 4, 3, 5]),
        comment: i % 4 === 0 ? 'Great energy, would book again.' : '',
        anonymous: false,
        subjectType: i % 3 === 0 ? 'staff' : 'class_session',
        subjectId: session.id,
        subjectLabel: session.name,
        ticketId: null,
        createdAt: NOW - rng.int(1, 60) * DAY,
      })
      .run();
  }

  const CANCELLATION_REASONS = [
    'Moving away from the area',
    'Too expensive',
    'Moving away from the area',
    'Not using it enough',
    'Too expensive',
    'Injury',
    'Not using it enough',
    'Moving away from the area',
    'Joined a gym closer to work',
  ];
  for (const [i, reason] of CANCELLATION_REASONS.entries()) {
    db.insert(schema.feedback)
      .values({
        id: id('fbk'),
        tenantId,
        branchId: rng.pick(['br_kor', 'br_ind', 'br_hsr']),
        memberId: membersSeeded[(i * 7) % membersSeeded.length]!.memberId,
        kind: 'cancellation',
        score: null,
        comment: reason,
        anonymous: false,
        subjectType: 'membership',
        subjectId: null,
        subjectLabel: null,
        ticketId: null,
        createdAt: NOW - rng.int(2, 120) * DAY,
      })
      .run();
  }

  /* — Interventions (PF-SUP-004). Enough closed ones on one action to clear
       the three-case floor that lets a retention rate be reported at all, and
       one still open so the screen opens on work rather than on history. — */

  const INTERVENTIONS: Array<{
    action: string;
    outcome: string | null;
    state: string;
    daysAgo: number;
    score: number;
    band: string;
  }> = [
    { action: 'call', outcome: 'retained', state: 'done', daysAgo: 60, score: 62, band: 'high' },
    { action: 'call', outcome: 'retained', state: 'done', daysAgo: 48, score: 71, band: 'high' },
    { action: 'call', outcome: 'churned', state: 'done', daysAgo: 40, score: 78, band: 'high' },
    { action: 'call', outcome: 'no_contact', state: 'done', daysAgo: 33, score: 58, band: 'high' },
    { action: 'coach_checkin', outcome: 'retained', state: 'done', daysAgo: 27, score: 34, band: 'watch' },
    { action: 'coach_checkin', outcome: 'false_positive', state: 'dismissed', daysAgo: 21, score: 30, band: 'watch' },
    { action: 'offer_review', outcome: 'churned', state: 'done', daysAgo: 15, score: 66, band: 'high' },
    { action: 'call', outcome: null, state: 'open', daysAgo: 1, score: 69, band: 'high' },
  ];

  for (const [i, plan] of INTERVENTIONS.entries()) {
    const m = membersSeeded[(i * 11) % membersSeeded.length]!;
    const created = NOW - plan.daysAgo * DAY;
    db.insert(schema.interventions)
      .values({
        id: id('itv'),
        tenantId,
        branchId: 'br_kor',
        memberId: m.memberId,
        ticketId: null,
        riskScoreAtCreation: plan.score,
        riskBandAtCreation: plan.band,
        riskReasonsAtCreation: [
          { code: 'attendance_drop', label: 'Attendance down on their own norm', points: 20 },
          { code: 'absent_10', label: 'Not seen for 12 days', points: 14 },
        ],
        recommendedAction:
          plan.band === 'high'
            ? 'A personal call from someone they know, this week. Not an automated message.'
            : 'Have their coach check in. Ask what changed rather than pitching anything.',
        action: plan.action,
        note: '',
        assigneeId: reception.staffId,
        assigneeName: reception.name,
        dueAt: created + 3 * DAY,
        state: plan.state,
        outcome: plan.outcome,
        outcomeNote: plan.outcome === 'false_positive' ? 'Was on holiday, back in this week.' : null,
        createdBy: branchManager.name,
        createdAt: created,
        completedAt: plan.state === 'open' ? null : created + 2 * DAY,
      })
      .run();
  }
}

console.log('  support tickets, feedback, interventions');

for (const asset of MEDIA_SEED) {
  db.insert(schema.mediaAssets)
    .values({
      id: id('med'),
      tenantId,
      title: asset.title,
      category: asset.category,
      trainerName: asset.trainer,
      durationSec: asset.min * 60,
      level: asset.level,
      equipment: rng.pick([[], ['Dumbbells'], ['Mat'], ['Rower']]),
      posterColor: rng.pick(['#0b2331', '#123243', '#0e2c3c', '#102a38']),
      hasCaptions: rng.chance(0.8),
      requiredProductKinds: rng.chance(0.3) ? ['membership', 'digital'] : [],
      // Video quota is zero on this plan; the library still lists and explains.
      playbackUrl: null,
      publishedAt: NOW - rng.int(5, 200) * DAY,
      expiresAt: null,
    })
    .run();
}

db.insert(schema.usageMeters)
  .values([
    { id: id('usg'), tenantId, meter: 'video_minutes', period: TODAY.slice(0, 7), used: 0, limitValue: 0, updatedAt: NOW },
    { id: id('usg'), tenantId, meter: 'sms', period: TODAY.slice(0, 7), used: 418, limitValue: 2000, updatedAt: NOW },
    { id: id('usg'), tenantId, meter: 'ai_calls', period: TODAY.slice(0, 7), used: 62, limitValue: 500, updatedAt: NOW },
  ])
  .run();

console.log('  community, messaging, media');

/* ============================================================================
   Leads, store, facility, notifications
   ========================================================================= */

const LEAD_SOURCES = ['walk_in', 'web_form', 'referral', 'campaign', 'trial', 'call'] as const;
const LEAD_STAGES = ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'nurture', 'won', 'lost'] as const;

for (let i = 0; i < 34; i++) {
  const stage = rng.pick(LEAD_STAGES);
  const createdAt = NOW - rng.int(1, 60) * DAY;
  const lastTouched = rng.chance(0.75) ? createdAt + rng.int(1, 40) * HOUR : null;
  const leadId = id('led');
  const name = `${rng.pick(['Aarav', 'Isha', 'Kabir', 'Myra', 'Reyansh', 'Saanvi', 'Vivaan', 'Diya', 'Advik', 'Anika'])} ${rng.pick(['Sharma', 'Rao', 'Nair', 'Patel', 'Bose', 'Khanna', 'Jain'])}`;
  const phone = `+91 9${rng.int(100000000, 899999999)}`;

  db.insert(schema.leads)
    .values({
      id: leadId,
      tenantId,
      branchId: rng.pick(BRANCHES).id,
      name,
      phone,
      email: `${name.split(' ')[0]!.toLowerCase()}@example.com`,
      phoneNormalized: normalizePhone(phone),
      emailNormalized: normalizeEmail(`${name.split(' ')[0]!.toLowerCase()}@example.com`),
      source: rng.pick(LEAD_SOURCES),
      campaign: rng.chance(0.4) ? rng.pick(['aug-transformation', 'google-search', 'insta-reels']) : null,
      stage,
      ownerId: rng.chance(0.8) ? rng.pick([reception.staffId, ...TRAINERS.map((t) => t.staffId)]) : null,
      expectedValueMinor: rng.pick([299_900, 2_499_00, 599_900]),
      nextActionAt: stage === 'won' || stage === 'lost' ? null : NOW + rng.int(-72, 96) * HOUR,
      nextActionLabel: stage === 'won' || stage === 'lost' ? null : rng.pick(['Call back', 'Send plan options', 'Book a tour', 'Follow up on trial']),
      lastTouchedAt: lastTouched,
      lossReason: stage === 'lost' ? rng.pick(['Price', 'Moved away', 'Chose another gym', 'No response']) : null,
      convertedMemberId: null,
      duplicateOfId: null,
      tags: [],
      createdAt,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.leadActivities)
    .values({
      id: id('lac'),
      tenantId,
      leadId,
      kind: 'note',
      body: rng.pick([
        'Walked in asking about evening classes.',
        'Wants to start after their exams finish.',
        'Comparing us with the place across the road.',
        'Referred by an existing member.',
      ]),
      actorId: reception.staffId,
      actorName: reception.name,
      fromStage: null,
      toStage: null,
      at: createdAt + HOUR,
    })
    .run();
}

const SUPPLIERS = [
  { name: 'Bengaluru Sports Nutrition', contact: 'Ravi Iyer', email: 'ravi@bsn.example', lead: 5 },
  { name: 'Coastal Apparel Works', contact: 'Meera Shetty', email: 'meera@coastal.example', lead: 12 },
] as const;

const supplierIds = SUPPLIERS.map((sup) => {
  const supplierId = id('sup');
  db.insert(schema.suppliers)
    .values({
      id: supplierId,
      tenantId,
      name: sup.name,
      contactName: sup.contact,
      email: sup.email,
      phone: `+9198${rng.int(10000000, 99999999)}`,
      leadTimeDays: sup.lead,
      active: true,
      createdAt: NOW - 300 * DAY,
    })
    .run();
  return supplierId;
});

/** The whey tubs are one product in two flavours; the tee is one in three
 *  sizes. Everything else is a single-variant product. */
const groupFor = new Map<string, string>();
for (const [groupName, category] of [
  ['Shark Whey 1kg', 'Supplements'],
  ['Shark Tee', 'Apparel'],
] as const) {
  const groupId = id('grp');
  db.insert(schema.retailProductGroups)
    .values({
      id: groupId,
      tenantId,
      name: groupName,
      category,
      supplierId: category === 'Apparel' ? (supplierIds[1] ?? null) : (supplierIds[0] ?? null),
      active: true,
      createdAt: NOW - 300 * DAY,
    })
    .run();
  groupFor.set(groupName, groupId);
}

const TEE_SIZES = ['S', 'M', 'L'] as const;
const productIdsByCategory = new Map<string, string[]>();
const allProductIds: Array<{ id: string; name: string; price: number; cost: number }> = [];

RETAIL.forEach((p, retailIndex) => {
  const productId = id('rtl');
  const isWhey = p.name.startsWith('Shark Whey');
  const isTee = p.name.startsWith('Shark Tee');
  db.insert(schema.retailProducts)
    .values({
      id: productId,
      tenantId,
      name: isWhey ? 'Shark Whey 1kg' : isTee ? 'Shark Tee' : p.name,
      sku: p.sku,
      barcode: `890${rng.int(1000000000, 9999999999)}`,
      category: p.category,
      groupId: isWhey ? (groupFor.get('Shark Whey 1kg') ?? null) : isTee ? (groupFor.get('Shark Tee') ?? null) : null,
      variantName: isWhey ? (p.name.includes('Chocolate') ? 'Chocolate' : 'Vanilla') : isTee ? 'Black · M' : '',
      supplierId: p.category === 'Apparel' ? (supplierIds[1] ?? null) : (supplierIds[0] ?? null),
      priceMinor: p.price,
      costMinor: p.cost,
      taxRateBp: 1800,
      reorderAt: 6,
      active: true,
      createdAt: NOW - 200 * DAY,
    })
    .run();

  allProductIds.push({
    id: productId,
    name: isWhey
      ? `Shark Whey 1kg — ${p.name.includes('Chocolate') ? 'Chocolate' : 'Vanilla'}`
      : isTee
        ? 'Shark Tee — Black · M'
        : p.name,
    price: p.price,
    cost: p.cost,
  });
  const bucket = productIdsByCategory.get(p.category) ?? [];
  bucket.push(productId);
  productIdsByCategory.set(p.category, bucket);

  // The remaining tee sizes, so the variant model has something to show.
  if (isTee) {
    for (const size of TEE_SIZES) {
      if (size === 'M') continue;
      const variantId = id('rtl');
      db.insert(schema.retailProducts)
        .values({
          id: variantId,
          tenantId,
          name: 'Shark Tee',
          sku: `${p.sku}-${size}`,
          barcode: `890${rng.int(1000000000, 9999999999)}`,
          category: p.category,
          groupId: groupFor.get('Shark Tee') ?? null,
          variantName: `Black · ${size}`,
          supplierId: supplierIds[1] ?? null,
          priceMinor: p.price,
          costMinor: p.cost,
          taxRateBp: 1800,
          reorderAt: 6,
          active: true,
          createdAt: NOW - 200 * DAY,
        })
        .run();
      allProductIds.push({ id: variantId, name: `Shark Tee — Black · ${size}`, price: p.price, cost: p.cost });
      for (const b of BRANCHES) {
        db.insert(schema.stockLedger)
          .values({
            id: id('stk'),
            tenantId,
            branchId: b.id,
            productId: variantId,
            delta: rng.int(8, 24),
            reason: 'purchase',
            refType: null,
            refId: null,
            actorName: reception.name,
            note: 'Opening stock',
            unitCostMinor: p.cost,
            negativeOverride: false,
            overrideReason: null,
            at: NOW - 200 * DAY,
          })
          .run();
      }
    }
  }

  for (const b of BRANCHES) {
    // Opening stock always exceeds what is sold below. Stock drifting
    // negative in the demo would contradict PF-POS-004, the rule that
    // on-hand only goes under zero with an explicit override.
    const opening = rng.int(60, 140);
    db.insert(schema.stockLedger)
      .values({
        id: id('stk'),
        tenantId,
        branchId: b.id,
        productId,
        delta: opening,
        reason: 'purchase',
        refType: null,
        refId: null,
        actorName: reception.name,
        note: 'Opening stock',
        unitCostMinor: p.cost,
        negativeOverride: false,
        overrideReason: null,
        at: NOW - 200 * DAY,
      })
      .run();

    // Every fifth product is deliberately left under its reorder threshold so
    // the low-stock report and the reorder badge have real rows to show.
    const target = retailIndex % 5 === 0 ? rng.int(0, 5) : rng.int(20, 70);
    const sold = Math.max(1, opening - target);
    db.insert(schema.stockLedger)
      .values({
        id: id('stk'),
        tenantId,
        branchId: b.id,
        productId,
        delta: -sold,
        reason: 'sale',
        refType: null,
        refId: null,
        actorName: reception.name,
        note: null,
        at: NOW - rng.int(1, 60) * DAY,
      })
      .run();
  }
});

/* A day of trading, so the register does not open empty: ordinary sales, one
   settled on mixed tender, one refunded, and a transfer still in the van. */
{
  const till = STAFF_SEED.length ? reception : reception;
  let orderSeq = 0;

  for (const b of BRANCHES) {
    const salesToday = rng.int(4, 7);
    for (let i = 0; i < salesToday; i += 1) {
      orderSeq += 1;
      const orderId = id('pos');
      const at = NOW - rng.int(1, 10) * HOUR;
      const basket = rng.int(1, 3);
      // Only sell what the branch actually holds. The seed obeys the same rule
      // the service enforces, so the demo never opens with negative stock.
      const onHandHere = new Map(
        db
          .select({
            productId: schema.stockLedger.productId,
            qty: sql<number>`coalesce(sum(${schema.stockLedger.delta}), 0)`,
          })
          .from(schema.stockLedger)
          .where(eq(schema.stockLedger.branchId, b.id))
          .groupBy(schema.stockLedger.productId)
          .all()
          .map((r) => [r.productId, r.qty]),
      );
      const picks = [...allProductIds]
        .filter((candidate) => (onHandHere.get(candidate.id) ?? 0) >= 4)
        .sort(() => rng.int(0, 2) - 1)
        .slice(0, basket);
      if (picks.length === 0) continue;

      let subtotal = 0;
      let taxTotal = 0;
      let total = 0;
      const lines = picks.map((pick) => {
        const quantity = rng.int(1, 2);
        const gross = pick.price * quantity;
        const tax = Math.round((gross * 1800) / 10_000);
        subtotal += gross;
        taxTotal += tax;
        total += gross + tax;
        return { pick, quantity, gross, tax };
      });

      db.insert(schema.posOrders)
        .values({
          id: orderId,
          tenantId,
          branchId: b.id,
          reference: `SF-${TODAY.replaceAll('-', '')}-${String(orderSeq).padStart(4, '0')}`,
          memberId: i === 0 ? demoMember.memberId : null,
          subtotalMinor: subtotal,
          discountMinor: 0,
          taxMinor: taxTotal,
          totalMinor: total,
          state: 'paid',
          kind: 'sale',
          returnOfOrderId: null,
          voidReason: null,
          voidedAt: null,
          staffId: till.staffId,
          staffName: till.name,
          invoiceId: null,
          createdAt: at,
        })
        .run();

      for (const line of lines) {
        db.insert(schema.posOrderLines)
          .values({
            id: id('pol'),
            tenantId,
            orderId,
            productId: line.pick.id,
            name: line.pick.name,
            quantity: line.quantity,
            unitMinor: line.pick.price,
            taxRateBp: 1800,
            taxMinor: line.tax,
            discountMinor: 0,
            unitCostMinor: line.pick.cost,
            quantityReturned: 0,
            totalMinor: line.gross + line.tax,
          })
          .run();

        db.insert(schema.stockLedger)
          .values({
            id: id('stk'),
            tenantId,
            branchId: b.id,
            productId: line.pick.id,
            delta: -line.quantity,
            reason: 'sale',
            refType: 'pos_order',
            refId: orderId,
            actorName: till.name,
            note: null,
            unitCostMinor: null,
            negativeOverride: false,
            overrideReason: null,
            at,
          })
          .run();
      }

      // The second sale of each day is settled half cash, half card.
      if (i === 1) {
        const half = Math.floor(total / 2);
        db.insert(schema.posPayments)
          .values({ id: id('pay'), tenantId, orderId, method: 'cash', amountMinor: half, reference: '', at })
          .run();
        db.insert(schema.posPayments)
          .values({ id: id('pay'), tenantId, orderId, method: 'card', amountMinor: total - half, reference: 'VISA·4421', at })
          .run();
      } else {
        db.insert(schema.posPayments)
          .values({ id: id('pay'), tenantId, orderId, method: i % 2 === 0 ? 'upi' : 'card', amountMinor: total, reference: '', at })
          .run();
      }
    }
  }

  // One refund at the first branch, as a separate order pointing at the sale.
  const firstBranch = BRANCHES[0];
  if (firstBranch) {
    const sale = db
      .select()
      .from(schema.posOrders)
      .where(and(eq(schema.posOrders.branchId, firstBranch.id), eq(schema.posOrders.kind, 'sale')))
      .all()[0];
    const saleLine = sale
      ? db.select().from(schema.posOrderLines).where(eq(schema.posOrderLines.orderId, sale.id)).all()[0]
      : undefined;

    if (sale && saleLine) {
      const returnId = id('pos');
      const at = NOW - 30 * MINUTE;
      const refundTotal = saleLine.unitMinor + saleLine.taxMinor;
      db.insert(schema.posOrders)
        .values({
          id: returnId,
          tenantId,
          branchId: firstBranch.id,
          reference: `${sale.reference}-R`,
          memberId: sale.memberId,
          subtotalMinor: -saleLine.unitMinor,
          discountMinor: 0,
          taxMinor: -saleLine.taxMinor,
          totalMinor: -refundTotal,
          state: 'paid',
          kind: 'return',
          returnOfOrderId: sale.id,
          voidReason: null,
          voidedAt: null,
          staffId: reception.staffId,
          staffName: reception.name,
          invoiceId: null,
          createdAt: at,
        })
        .run();
      db.insert(schema.posOrderLines)
        .values({
          id: id('pol'),
          tenantId,
          orderId: returnId,
          productId: saleLine.productId,
          name: saleLine.name,
          quantity: -1,
          unitMinor: saleLine.unitMinor,
          taxRateBp: saleLine.taxRateBp,
          taxMinor: -saleLine.taxMinor,
          discountMinor: 0,
          unitCostMinor: saleLine.unitCostMinor,
          quantityReturned: 0,
          totalMinor: -refundTotal,
        })
        .run();
      db.update(schema.posOrderLines).set({ quantityReturned: 1 }).where(eq(schema.posOrderLines.id, saleLine.id)).run();
      db.update(schema.posOrders)
        .set({ state: saleLine.quantity > 1 ? 'partially_returned' : 'returned' })
        .where(eq(schema.posOrders.id, sale.id))
        .run();
      db.insert(schema.stockLedger)
        .values({
          id: id('stk'),
          tenantId,
          branchId: firstBranch.id,
          productId: saleLine.productId,
          delta: 1,
          reason: 'return',
          refType: 'pos_order',
          refId: returnId,
          actorName: reception.name,
          note: 'Wrong flavour',
          unitCostMinor: saleLine.unitCostMinor,
          negativeOverride: false,
          overrideReason: null,
          at,
        })
        .run();
    }
  }

  // A transfer already dispatched and not yet received, so the receiving
  // screen has something real to accept.
  const source = BRANCHES[0];
  const destination = BRANCHES[1];
  // Dispatch from something the source branch can actually spare.
  const sourceStock = source
    ? new Map(
        db
          .select({
            productId: schema.stockLedger.productId,
            qty: sql<number>`coalesce(sum(${schema.stockLedger.delta}), 0)`,
          })
          .from(schema.stockLedger)
          .where(eq(schema.stockLedger.branchId, source.id))
          .groupBy(schema.stockLedger.productId)
          .all()
          .map((r) => [r.productId, r.qty]),
      )
    : new Map<string, number>();
  const moving = allProductIds.find((candidate) => (sourceStock.get(candidate.id) ?? 0) >= 12);
  if (source && destination && moving) {
    const transferId = id('trf');
    const dispatchedAt = NOW - 4 * HOUR;
    db.insert(schema.stockTransfers)
      .values({
        id: transferId,
        tenantId,
        reference: `TR-${transferId.slice(-6).toUpperCase()}`,
        fromBranchId: source.id,
        toBranchId: destination.id,
        state: 'dispatched',
        note: 'Weekly rebalance',
        createdBy: reception.name,
        dispatchedAt,
        dispatchedBy: reception.name,
        receivedAt: null,
        receivedBy: null,
        cancelledAt: null,
        createdAt: dispatchedAt - HOUR,
      })
      .run();
    db.insert(schema.stockTransferLines)
      .values({
        id: id('trl'),
        tenantId,
        transferId,
        productId: moving.id,
        quantity: 6,
        quantityReceived: 0,
        unitCostMinor: moving.cost,
      })
      .run();
    db.insert(schema.stockLedger)
      .values({
        id: id('stk'),
        tenantId,
        branchId: source.id,
        productId: moving.id,
        delta: -6,
        reason: 'transfer_out',
        refType: 'stock_transfer',
        refId: transferId,
        actorName: reception.name,
        note: 'Weekly rebalance',
        unitCostMinor: null,
        negativeOverride: false,
        overrideReason: null,
        at: dispatchedAt,
      })
      .run();
  }
}

for (const b of BRANCHES) {
  EQUIPMENT_SEED.forEach((e, index) => {
    const equipmentId = id('eqp');
    const lastServiced = addDays(TODAY, -rng.int(20, 160));
    db.insert(schema.equipment)
      .values({
        id: equipmentId,
        tenantId,
        branchId: b.id,
        name: e.name,
        assetTag: `${b.slug.slice(0, 3).toUpperCase()}-${String(index + 1).padStart(3, '0')}`,
        area: e.area,
        model: e.model,
        serial: `SN${rng.int(100000, 999999)}`,
        vendor: e.vendor,
        warrantyUntil: addDays(TODAY, rng.int(-120, 600)),
        status: rng.chance(0.08) ? 'in_maintenance' : 'available',
        lastServicedOn: lastServiced,
        serviceIntervalDays: 90,
        linkedExerciseId: exerciseIdBySlug.get(e.exercise) ?? null,
        createdAt: NOW - 400 * DAY,
      })
      .run();

    if (b.id === 'br_kor' && index < 3) {
      db.insert(schema.workOrders)
        .values({
          id: id('wrk'),
          tenantId,
          branchId: b.id,
          reference: `WO-${1200 + index}`,
          equipmentId,
          title: rng.pick(['Cable fraying at the pulley', 'Bench pad torn', 'Bearing noise under load']),
          description: 'Reported from the floor. Taped off until it is looked at.',
          severity: index === 0 ? 'safety' : 'medium',
          state: index === 0 ? 'assigned' : 'open',
          reportedById: index === 0 ? demoMember.userId : reception.userId,
          reportedByName: index === 0 ? demoMember.name : reception.name,
          reportedByKind: index === 0 ? 'member' : 'staff',
          assigneeId: index === 0 ? reception.staffId : null,
          costMinor: 0,
          duplicateOfId: null,
          openedAt: NOW - rng.int(2, 40) * HOUR,
          closedAt: null,
        })
        .run();
    }
  });

  db.insert(schema.facilityTasks)
    .values([
      {
        id: id('fct'),
        tenantId,
        branchId: b.id,
        title: 'Opening checks',
        cadence: 'daily',
        nextDueAt: NOW + 6 * HOUR,
        assigneeId: reception.staffId,
        state: 'open',
        checklist: ['Floor walk', 'Sanitiser stations', 'Music and AC', 'Reception float'],
        lastCompletedAt: NOW - 18 * HOUR,
      },
      {
        id: id('fct'),
        tenantId,
        branchId: b.id,
        title: 'Deep clean — changing rooms',
        cadence: 'weekly',
        nextDueAt: NOW - 12 * HOUR,
        assigneeId: null,
        state: 'open',
        checklist: ['Showers', 'Lockers', 'Drains', 'Restock'],
        lastCompletedAt: NOW - 8 * DAY,
      },
    ])
    .run();
}

db.insert(schema.notifications)
  .values([
    {
      id: id('ntf'),
      tenantId,
      userId: demoMember.userId,
      channel: 'in_app',
      kind: 'coach',
      title: 'Rehan updated your bench',
      body: 'Top set moved to 65 kg for this week. Tap to see why.',
      link: '/train',
      templateCode: null,
      state: 'sent',
      attempts: 1,
      lastError: null,
      createdAt: NOW - 2 * HOUR,
      readAt: null,
    },
    {
      id: id('ntf'),
      tenantId,
      userId: demoMember.userId,
      channel: 'in_app',
      kind: 'class',
      title: 'Apex HIIT tonight at 19:00',
      body: 'Studio 2 with Nikhil. Free cancellation until 17:00.',
      link: '/book',
      templateCode: null,
      state: 'sent',
      attempts: 1,
      lastError: null,
      createdAt: NOW - 9 * HOUR,
      readAt: null,
    },
    {
      id: id('ntf'),
      tenantId,
      userId: demoMember.userId,
      channel: 'in_app',
      kind: 'challenge',
      title: 'Four days left in Deep Water',
      body: 'Your squad is 12 sessions short of the target.',
      link: '/pack',
      templateCode: null,
      state: 'sent',
      attempts: 1,
      lastError: null,
      createdAt: NOW - 26 * HOUR,
      readAt: NOW - 20 * HOUR,
    },
    {
      id: id('ntf'),
      tenantId,
      userId: graceMember.userId,
      channel: 'in_app',
      kind: 'payment',
      title: 'A payment did not go through',
      body: 'Your renewal of ₹2,999 failed on 1 August. Entry needs this settled.',
      link: '/billing',
      templateCode: null,
      state: 'sent',
      attempts: 1,
      lastError: null,
      createdAt: NOW - 4 * DAY,
      readAt: null,
    },
  ])
  .run();

/* The automations and templates that used to sit here were placeholders for a
   screen that did not exist: triggers like `member.absent_14d`, action kinds
   like `task`, a condition operator `in`, and fields such as `riskBand` — none
   of which the engine built in Phase 12 has. They were rules that could never
   run, which is precisely the failure `validateConditions` exists to catch, so
   leaving them in the demo would have taught the wrong thing about the module.
   The real ones are seeded further down, next to the consent they depend on. */


/* ============================================================================
   Derived risk scores
   ========================================================================= */

for (const m of membersSeeded) {
  const visits = db
    .select({ enteredAt: schema.checkIns.enteredAt })
    .from(schema.checkIns)
    .where(sql`${schema.checkIns.memberId} = ${m.memberId} and ${schema.checkIns.decision} = 'granted'`)
    .all();

  const weekly: [number, number, number, number] = [0, 0, 0, 0];
  for (const v of visits) {
    const weeksAgo = Math.floor((NOW - v.enteredAt) / (7 * DAY));
    if (weeksAgo >= 0 && weeksAgo < 4) weekly[weeksAgo as 0]! += 1;
  }
  const older = visits.filter((v) => NOW - v.enteredAt >= 28 * DAY && NOW - v.enteredAt < 84 * DAY).length;
  const lastVisit = visits.length ? Math.max(...visits.map((v) => v.enteredAt)) : null;

  const failed = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.payments)
    .where(sql`${schema.payments.memberId} = ${m.memberId} and ${schema.payments.state} = 'failed'`)
    .get();

  const risk = retentionRisk({
    weeklySessions: weekly,
    baselineWeekly: older / 8,
    daysSinceLastVisit: lastVisit ? Math.floor((NOW - lastVisit) / DAY) : null,
    hasFailedPayment: (failed?.n ?? 0) > 0,
    daysUntilExpiry: Math.round((Date.parse(`${m.endsOn}T00:00:00Z`) - NOW) / DAY),
    autoRenew: true,
    unansweredCoachMessages: 0,
    openComplaints: 0,
    branchClosedWeeks: 0,
    daysSinceJoined: Math.floor((NOW - Date.parse(`${m.joinedOn}T00:00:00Z`)) / DAY),
  });

  db.update(schema.members)
    .set({ riskScore: risk.score, riskReasons: risk.reasons })
    .where(sql`${schema.members.id} = ${m.memberId}`)
    .run();
}

/* ============================================================================
   Summary
   ========================================================================= */

const level = levelFor(
  db
    .select({ total: sql<number>`coalesce(sum(${schema.xpLedger.delta}), 0)` })
    .from(schema.xpLedger)
    .where(sql`${schema.xpLedger.memberId} = ${demoMember.memberId}`)
    .get()?.total ?? 0,
);

const benchBest = Math.max(
  ...db
    .select({ w: schema.workoutSets.weightKg, r: schema.workoutSets.reps })
    .from(schema.workoutSets)
    .where(sql`${schema.workoutSets.memberId} = ${demoMember.memberId} and ${schema.workoutSets.exerciseId} = ${benchId}`)
    .all()
    .map((s) => estimate1rm(s.w, s.r) ?? 0),
  0,
);

/* Report rollups (PF-RPT-006).

   `metric_rollups` shipped empty, so every chart in Reports opened blank on a
   database full of history — which reads as "this gym did nothing for four
   months" rather than "this table was never populated". Reports also
   materialise any day they need on demand, so this is not what makes them
   correct; it is what makes the demo honest on first load, and it exercises
   the same code path the nightly job uses. */
const rollupRows = backfillRollups(tenantId, 180);

/* ============================================================================
   Automations, templates and consent (PF-COMM)

   Three automations in three different states, because the interesting thing
   about this module is not that it sends — it is everything that stops it.
   One live, one rehearsing, one paused.

   Consent is recorded for most members and withheld by a few, so the run log
   shows real suppressions rather than a clean sheet. A gym collects consent at
   the desk when somebody joins; a demo where everybody agreed to everything
   teaches the wrong thing about the feature.
   ========================================================================= */

const TEMPLATES = [
  {
    code: 'membership.expiring',
    channel: 'sms',
    subject: null,
    body: 'Hi {{firstName}}, your {{productName}} at {{branchName}} ends on {{endsOn}} — {{daysLeft}} days away. Renew at the desk or in the app.',
  },
  {
    code: 'payment.failed',
    channel: 'sms',
    subject: null,
    body: 'Hi {{firstName}}, we could not take {{amountDue}} for invoice {{invoiceNumber}}. Update your card before {{graceEndsOn}} to keep training at {{branchName}}.',
  },
  {
    code: 'member.welcome',
    channel: 'in_app',
    subject: 'Welcome to {{gymName}}',
    body: 'Welcome {{firstName}}. You joined {{branchName}} on {{joinedOn}} — your first session is on us, just ask at the desk.',
  },
  {
    code: 'member.winback',
    channel: 'email',
    subject: 'We have missed you at {{branchName}}',
    body: 'Hi {{firstName}}, it has been {{daysSinceVisit}} days since your last session at {{branchName}}. Reply to this and we will find you a slot that works.',
  },
  {
    code: 'class.reminder',
    channel: 'in_app',
    subject: 'Tomorrow: {{className}}',
    body: '{{firstName}}, you are booked into {{className}} at {{branchName}}. See you there.',
  },
];

const TEMPLATE_IDS = new Map<string, string>();
for (const template of TEMPLATES) {
  const templateId = id('tpl');
  TEMPLATE_IDS.set(template.code, templateId);
  db.insert(schema.messageTemplates)
    .values({
      id: templateId,
      tenantId,
      code: template.code,
      channel: template.channel,
      version: 1,
      locale: 'en',
      subject: template.subject,
      body: template.body,
      variables: [...template.body.matchAll(/\{\{\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*\}\}/g)].map((m) => m[1]!),
      updatedAt: NOW,
    })
    .run();
}

const AUTOMATIONS = [
  {
    name: 'Renewal nudge',
    trigger: 'membership.expiring',
    description: 'Texts members a week before their plan ends.',
    conditions: [{ field: 'daysLeft', op: 'lte', value: '7' }],
    actions: [{ kind: 'sms', templateCode: 'membership.expiring', templateId: TEMPLATE_IDS.get('membership.expiring')!, templateVersion: 1, delayMin: 0 }],
    state: 'active',
    dryRun: false,
  },
  {
    name: 'Failed payment recovery',
    trigger: 'membership.payment_failed',
    description: 'Texts a member whose card was refused, while the grace period runs.',
    conditions: [],
    actions: [{ kind: 'sms', templateCode: 'payment.failed', templateId: TEMPLATE_IDS.get('payment.failed')!, templateVersion: 1, delayMin: 0 }],
    state: 'active',
    dryRun: true,
  },
  {
    name: 'Win back the lapsed',
    trigger: 'member.inactive',
    description: 'Emails members who have not trained for three weeks. Paused while the copy is rewritten.',
    conditions: [{ field: 'daysSinceVisit', op: 'gte', value: '21' }],
    actions: [{ kind: 'email', templateCode: 'member.winback', templateId: TEMPLATE_IDS.get('member.winback')!, templateVersion: 1, delayMin: 0 }],
    state: 'paused',
    dryRun: true,
  },
];

for (const automation of AUTOMATIONS) {
  db.insert(schema.automations)
    .values({
      id: id('atm'),
      tenantId,
      name: automation.name,
      trigger: automation.trigger,
      description: automation.description,
      conditions: automation.conditions,
      actions: automation.actions,
      branchIds: null,
      quietHours: null,
      state: automation.state,
      dryRun: automation.dryRun,
      runsLast30: 0,
      lastRunAt: null,
      createdAt: NOW - 60 * DAY,
      updatedAt: NOW,
    })
    .run();
}

/* Consent, as a desk would have collected it. Roughly four in five agreed to
   marketing; the rest are why the run log has suppressions in it.

   Derived from the member's position rather than drawn from `rng`. The
   generator is one shared deterministic stream, and taking extra draws here
   shifts every later one — which silently re-rolls unrelated seeded data and
   broke an attendance test that had nothing to do with consent. A block added
   to the end of the seed should not be able to change the beginning of it. */
const CONSENT_PATTERN: Record<string, (index: number) => boolean> = {
  marketing_sms: (index) => index % 5 !== 0,
  marketing_email: (index) => index % 7 !== 0,
  marketing_whatsapp: (index) => index % 2 === 0,
};

membersSeeded.forEach((seeded, index) => {
  if (!seeded.userId) return;
  for (const [purpose, granted] of Object.entries(CONSENT_PATTERN)) {
    db.insert(schema.consents)
      .values({
        id: id('cns'),
        tenantId,
        userId: seeded.userId,
        purpose,
        granted: granted(index),
        version: '2026-01',
        updatedAt: NOW - ((index * 13) % 300) * DAY,
        ip: null,
      })
      .onConflictDoNothing()
      .run();
  }
});

console.log('  automations, templates and consent');

/* ============================================================================
   Front desk (S05). One SAMPLE mock device at Koramangala with the demo
   member waiting for the first sync, and finished SAMPLE clock entries for
   yesterday (reception at Koramangala, a coach at Indiranagar). The device's intake key is random and thrown away: the
   owner rotates it in Settings → Devices to see one. No guest visits: every
   SAMPLE plan's guest allowance is the owner's to set.
   ========================================================================= */

{
  const deviceId = 'dev_sample_kor';
  db.insert(schema.devices)
    .values({
      id: deviceId,
      tenantId,
      branchId: 'br_kor',
      vendor: 'mock_essl',
      name: 'SAMPLE mock turnstile (no hardware)',
      state: 'active',
      keyHash: hashToken(token(24)),
      keyHint: '····',
      keyRotatedAt: NOW - 3 * DAY,
      lastSeenAt: null,
      lastSync: null,
      createdById: owner.userId,
      createdAt: NOW - 3 * DAY,
      updatedAt: NOW - 3 * DAY,
    })
    .run();
  db.insert(schema.deviceEnrollments)
    .values({
      id: id('den'),
      tenantId,
      deviceId,
      memberId: demoMember.memberId,
      deviceUserId: '1001',
      state: 'pending_push',
      lastPushedAt: null,
      createdById: owner.userId,
      createdAt: NOW - 3 * DAY,
      updatedAt: NOW - 3 * DAY,
    })
    .run();
  const yesterday = NOW - DAY - 2 * HOUR;
  for (const [person, branchId] of [
    [reception, 'br_kor'],
    [coachRehan, 'br_ind'],
  ] as const) {
    db.insert(schema.staffClockEntries)
      .values({
        id: id('clk'),
        tenantId,
        staffId: person.staffId,
        branchId,
        shiftId: null,
        clockInAt: yesterday,
        clockOutAt: yesterday + 8 * HOUR,
        source: 'self',
        note: 'SAMPLE',
        correctedAt: null,
        correctedById: null,
        createdAt: yesterday,
        updatedAt: yesterday + 8 * HOUR,
      })
      .run();
  }
  console.log('  front desk   1 SAMPLE mock device, 2 SAMPLE clock entries');
}

/* ============================================================================
   Campaigns (S06). One SAMPLE SMS template whose DLT registration is still a
   draft (no ids: those come from the gym's own DLT portal, never from us), and
   one SAMPLE draft campaign to new and contacted leads. Nothing is sent: a
   campaign goes only when someone presses Send, and the SMS driver here is the
   log driver.
   ========================================================================= */

{
  const templateId = id('tpl');
  db.insert(schema.messageTemplates)
    .values({
      id: templateId,
      tenantId,
      code: 'sample.trial.offer',
      channel: 'sms',
      version: 1,
      locale: 'en',
      subject: null,
      body: 'Hi {{firstName}}, your free trial session is waiting. Reply YES and we will book it. (SAMPLE)',
      variables: ['firstName'],
      updatedAt: NOW,
      dltEntityId: null,
      dltTemplateId: null,
      senderId: null,
      dltApprovalState: 'draft',
    })
    .run();
  db.insert(schema.campaigns)
    .values({
      id: 'cmp_sample_trial',
      tenantId,
      name: 'SAMPLE trial follow-up (not sent)',
      code: 'sample-trial-followup',
      channel: 'sms',
      purpose: 'promotional',
      templateId,
      title: 'Your free trial',
      audienceKind: 'leads',
      audience: { stages: ['new', 'contacted'] },
      branchIds: ['br_kor', 'br_ind', 'br_hsr'],
      state: 'draft',
      scheduledAt: null,
      recipientCount: 0,
      excludedCount: 0,
      estimatedCostMinor: 0,
      approvalRequired: false,
      approvedRecipients: null,
      approvedByUserId: null,
      approvedAt: null,
      lastDryRunAt: null,
      sentAt: null,
      cancelledAt: null,
      createdByUserId: owner.userId,
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - 2 * DAY,
    })
    .run();
  console.log('  campaigns    1 SAMPLE SMS template (DLT draft), 1 SAMPLE draft campaign');
}

/* ============================================================================
   Personal training availability (S07, K-67). SAMPLE weekly windows for one
   coach (Priya) at Koramangala, Monday to Saturday, so the demo and the
   end-to-end run have open PT slots to show. Hours only: no bookings, no
   prices and no PT policy (the late-cancel window and minimum notice stay
   the owner's, null). Rehan and Nikhil have none: the API suites set and
   remove their own windows for them.
   ========================================================================= */

{
  const SAMPLE_PT_WINDOWS = [
    { startMinute: 7 * 60, endMinute: 11 * 60 },
    { startMinute: 17 * 60, endMinute: 20 * 60 },
  ];
  let windows = 0;
  for (let weekday = 0; weekday <= 5; weekday += 1) {
    for (const window of SAMPLE_PT_WINDOWS) {
      db.insert(schema.trainerAvailability)
        .values({
          id: id('pta'),
          tenantId,
          branchId: 'br_kor',
          trainerId: coachPriya.staffId,
          weekday,
          startMinute: window.startMinute,
          endMinute: window.endMinute,
          slotMinutes: 60,
          state: 'active',
          createdById: coachPriya.userId,
          createdAt: NOW - 14 * DAY,
          updatedAt: NOW - 14 * DAY,
        })
        .run();
      windows += 1;
    }
  }
  console.log(`  pt           ${windows} SAMPLE availability windows (Priya, Koramangala); no bookings`);
}

/* ============================================================================
   API keys (S09). One SAMPLE key, already revoked, so the console's list and
   the audit trail have a row to show. Its hash is of a SAMPLE phrase, not of a
   key that was ever issued: nothing in the seed opens the public API, which
   stays off for a gym until its owner makes a key.
   ========================================================================= */

db.insert(schema.apiKeys)
  .values({
    id: 'apk_sample_revoked',
    tenantId,
    name: 'SAMPLE old CRM sync (revoked)',
    prefix: 'shk_test_SAMPLE0',
    secretHash: hashToken('SAMPLE revoked key: never issued, never valid'),
    scopes: ['members:read'],
    branchId: null,
    createdByUserId: owner.userId,
    createdAt: NOW - 60 * DAY,
    updatedAt: NOW - 30 * DAY,
    lastUsedAt: NOW - 31 * DAY,
    lastUsedIp: '203.0.113.10',
    expiresAt: null,
    revokedAt: NOW - 30 * DAY,
    revokedByUserId: owner.userId,
  })
  .run();
console.log('  api keys     1 SAMPLE revoked key (no usable key)');

/* ============================================================================
   The platform operator, and a second gym

   Two things the product could not be tested against before Phase 13.

   **Platform staff are not a customer's users.** They are above every tenant,
   but `users.tenant_id` is not nullable and should not become so — so they get
   their own tenant, marked `kind: 'platform'`, which the customer list
   excludes. Their tenant holds no gyms, so a platform account that wanders
   into an ordinary admin screen correctly sees nothing.

   **A second customer proves isolation is real.** Every tenant-scoped query in
   this product filters on `tenantId`, and with one tenant in the database that
   filter is untestable — every row belongs to the only tenant there is. Reef
   Athletic exists so a cross-tenant read has something to fail to reach.
   ========================================================================= */

const PLATFORM_TENANT = 'ten_platform';

db.insert(schema.tenants)
  .values({
    id: PLATFORM_TENANT,
    slug: 'platform',
    kind: 'platform',
    legalName: 'Shark Platform Operations',
    displayName: 'Shark Platform',
    plan: 'enterprise',
    locale: 'en-IN',
    currency: 'INR',
    timezone: TZ,
    unitSystem: 'metric',
    status: 'active',
    featureFlags: {},
    quotas: {},
    branding: {},
    policy: {},
    taxProfile: null,
    dataProcessing: null,
    createdAt: NOW - 1200 * DAY,
    updatedAt: NOW,
  })
  .run();

for (const operator of [
  { name: 'Ira Sundaram', role: 'platform_admin', email: 'platform@sharkfitness.io' },
  { name: 'Noel D’Souza', role: 'platform_support', email: 'support@sharkfitness.io' },
]) {
  db.insert(schema.users)
    .values({
      id: id('usr'),
      tenantId: PLATFORM_TENANT,
      email: operator.email,
      phone: null,
      name: operator.name,
      initials: initialsOf(operator.name),
      role: operator.role,
      accountState: 'active',
      passwordHash: hashPassword('shark1234'),
      preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: false },
      lastSeenAt: NOW - 20 * MINUTE,
      createdAt: NOW - 1200 * DAY,
      updatedAt: NOW,
    })
    .run();
}

const REEF_TENANT = 'ten_reef';
const REEF_BRANCH = 'brn_reef_main';

db.insert(schema.tenants)
  .values({
    id: REEF_TENANT,
    slug: 'reef',
    kind: 'customer',
    legalName: 'Reef Athletic LLP',
    displayName: 'Reef Athletic',
    plan: 'starter',
    locale: 'en-IN',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    unitSystem: 'metric',
    // On trial, so the platform console has something other than one row in
    // one state to render.
    status: 'trial',
    featureFlags: { classes: true, pos: false, community: false },
    quotas: { smsPerMonth: 500, videoMinutesPerMonth: 0, aiCallsPerMonth: 100, storageMb: 1000 },
    branding: { accent: '#7fd1a8', wordmark: 'REEF' },
    policy: { graceDays: 5 },
    taxProfile: null,
    dataProcessing: null,
    createdAt: NOW - 40 * DAY,
    updatedAt: NOW,
  })
  .run();

/* Reef is on trial, so its licences are trials too, every module included:
   the cross-gym suites walk every route as Reef and expect "not found", which
   a "not licensed" refusal would hide. Licence refusals have their own suite. */
for (const module of SELLABLE_MODULES) {
  db.insert(schema.tenantModuleLicences)
    .values({ id: `lic_${REEF_TENANT}_${module}`, tenantId: REEF_TENANT, module, status: 'trial', trialEndsAt: NOW + 14 * DAY, expiresAt: null, createdAt: NOW - 40 * DAY, updatedAt: NOW })
    .run();
}

db.insert(schema.branches)
  .values({
    id: REEF_BRANCH,
    tenantId: REEF_TENANT,
    name: 'Reef Athletic Jayanagar',
    slug: 'jayanagar',
    addressLine: '4th Block, Jayanagar',
    city: 'Bengaluru',
    timezone: 'Asia/Kolkata',
    capacity: 40,
    opensMinutes: 6 * 60,
    closesMinutes: 22 * 60,
    state: 'active',
    amenities: ['Showers'],
    holidays: [],
    phone: '+91 80 4000 9000',
    email: 'hello@reefathletic.in',
    hours: null,
    policy: {},
    stateChangedAt: NOW - 40 * DAY,
    stateNote: 'Opened',
    createdAt: NOW - 40 * DAY,
    updatedAt: NOW,
  })
  .run();

const reefOwnerId = id('usr');
db.insert(schema.users)
  .values({
    id: reefOwnerId,
    tenantId: REEF_TENANT,
    email: 'owner@reefathletic.in',
    phone: null,
    name: 'Farah Qureshi',
    initials: initialsOf('Farah Qureshi'),
    role: 'owner',
    accountState: 'active',
    passwordHash: hashPassword('shark1234'),
    preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: false },
    lastSeenAt: NOW - 3 * HOUR,
    createdAt: NOW - 40 * DAY,
    updatedAt: NOW,
  })
  .run();

db.insert(schema.staff)
  .values({
    id: id('stf'),
    tenantId: REEF_TENANT,
    userId: reefOwnerId,
    employmentStatus: 'active',
    branchIds: [REEF_BRANCH],
    specialties: [],
    certifications: [],
    commissionRules: [],
    hourlyRateMinor: null,
    joinedOn: addDays(TODAY, -40),
    createdAt: NOW - 40 * DAY,
    updatedAt: NOW,
  })
  .run();

for (const [index, person] of [['Anaya', 'Pillai'], ['Rohan', 'Desai']].entries()) {
  db.insert(schema.members)
    .values({
      id: id('mbr'),
      tenantId: REEF_TENANT,
      userId: null,
      homeBranchId: REEF_BRANCH,
      memberNo: `RF-100${index + 1}`,
      firstName: person[0]!,
      lastName: person[1]!,
      initials: initialsOf(`${person[0]} ${person[1]}`),
      email: `${person[0]!.toLowerCase()}@reefathletic.in`,
      phone: `+91 90000000${index + 1}`,
      phoneNormalized: `90000000${index + 1}`,
      emailNormalized: `${person[0]!.toLowerCase()}@reefathletic.in`,
      dob: null,
      gender: null,
      addressLine: null,
      emergencyContact: null,
      lifecycle: 'active',
      tags: [],
      trainerId: null,
      guardianId: null,
      corporateSponsorId: null,
      memberNotes: null,
      staffNotes: null,
      riskScore: null,
      riskReasons: [],
      joinedOn: addDays(TODAY, -30 + index),
      lastVisitAt: NOW - (index + 1) * DAY,
      version: 1,
      deletedAt: null,
      mergedIntoId: null,
      createdAt: NOW - 30 * DAY,
      updatedAt: NOW,
    })
    .run();
}

db.insert(schema.usageMeters)
  .values([
    { id: id('usg'), tenantId: REEF_TENANT, meter: 'sms', period: TODAY.slice(0, 7), used: 486, limitValue: 500, updatedAt: NOW },
    { id: id('usg'), tenantId: REEF_TENANT, meter: 'ai_calls', period: TODAY.slice(0, 7), used: 140, limitValue: 100, updatedAt: NOW },
  ])
  .run();

console.log('  platform operator + second gym (Reef Athletic)');

/* ============================================================================
   S11 personal data. One SAMPLE draft privacy notice for Shark Fitness, so the
   owner has something to edit and publish. It is a draft on purpose: nobody
   is asked to accept a notice the owner has not published, and its wording is
   a placeholder for the gym and its counsel to replace. No timers, no
   retention periods and no incidents are seeded: every one is the owner's.
   ========================================================================= */
db.insert(schema.privacyNotices)
  .values({
    id: 'pnt_sample_v1',
    tenantId,
    version: 1,
    state: 'draft',
    title: 'SAMPLE privacy notice — replace before publishing',
    body:
      'SAMPLE text, not legal advice. Say here what personal data the gym collects (identity and contact details, ' +
      'membership and payment records, visits, training and health information you choose to share), why, who it is ' +
      'shared with, how long it is kept, how to ask for a copy, a correction or erasure, how to withdraw consent, how ' +
      'to raise a grievance and with whom, and how to complain to the Data Protection Board of India.',
    titleHi: null,
    bodyHi: null,
    publishedAt: null,
    publishedByUserId: null,
    retiredAt: null,
    createdByUserId: owner.userId,
    createdAt: NOW,
    updatedAt: NOW,
  })
  .run();
console.log('  privacy: SAMPLE draft notice (unpublished)');


console.log('');
console.log('seed complete');
console.log(`  tenant       Shark Fitness (${BRANCHES.length} branches)`);
console.log(`  members      ${membersSeeded.length}`);
console.log(`  sessions     ${sessionsSeeded.length} classes over 21 days`);
console.log(`  demo member  ${demoMember.name} · ${DEMO.memberNo} · ${DEMO.email}`);
console.log(`               level ${level.level} ${level.name}, ${demoHistory.sessionDates.length} sessions logged, est. bench 1RM ${benchBest.toFixed(1)} kg`);
console.log(`  grace demo   ${graceMember.name} · rohit@sharkfitness.in (failed payment ${graceInvoiceId})`);
console.log(`  staff logins owner@ / manager@ / reception@ / rehan@ / nikhil@ / priya@ / accounts@ sharkfitness.in`);
console.log(`  password     shark1234 (staff + demo members); everyone else is OTP-only`);
console.log(`  rdl exercise ${rdlId}`);
console.log(`  rollups      ${rollupRows} daily metric rows over 180 days`);
console.log(`  platform     platform@sharkfitness.io (admin) / support@sharkfitness.io (support)`);
console.log(`  second gym   owner@reefathletic.in — Reef Athletic, trial, for isolation tests`);
console.log('');

sqlite.close();
