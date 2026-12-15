/**
 * SAMPLE scale for the S10 analytics (PHASE-PLAN S10: "queries indexed and
 * fast at 50k members"). Two commands, both against the database named by
 * SHARK_DB and nothing else:
 *
 *   SHARK_DB=/tmp/scale/shark.db pnpm -F @shark/api migrate
 *   SHARK_DB=/tmp/scale/shark.db pnpm -F @shark/api seed
 *   SHARK_DB=/tmp/scale/shark.db pnpm -F @shark/api sample:scale generate [--members 50000]
 *   SHARK_DB=/tmp/scale/shark.db pnpm -F @shark/api sample:scale time [--samples 20]
 *
 * `generate` fills the seeded SAMPLE gym (Shark Fitness) up to the given
 * number of members, spread across its seeded branches, with membership
 * terms and their state history, invoices, payments, a few refunds, check-ins
 * and leads with their stage moves. Everything it writes is SAMPLE: names are
 * "Sample Member nnnnn", e-mail addresses are on example.invalid, and every
 * amount is a seeded product's own price. The mix (how many renew, how often
 * people visit, how many leads are won) is a deterministic pseudo-random
 * spread chosen to give the reports realistic volume, not a forecast or a
 * benchmark of any real gym.
 *
 * `time` runs every analytics read in process (the same service functions the
 * routes call, plus JSON serialisation of the answer) as the seeded owner, for
 * the month to date, the year to date and one branch's year to date, and
 * prints p50/p95 per read. Results go in docs/PERFORMANCE-BASELINE.md.
 *
 * It refuses to run without SHARK_DB, against the development database
 * (apps/api/data/shark.db) or anything else under apps/api/data (the test
 * suites' databases), and with NODE_ENV=production.
 */
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { dirname, resolve, sep } from 'node:path';

const DAY = 86_400_000;
const API_ROOT = resolve(import.meta.dirname, '..');
const PREFIX = 'scale';

function refuse(message: string): never {
  process.stderr.write(`sample-scale: ${message}\n`);
  process.exit(2);
}

function databasePath(): string {
  const configured = process.env.SHARK_DB;
  if (!configured) refuse('SHARK_DB is not set. Point it at a scratch database (for example /tmp/scale/shark.db); this script never uses the default.');
  if (process.env.NODE_ENV === 'production') refuse('NODE_ENV is production. SAMPLE scale data is for scratch databases only.');
  const path = resolve(configured);
  const dataDir = resolve(API_ROOT, 'data');
  if (path === resolve(dataDir, 'shark.db') || path.startsWith(`${dataDir}${sep}`)) {
    refuse(`${path} is the development or test database. Use a scratch path outside apps/api/data.`);
  }
  if (!existsSync(path)) refuse(`${path} does not exist. Migrate and seed it first.`);
  return path;
}

function option(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value) || value <= 0) refuse(`--${name} needs a positive whole number.`);
  return value;
}

/** mulberry32: a small deterministic generator, so two runs build the same data. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, items: ReadonlyArray<readonly [T, number]>): T {
  const total = items.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [item, weight] of items) {
    roll -= weight;
    if (roll < 0) return item;
  }
  return items[items.length - 1]![0];
}

/** The UTC offset of a zone now, in ms. The seeded branches are all Asia/Kolkata, which has no daylight saving. */
function offsetOf(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(at))
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(at / 1000) * 1000;
}

type Row = Record<string, unknown>;

/* ——— generate ——————————————————————————————————————————————————— */

function generate(path: string): void {
  const target = option('members', 50_000);
  const database = new Database(path);
  database.pragma('journal_mode = WAL');
  database.pragma('synchronous = OFF');
  database.pragma('foreign_keys = ON');

  const tenant = database.prepare("select id from tenants where slug = 'shark'").get() as { id: string } | undefined;
  if (!tenant) refuse('the SAMPLE gym (slug shark) is missing. Run the seed first.');
  const tenantId = tenant.id;
  if (database.prepare('select 1 from members where id like ? limit 1').get(`mbr_${PREFIX}_%`)) {
    refuse('this database already holds SAMPLE scale members. Start again from a fresh migrated and seeded database.');
  }

  const branches = database.prepare('select id, timezone as timeZone from branches where tenant_id = ? order by id').all(tenantId) as Array<{ id: string; timeZone: string }>;
  if (branches.length === 0) refuse('the SAMPLE gym has no branches.');
  const staff = (database.prepare('select s.id, s.user_id as userId, s.branch_ids as branchIds, u.name, u.role from staff s join users u on u.id = s.user_id where s.tenant_id = ?').all(tenantId) as Array<{ id: string; userId: string; branchIds: string; name: string; role: string }>)
    .map((s) => ({ ...s, branches: JSON.parse(s.branchIds) as string[] }));
  const deskStaff = staff.filter((s) => ['owner', 'branch_manager', 'reception', 'accountant'].includes(s.role));
  const salesStaff = staff.filter((s) => s.role !== 'accountant');
  const existing = (database.prepare('select count(*) as n from members where tenant_id = ? and deleted_at is null').get(tenantId) as { n: number }).n;
  const toAdd = Math.max(0, target - existing);

  const template = (sql: string, ...params: unknown[]): Row => {
    const row = database.prepare(sql).get(...params) as Row | undefined;
    if (!row) refuse(`the seed has no row for: ${sql}`);
    return row;
  };
  const memberTemplate = template('select * from members where tenant_id = ? limit 1', tenantId);
  const membershipTemplates = new Map<string, Row>();
  const products = database.prepare("select id, name, price_minor as priceMinor from products where tenant_id = ? and id in ('prd_monthly', 'prd_offpeak', 'prd_elite_annual')").all(tenantId) as Array<{ id: string; name: string; priceMinor: number }>;
  if (products.length !== 3) refuse('the seeded membership products (prd_monthly, prd_offpeak, prd_elite_annual) are missing.');
  for (const p of products) {
    membershipTemplates.set(p.id, (database.prepare('select * from memberships where tenant_id = ? and product_id = ? limit 1').get(tenantId, p.id) as Row | undefined) ?? template('select * from memberships where tenant_id = ? limit 1', tenantId));
  }
  const eventTemplate = template('select * from membership_events where tenant_id = ? limit 1', tenantId);
  const invoiceTemplate = template('select * from invoices where tenant_id = ? limit 1', tenantId);
  const lineTemplate = template('select * from invoice_lines where tenant_id = ? limit 1', tenantId);
  const paymentTemplate = template("select * from payments where tenant_id = ? and state = 'succeeded' limit 1", tenantId);
  const checkInTemplate = template("select * from check_ins where tenant_id = ? and decision = 'granted' and member_id is not null limit 1", tenantId);
  const leadTemplate = template('select * from leads where tenant_id = ? limit 1', tenantId);
  const activityTemplate = template('select * from lead_activities where tenant_id = ? limit 1', tenantId);
  const refundColumns = (database.prepare('pragma table_info(refunds)').all() as Array<{ name: string }>).map((c) => c.name);

  const statements = new Map<string, Database.Statement>();
  const insert = (table: string, base: Row, overrides: Row): void => {
    const row = { ...base, ...overrides };
    const columns = Object.keys(row);
    const key = `${table}:${columns.join(',')}`;
    let statement = statements.get(key);
    if (!statement) {
      statement = database.prepare(`insert into ${table} (${columns.map((c) => `"${c}"`).join(',')}) values (${columns.map(() => '?').join(',')})`);
      statements.set(key, statement);
    }
    statement.run(...columns.map((c) => row[c] as never));
  };
  const refundBase: Row = Object.fromEntries(refundColumns.map((c) => [c, null]));

  const random = generator(20_261_215);
  const anchor = Date.now();
  const offsets = new Map(branches.map((b) => [b.id, offsetOf(b.timeZone, anchor)]));
  /** Midnight (local) of the branch's day `daysAgo` days before the anchor's. */
  const localMidnight = (branchId: string, daysAgo: number): number => {
    const offset = offsets.get(branchId)!;
    const localNow = anchor + offset;
    return localNow - (localNow % DAY) - daysAgo * DAY - offset;
  };
  const dayOf = (branchId: string, at: number): string => new Date(at + offsets.get(branchId)!).toISOString().slice(0, 10);

  const branchWeights = branches.map((b, index) => [b.id, [40, 35, 25][index] ?? 20] as const);
  const planWeights = [['prd_monthly', 55], ['prd_offpeak', 15], ['prd_elite_annual', 30]] as const;
  const termDays: Record<string, number> = { prd_monthly: 30, prd_offpeak: 30, prd_elite_annual: 365 };
  const renewChance: Record<string, number> = { prd_monthly: 0.82, prd_offpeak: 0.78, prd_elite_annual: 0.55 };
  // Gym-floor visits cluster before and after work; the weights only shape the heatmap.
  const hourWeights = [[5, 3], [6, 9], [7, 10], [8, 7], [9, 4], [10, 3], [11, 2], [12, 2], [13, 2], [14, 2], [15, 2], [16, 3], [17, 6], [18, 9], [19, 10], [20, 7], [21, 4], [22, 1]] as const;
  const methods = [['qr', 60], ['kiosk', 20], ['staff', 20]] as const;
  const payMethods = [['upi', 45], ['card', 20], ['cash', 20], ['bank_transfer', 15]] as const;
  const leadSources = [['walk_in', 25], ['call', 15], ['web_form', 25], ['campaign', 15], ['referral', 12], ['trial', 8]] as const;

  const counts = { members: 0, memberships: 0, membershipEvents: 0, invoices: 0, payments: 0, refunds: 0, checkIns: 0, leads: 0, leadActivities: 0 };
  const staffFor = (pool: typeof staff, branchId: string) => {
    const eligible = pool.filter((s) => s.branches.includes(branchId));
    return eligible.length ? eligible[Math.floor(random() * eligible.length)]! : null;
  };

  const BATCH = 1_000;
  for (let batchStart = 0; batchStart < toAdd; batchStart += BATCH) {
    database.transaction(() => {
      for (let index = batchStart; index < Math.min(toAdd, batchStart + BATCH); index += 1) {
        const n = String(index + 1).padStart(6, '0');
        const memberId = `mbr_${PREFIX}_${n}`;
        const branchId = pick(random, branchWeights);
        const joinedDaysAgo = Math.floor(random() * 730);
        const joinedAt = localMidnight(branchId, joinedDaysAgo) + (9 + Math.floor(random() * 11)) * 3_600_000 + Math.floor(random() * 60) * 60_000;
        let lastVisitAt: number | null = null;
        let visitNumber = 0;
        const propensity = 0.05 + random() * 0.35;

        insert('members', memberTemplate, {
          id: memberId, tenant_id: tenantId, user_id: null, home_branch_id: branchId, member_no: `SAMPLE-${n}`,
          first_name: 'Sample', last_name: `Member ${n}`, initials: 'SM',
          email: `sample.member.${n}@example.invalid`, email_normalized: `sample.member.${n}@example.invalid`,
          phone: null, phone_normalized: null, dob: null, gender: null, address_line: null, emergency_contact: null,
          lifecycle: 'active', tags: '[]', trainer_id: null, guardian_id: null, corporate_sponsor_id: null,
          member_notes: null, staff_notes: null, risk_score: null, risk_reasons: null,
          joined_on: dayOf(branchId, joinedAt), last_visit_at: null, merged_into_id: null, version: 1,
          created_at: joinedAt, updated_at: joinedAt, deleted_at: null, source_lead_id: null, referral_code: null,
          external_source: null, external_id: null,
        });
        counts.members += 1;

        const productId = pick(random, planWeights);
        const product = products.find((p) => p.id === productId)!;
        const length = termDays[productId]!;
        let start = joinedAt;
        let previous: string | null = null;
        let term = 0;
        let lastState = 'active';
        while (start <= anchor) {
          term += 1;
          const membershipId = `msh_${PREFIX}_${n}_${term}`;
          const startDay = Math.floor((start - localMidnight(branchId, 0)) / DAY);
          const firstMidnight = localMidnight(branchId, -startDay);
          const endsAt = firstMidnight + length * DAY; // the morning after the last covered day
          const ended = endsAt <= anchor;
          const renews = ended && random() < renewChance[productId]!;
          const cancels = !renews && ended && random() < 0.05;
          const cancelAt = cancels ? firstMidnight + Math.max(1, Math.floor(random() * (length - 1))) * DAY : null;
          const state = !ended ? (random() < 0.03 ? 'frozen' : 'active') : cancels ? 'cancelled' : 'expired';
          lastState = state;
          const desk = random() < 0.6 ? staffFor(deskStaff, branchId) : null;

          insert('memberships', membershipTemplates.get(productId)!, {
            id: membershipId, tenant_id: tenantId, member_id: memberId, product_id: productId, product_name: product.name,
            state, started_on: dayOf(branchId, firstMidnight), ends_on: dayOf(branchId, endsAt - DAY),
            auto_renew: productId === 'prd_elite_annual' ? 0 : 1, price_minor: product.priceMinor, currency: 'INR',
            freeze_days_used: 0, freeze_started_on: null, freeze_ends_on: null, grace_ends_on: null,
            cancel_effective_on: cancelAt === null ? null : dayOf(branchId, cancelAt),
            previous_membership_id: previous, primary_membership_id: null, version: 1,
            created_at: start, updated_at: ended ? endsAt : start, external_source: null, external_id: null,
          });
          counts.memberships += 1;
          insert('membership_events', eventTemplate, {
            id: `mse_${PREFIX}_${n}_${term}_a`, tenant_id: tenantId, membership_id: membershipId, from_state: 'pending_payment', to_state: 'active',
            reason: 'Payment received', actor_id: desk?.userId ?? null, actor_name: desk?.name ?? 'System', source: desk ? 'staff' : 'system', effective_at: start,
          });
          counts.membershipEvents += 1;
          if (ended) {
            insert('membership_events', eventTemplate, {
              id: `mse_${PREFIX}_${n}_${term}_e`, tenant_id: tenantId, membership_id: membershipId, from_state: 'active', to_state: cancels ? 'cancelled' : 'expired',
              reason: cancels ? 'Cancelled at the member’s request' : 'Term ended', actor_id: null, actor_name: 'System', source: 'system',
              effective_at: (cancelAt ?? endsAt) + 30 * 60_000,
            });
            counts.membershipEvents += 1;
          }

          // The term's invoice and, almost always, its payment.
          const invoiceId = `inv_${PREFIX}_${n}_${term}`;
          const tax = Math.round(product.priceMinor * 0.18);
          const total = product.priceMinor + tax;
          const paid = random() < 0.97;
          const dueAt = start + 7 * DAY;
          insert('invoices', invoiceTemplate, {
            id: invoiceId, tenant_id: tenantId, branch_id: branchId, member_id: memberId, number: `SAMPLE-${n}-${term}`,
            state: paid ? 'paid' : dueAt < anchor ? 'overdue' : 'open', issued_on: dayOf(branchId, start), due_on: dayOf(branchId, dueAt),
            currency: 'INR', subtotal_minor: product.priceMinor, discount_minor: 0, tax_minor: tax, total_minor: total,
            paid_minor: paid ? total : 0, refunded_minor: 0, voided: 0, void_reason: null, ref_type: 'membership', ref_id: membershipId,
            created_at: start, updated_at: start,
          });
          insert('invoice_lines', lineTemplate, {
            id: `inl_${PREFIX}_${n}_${term}`, tenant_id: tenantId, invoice_id: invoiceId, description: product.name, quantity: 1,
            unit_minor: product.priceMinor, discount_minor: 0, tax_rate_bp: 1800, tax_minor: tax, total_minor: total, product_id: productId,
          });
          counts.invoices += 1;
          if (paid) {
            const paymentId = `pay_${PREFIX}_${n}_${term}`;
            const paidAt = start + Math.floor(random() * 20) * 60_000;
            insert('payments', paymentTemplate, {
              id: paymentId, tenant_id: tenantId, branch_id: branchId, invoice_id: invoiceId, member_id: memberId,
              method: pick(random, payMethods), state: 'succeeded', amount_minor: total, currency: 'INR',
              provider: 'sample_fixture', provider_ref: `sample_${n}_${term}`, idempotency_key: `sample-scale-${n}-${term}`,
              recorded_by_id: desk?.userId ?? null, recorded_by_name: desk?.name ?? null, failure_reason: null, note: null,
              created_at: paidAt, settled_at: paidAt + 1_000,
            });
            counts.payments += 1;
            if (random() < 0.004) {
              const refundAt = paidAt + (1 + Math.floor(random() * 10)) * DAY;
              if (refundAt <= anchor) {
                insert('refunds', refundBase, {
                  id: `rfd_${PREFIX}_${n}_${term}`, tenant_id: tenantId, payment_id: paymentId, amount_minor: Math.round(total / 2),
                  reason: 'SAMPLE partial refund', state: 'succeeded', entitlement_reversed: 0, actor_name: desk?.name ?? 'System',
                  created_at: refundAt, provider: 'sample_fixture', provider_refund_id: `sample_rfd_${n}_${term}`,
                  idempotency_key: `sample-scale-refund-${n}-${term}`, failure_reason: null, updated_at: refundAt,
                });
                counts.refunds += 1;
              }
            }
          }

          // Visits on the days the term covered, up to today.
          const lastCovered = Math.min(cancelAt ?? endsAt, anchor);
          for (let day = firstMidnight; day < lastCovered; day += DAY) {
            if (random() >= propensity) continue;
            const enteredAt = day + pick(random, hourWeights) * 3_600_000 + Math.floor(random() * 60) * 60_000;
            if (enteredAt > anchor) continue;
            visitNumber += 1;
            lastVisitAt = enteredAt;
            const denied = random() < 0.01;
            insert('check_ins', checkInTemplate, {
              id: `chk_${PREFIX}_${n}_${visitNumber}`, tenant_id: tenantId, branch_id: branchId, member_id: memberId,
              method: pick(random, methods), decision: denied ? 'denied_membership_inactive' : 'granted',
              entered_at: enteredAt, exited_at: denied ? null : enteredAt + (45 + Math.floor(random() * 60)) * 60_000, auto_closed: 0,
              override_by_id: null, override_by_name: null, override_reason: null, visit_number: denied ? null : visitNumber,
              external_source: null, external_id: null,
            });
            counts.checkIns += 1;
          }

          if (renews) {
            previous = membershipId;
            start = endsAt + (random() < 0.7 ? 0 : Math.floor(random() * 5) * DAY) + 10 * 3_600_000;
          } else if (ended && random() < 0.12) {
            previous = null; // a return after a gap: won back
            start = endsAt + (30 + Math.floor(random() * 150)) * DAY + 11 * 3_600_000;
          } else {
            break;
          }
        }
        database.prepare('update members set last_visit_at = ?, lifecycle = ? where id = ?').run(
          lastVisitAt,
          lastState === 'active' || lastState === 'frozen' ? (lastState === 'frozen' ? 'frozen' : 'active') : 'expired',
          memberId,
        );
      }

      // Leads, at about three for every five members added, with their stage history.
      const leadsInBatch = Math.round((Math.min(toAdd, batchStart + BATCH) - batchStart) * 0.6);
      for (let l = 0; l < leadsInBatch; l += 1) {
        const n = String(counts.leads + 1).padStart(6, '0');
        const leadId = `led_${PREFIX}_${n}`;
        const branchId = pick(random, branchWeights);
        const createdAt = localMidnight(branchId, Math.floor(random() * 730)) + (8 + Math.floor(random() * 13)) * 3_600_000;
        const owner = staffFor(salesStaff, branchId);
        const path = ['new'];
        const ladder = ['contacted', 'qualified', 'trial_booked', 'trial_completed'];
        const go = [0.8, 0.65, 0.6, 0.75];
        for (let step = 0; step < ladder.length && random() < go[step]!; step += 1) path.push(ladder[step]!);
        const old = createdAt < anchor - 45 * DAY;
        const won = path.length >= 3 && random() < 0.45;
        if (won) path.push('won');
        else if (old || random() < 0.4) path.push('lost');
        let at = createdAt;
        const moves: Array<{ from: string; to: string; at: number }> = [];
        for (let m = 1; m < path.length; m += 1) {
          at += (1 + Math.floor(random() * 6)) * DAY;
          if (at > anchor) break;
          moves.push({ from: path[m - 1]!, to: path[m]!, at });
        }
        const stage = moves.at(-1)?.to ?? 'new';
        insert('leads', leadTemplate, {
          id: leadId, tenant_id: tenantId, branch_id: branchId, name: `Sample Lead ${n}`, phone: null, email: `sample.lead.${n}@example.invalid`,
          phone_normalized: null, email_normalized: `sample.lead.${n}@example.invalid`, source: pick(random, leadSources), campaign: null,
          stage, owner_id: owner?.id ?? null, expected_value_minor: 299_900, next_action_at: null, next_action_label: null,
          last_touched_at: moves.at(-1)?.at ?? createdAt, loss_reason: stage === 'lost' ? 'SAMPLE: chose another option' : null,
          converted_member_id: null, duplicate_of_id: null, tags: '[]', created_at: createdAt, updated_at: moves.at(-1)?.at ?? createdAt,
          goal: null, preferred_time: null, interested_product_id: null, utm: null, referral_code: null, trial_requested_at: null,
          trial_session_id: null, trial_preferred_time: null, trial_confirmed_session_id: null, trial_confirmed_at: null, member_id: null,
        });
        counts.leads += 1;
        moves.forEach((move, m) => {
          insert('lead_activities', activityTemplate, {
            id: `lea_${PREFIX}_${n}_${m}`, tenant_id: tenantId, lead_id: leadId, kind: 'stage_change',
            body: `Moved to ${move.to}`, actor_id: owner?.userId ?? null, actor_name: owner?.name ?? 'System',
            from_stage: move.from, to_stage: move.to, at: move.at,
          });
          counts.leadActivities += 1;
        });
      }
    })();
    if ((batchStart / BATCH) % 10 === 9) process.stderr.write(`sample-scale: ${Math.min(toAdd, batchStart + BATCH)} of ${toAdd} members\n`);
  }
  database.pragma('wal_checkpoint(TRUNCATE)');
  const totals = Object.fromEntries(
    ['members', 'memberships', 'membership_events', 'invoices', 'invoice_lines', 'payments', 'refunds', 'check_ins', 'leads', 'lead_activities', 'bookings', 'appointments', 'pos_orders']
      .map((table) => [table, (database.prepare(`select count(*) as n from ${table} where tenant_id = ?`).get(tenantId) as { n: number }).n]),
  );
  database.close();
  process.stdout.write(`${JSON.stringify({ database: path, anchor: new Date(anchor).toISOString(), added: counts, gymTotals: totals }, null, 2)}\n`);
}

/* ——— time ——————————————————————————————————————————————————————— */

interface Timing { read: string; scope: string; samples: number; p50Ms: number; p95Ms: number; maxMs: number; rows?: number }

async function time(path: string): Promise<void> {
  const samples = option('samples', 20);
  const warmups = 2;
  // Who the owner is, read before the scoped client opens the database.
  const raw = new Database(path, { readonly: true });
  const owner = raw.prepare("select u.id, u.name, u.tenant_id as tenantId from users u join tenants t on t.id = u.tenant_id where t.slug = 'shark' and u.role = 'owner' limit 1").get() as
    | { id: string; name: string; tenantId: string }
    | undefined;
  if (!owner) refuse('the SAMPLE gym has no owner.');
  const branches = (raw.prepare('select id, timezone as timeZone from branches where tenant_id = ? order by id').all(owner.tenantId) as Array<{ id: string; timeZone: string }>);
  const members = (raw.prepare('select count(*) as n from members where tenant_id = ? and deleted_at is null').get(owner.tenantId) as { n: number }).n;
  raw.close();

  process.env.NODE_ENV ??= 'test';
  const { withTenant } = await import('../src/db/tenant-scope.js');
  const analytics = await import('../src/services/analytics.js');
  const { exportAnalytics } = await import('../src/services/analytics-export.js');
  const { ANALYTICS_EXPORT_KINDS } = await import('@shark/contracts/analytics');
  type Ctx = Parameters<typeof analytics.overviewAnalytics>[0];

  const ctx = {
    requestId: 'req_sample_scale', sessionId: 'ses_sample_scale', authMethod: 'cookie', tenantId: owner.tenantId, userId: owner.id,
    memberId: null, staffId: null, role: 'owner', name: owner.name, branchIds: branches.map((b) => b.id), activeBranchId: null,
    permissions: [], impersonatorId: null, reauthenticatedAt: Date.now(),
  } as unknown as Ctx;

  const zone = branches[0]!.timeZone;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
  const month = { from: `${today.slice(0, 8)}01`, to: today };
  const year = { from: `${today.slice(0, 4)}-01-01`, to: today };
  const scopes: Array<[string, Record<string, string>]> = [
    [`gym, month to date (${month.from} to ${month.to})`, month],
    [`gym, year to date (${year.from} to ${year.to})`, year],
    [`one branch (${branches[0]!.id}), year to date`, { ...year, branchId: branches[0]!.id }],
  ];
  const reads: Array<[string, (input: Record<string, string>) => unknown]> = [
    ['scopes', () => analytics.analyticsScopes(ctx)],
    ['overview', (i) => analytics.overviewAnalytics(ctx, i as never)],
    ['revenue', (i) => analytics.revenueAnalytics(ctx, i as never)],
    ['members', (i) => analytics.membersAnalytics(ctx, i as never)],
    ['members/list (churned)', (i) => analytics.memberListAnalytics(ctx, { ...i, kind: 'churned' } as never)],
    ['members/list (new)', (i) => analytics.memberListAnalytics(ctx, { ...i, kind: 'new' } as never)],
    ['cohorts', (i) => analytics.cohortAnalytics(ctx, i as never)],
    ['peak-hours', (i) => analytics.peakHoursAnalytics(ctx, i as never)],
    ['utilisation', (i) => analytics.utilisationAnalytics(ctx, i as never)],
    ['leads', (i) => analytics.leadsAnalytics(ctx, i as never)],
    ['staff', (i) => analytics.staffAnalytics(ctx, i as never)],
    ['dues', (i) => analytics.duesAnalytics(ctx, i as never)],
    ['store', (i) => analytics.storeAnalytics(ctx, i as never)],
  ];

  const measure = (read: string, scope: string, run: () => unknown): Timing => {
    const taken: number[] = [];
    let rows: number | undefined;
    for (let attempt = 0; attempt < warmups + samples; attempt += 1) {
      // An export needs a sign-in within the last five minutes, and the run is longer than that:
      // the owner counts as having just signed in again before each sample.
      (ctx as unknown as { reauthenticatedAt: number }).reauthenticatedAt = Date.now();
      const started = performance.now();
      const body = JSON.stringify(withTenant(owner.tenantId, run));
      const elapsed = performance.now() - started;
      if (attempt >= warmups) taken.push(elapsed);
      if (attempt === 0 && read.startsWith('export')) rows = (JSON.parse(body) as { rows: number }).rows;
    }
    taken.sort((a, b) => a - b);
    const at = (p: number) => Number(taken[Math.max(0, Math.ceil(p * taken.length) - 1)]!.toFixed(1));
    return { read, scope, samples: taken.length, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: Number(taken.at(-1)!.toFixed(1)), ...(rows === undefined ? {} : { rows }) };
  };

  const results: Timing[] = [];
  for (const [scope, input] of scopes) {
    for (const [read, run] of reads) {
      if (read === 'scopes' && scope !== scopes[0]![0]) continue;
      const timing = measure(read, scope, () => run(input));
      results.push(timing);
      process.stderr.write(`${scope} · ${read}: p50 ${timing.p50Ms} ms, p95 ${timing.p95Ms} ms\n`);
    }
  }
  for (const kind of ANALYTICS_EXPORT_KINDS) {
    const timing = measure(`export ${kind}`, scopes[1]![0], () => exportAnalytics(ctx as never, { ...year, kind } as never));
    results.push(timing);
    process.stderr.write(`export ${kind}: p50 ${timing.p50Ms} ms, p95 ${timing.p95Ms} ms\n`);
  }
  process.stdout.write(`${JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, database: path, databaseDir: dirname(path), members, samplesPerRead: samples, warmups, results }, null, 2)}\n`);
}

const command = process.argv[2];
const path = databasePath();
if (command === 'generate') generate(path);
else if (command === 'time') await time(path);
else refuse('usage: sample-scale.ts generate [--members 50000] | time [--samples 20]');
