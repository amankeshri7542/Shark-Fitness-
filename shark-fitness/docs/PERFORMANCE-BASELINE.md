# Performance baselines

Three measurements: the S11 re-run and pilot-scale load test of 15 December 2026
(first, below), the 5,000-member HTTP baseline of 27 August 2026, and the S10
analytics reads at 50,000 SAMPLE members of 15 December 2026 (at the end).

## S11: re-run, load test and budgets (15 December 2026)

Measured 15 December 2026 (about 13:45 to 13:52 UTC) on a **shared cloud container** (4 vCPU, 15 GB, Linux x64,
Node 22.23.5), the same kind of host as the S10 run and not the August laptop, so the two sets of numbers are not a
before and after of the code. Nothing else of this build ran during the timed runs. SAMPLE data only; no number
below is a business figure or a service-level objective (PRD §13 sets none).

### 5,000-member HTTP baseline, re-run (K-43)

`pnpm perf:baseline`, unchanged script (production API, 20 sequential samples per route after 2 warm-ups). The
fixture: 5,000 members and memberships, 5,056 invoices, 4,060 payments, 6,819 bookings, 5,213 check-ins, 504 tickets,
353 stock movements; 31.1 MB.

| Surface | p50 (ms) | p95 (ms) | 27 Aug p95, laptop (ms) |
|---|---:|---:|---:|
| Dashboard | 19.94 | 25.09 | 11.68 |
| Member directory, offset 2,400 | 13.55 | 14.84 | 8.11 |
| Member detail | 10.67 | 14.63 | 3.47 |
| Retention report | 17.66 | 20.93 | 9.18 |
| Revenue report | 25.99 | 28.37 | 15.96 |
| Attendance report | 24.49 | 28.39 | 17.07 |
| Automation planning | 135.96 | 166.62 | 71.81 |

Every route is about 1.5 to 4 times its August figure. The host changed (Apple silicon laptop to a shared x64
container) and so did the code (S01 to S10 added tenant scope, licence checks and more of the dashboard), and one
run cannot separate the two. No route changed its order: automation planning is still the slowest by a wide margin.
Nothing here was investigated further in S11.

### Load test at pilot scale (`pnpm perf:load`)

`scripts/load-test.mjs`: a fresh migrated and seeded database grown with `sample:scale generate --members 2000` to
2,000 SAMPLE members over the seed's three branches (90,250 check-ins of history), the production API with jobs off,
and four people at once for 60 s, each a real session with two requests in flight: reception and the branch manager
checking members in at the desk and booking them into the next 109 upcoming Koramangala classes, and two members
opening the app's home and timetable. The target rate, 7 requests a second per person (28 in all), is an engineering
choice that stays under the API's per-person and per-gym rate limits so the run measures the server, not the
limiter; it is not a forecast of pilot traffic. Two runs; the second, after the script began recording the problem
code of each refusal, is the one recorded:

| Flow | Requests | Answers | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |
|---|---:|---|---:|---:|---:|---:|
| Desk check-in | 231 | 214 × 200, 17 × 409 CONFLICT | 35.1 | 103.3 | 185.8 | 272.5 |
| Desk booking | 421 | 377 × 200, 24 × 409 CAPACITY_EXHAUSTED, 14 × 409 CONFLICT, 6 × 409 BOOKING_WINDOW_CLOSED | 28.8 | 82.6 | 132.1 | 212.1 |
| Member home | 420 | 420 × 200 | 34.7 | 113.5 | 184.1 | 409.8 |
| Member timetable | 420 | 420 × 200 | 32.0 | 112.4 | 167.8 | 386.9 |

1,492 requests in 60 s, 24.8 a second achieved of the 28 targeted, **no 5xx and no failed request**. The 409s are
the rules working, not errors: a class filled up, a class's booking window had closed, or the booking already
existed or its spot was taken (CONFLICT; the script records the code, not which of the two); the SAMPLE data leaves 288 Koramangala members with a visit still open, and the desk refuses a second entry
for someone inside. The first run (same script, before refusal codes were recorded) gave 1,500 requests, 0 server
errors and p95 of 82 ms (check-in), 98 ms (booking), 150 ms (member home) and 129 ms (timetable): the spread between
two runs on this host is tens of milliseconds at p95.

What this shows: one instance on this host serves this mix at this rate with p95 around 100 ms and no errors. Reads
slow down under concurrent writes because SQLite has one writer and better-sqlite3 runs each statement on the event
loop; the member home p95 is about 13 ms alone (next section) and about 110 ms here. What it does not show: a
higher rate, a longer soak, the production disk, more than one gym, or the hosted pilot (K-133).

### API p95 budgets (`pnpm perf:budget`, verify-ci and CI)

`apps/api/scripts/p95-budget.ts` calls six hot reads in process through the full middleware chain on a scratch
seeded database (5 warm-ups, 40 timed calls each, one at a time). The budgets in `apps/api/perf-budgets.json` were
derived from four measured runs on this host: 4 times the worst p95 seen, rounded up to 5 ms, at least 25 ms, to
leave room for a slower CI runner. Latest run (ms):

| Read | p95 | Budget |
|---|---:|---:|
| `GET /v1/admin/dashboard` (manager) | 13.2 | 50 |
| `GET /v1/admin/members?limit=50` | 4.4 | 25 |
| `GET /v1/admin/schedule` | 5.3 | 25 |
| `GET /v1/member/home` | 13.3 | 60 |
| `GET /v1/member/schedule` | 13.4 | 70 |
| `GET /v1/me` | 2.7 | 25 |

These are on the seed's 39 members, so they catch a regression in code (a query in a loop, a lost index on a small
table), not growth in data; the baseline and load test above cover data. Whether CI's runner fits inside these
budgets is proved only by the first CI run (K-134).

### Bundle budgets (`node scripts/bundle-budgets.mjs`, verify-ci and CI)

Gzipped, production build, Vite 6.4.6 (budget = this measurement plus about 10%, in `scripts/bundle-budgets.json`):

| App | First load | All scripts | Largest lazy chunk |
|---|---:|---:|---:|
| Console | 250.9 KiB (budget 276) | 551.4 KiB (607) | 46.3 KiB, the QR reader (51) |
| Member app (S12) | 133.0 KiB (budget 147) | 282.5 KiB (311) | 13.1 KiB, Workout (15) |

The member app was 165.1 KiB first load (budget 182) and 310.1 KiB in all (342) at S11. In S12 Zod and the contract
schemas left its entry chunk (the app imports `@shark/contracts/browser` and types only; a test keeps it so), which
took the entry chunk from 67.5 to about 34 KiB, and its budgets came down with it (PHASE-NOTES-member, S12).

The website keeps its own budgets (`pnpm -F @shark/website budgets`). Lighthouse floors are checked in CI only
(`scripts/lighthouse-floors.json`, K-73).

## 5,000 members, HTTP routes (27 August 2026)

Measured 27 August 2026 with `pnpm perf:baseline`, Node 22.23.2 on
darwin-arm64. The script creates a fresh migrated/seeded WAL database, expands
Shark Fitness to 5,000 members across three branches, boots the production API,
signs in as the seeded owner, warms each route twice, then records 20 sequential
HTTP samples per route.

The 24.8 MB fixture contained 5,000 memberships, 5,068 invoices, 4,072
payments, 8,079 bookings, 5,225 check-ins, 504 support tickets and 348 stock
movements. Money remained integer minor units and booking allocation stayed
within each class capacity.

### Results

| Surface | p50 (ms) | p95 (ms) |
|---|---:|---:|
| Dashboard | 10.07 | 11.68 |
| Member directory, offset 2,400 | 7.29 | 8.11 |
| Member detail | 3.01 | 3.47 |
| Retention report | 8.85 | 9.18 |
| Revenue report | 14.89 | 15.96 |
| Attendance report | 16.73 | 17.07 |
| Automation planning | 57.95 | 71.81 |

### Evidence-led optimizations

The first run found two materially slower paths:

| Surface | Before p95 (ms) | After p95 (ms) | Change |
|---|---:|---:|---:|
| Attendance report | 190.09 | 17.07 | -91.0% |
| Automation planning | 304.93 | 71.81 | -76.4% |

Automation planning performed two indexed dedupe reads per audience member and
re-read identical branch policy/account facts inside the subject loop. At
5,000 candidates that was up to 10,000 dedupe queries. Planning now calculates
event keys once, loads prior delivery/run keys in two bounded set queries,
loads account/consent state in sets, and resolves quiet-hour policy once per
branch. Its send, consent, account-state and dedupe decisions remain covered by
the existing integration suites.

Attendance loaded 5,225 rows through `checkins_branch_time_idx`, then created a
new `Intl.DateTimeFormat` for every local-hour conversion. Reusing pure
timezone formatter instances removed that CPU cost without caching any
authorization, balance, branch policy or other mutable business decision.

`EXPLAIN QUERY PLAN` on the measured database confirmed:

- membership audience uses `memberships_tenant_state_idx` plus the members
  primary key;
- attendance range reads use `checkins_branch_time_idx`;
- batched delivery dedupe uses `automation_deliveries_event_uq`;
- sent-run dedupe uses the partial `automation_runs_sent_uq` index.

No additional index was added: the measured plans already use the intended
indexes, and the post-change p95 values did not justify extra write/storage
cost.

### Limits of this result

This is a repeatable single-instance, warm-cache, sequential baseline on one
developer machine. It is not a concurrency, soak, disk-failure or hosted-volume
benchmark, and it does not establish a service-level objective. Run the same
command on the intended production disk and retain its output before onboarding
a gym; investigate material regressions against these route shapes rather than
treating the absolute laptop numbers as a promise.

## S10 analytics at 50,000 SAMPLE members (15 December 2026)

Measured 15 December 2026 (11:27 UTC) on a **shared cloud container** (4 vCPU, 15 GB, Linux x64, Node 22.23.5).
Other work ran on the same host at other times; nothing else of this build ran during the timed run, but a shared
host gives no guarantee about neighbours, so treat the numbers as an order of magnitude, not a promise.

### What was measured

```
SHARK_DB=/tmp/s10a-scale/shark.db pnpm -F @shark/api migrate
SHARK_DB=/tmp/s10a-scale/shark.db pnpm -F @shark/api seed
SHARK_DB=/tmp/s10a-scale/shark.db pnpm -F @shark/api sample:scale generate   # 2 min 37 s, 1.43 GB
SHARK_DB=/tmp/s10a-scale/shark.db pnpm -F @shark/api sample:scale time       # p50 / p95 of 20 samples after 2 warm-ups
```

`sample:scale generate` (`apps/api/scripts/sample-scale.ts`) refuses the default dev database and anything under
`apps/api/data`. It fills the seeded SAMPLE gym (3 branches) to 50,000 members, all named "Sample Member n" with
`example.invalid` addresses, from a fixed seed, joining over the two years before the run: 183,268 membership terms,
346,358 membership events, 183,324 invoices and lines, 177,959 payments, 717 refunds, 2,173,823 check-ins,
30,011 leads and 84,280 lead activities. Class bookings (3,549), PT appointments (0), store orders (18) and credit
notes stay at seed volume (K-113).

`sample:scale time` calls each analytics service in process, as the seeded owner, inside the tenant scope, and
includes `JSON.stringify` of the answer. It does not include HTTP, the session and permission middleware or the
network. The database is read as the app reads it:
WAL, no `ANALYZE` (the app never runs it). Reads run one at a time.

### Results (ms)

| Read | Gym, 1 to 15 Dec p50 | p95 | Gym, 1 Jan to 15 Dec p50 | p95 | One branch, 1 Jan to 15 Dec p50 | p95 |
|---|---:|---:|---:|---:|---:|---:|
| scopes | 0.3 | 0.8 | | | | |
| overview | 339.7 | 355.2 | 5,297.3 | 5,589.1 | 3,094.6 | 3,252.4 |
| revenue | 95.2 | 103.7 | 1,915.5 | 2,141.4 | 946.6 | 1,062.9 |
| members | 319.9 | 342.0 | 3,163.2 | 4,281.7 | 2,150.4 | 2,232.2 |
| members list, churned | 150.6 | 176.4 | 1,749.0 | 1,967.7 | 1,230.1 | 1,313.1 |
| members list, new | 69.7 | 76.4 | 1,214.2 | 1,298.0 | 820.8 | 915.1 |
| cohorts | 12.0 | 15.8 | 344.7 | 403.4 | 168.6 | 210.2 |
| peak hours | 174.6 | 216.5 | 3,427.1 | 3,761.8 | 1,257.6 | 1,468.2 |
| utilisation | 4.2 | 6.1 | 14.4 | 15.8 | 1.9 | 2.3 |
| leads | 9.6 | 12.6 | 263.7 | 295.0 | 121.8 | 149.4 |
| staff | 57.4 | 65.7 | 1,005.5 | 1,057.8 | 943.8 | 997.3 |
| dues | 21.4 | 26.9 | 21.9 | 24.2 | 5.3 | 6.3 |
| store | 1.2 | 1.6 | 1.1 | 1.5 | 0.8 | 0.9 |

CSV export, whole gym, 1 Jan to 15 Dec (the read plus the table and the CSV):

| Export | p50 | p95 |
|---|---:|---:|
| overview | 5,206.3 | 5,422.8 |
| revenue | 1,869.2 | 2,038.2 |
| members | 3,111.4 | 5,050.1 |
| cohorts | 350.7 | 396.5 |
| peak hours | 3,469.3 | 3,656.0 |
| class utilisation | 13.2 | 16.8 |
| PT utilisation | 12.9 | 14.7 |
| leads | 274.7 | 326.5 |
| staff | 1,018.8 | 1,082.1 |
| dues | 21.3 | 24.0 |
| store | 2.1 | 3.0 |

A month-to-date read of the whole gym answers in under 0.4 s at p95. A year-to-date read of the whole gym takes
seconds: overview 5.6 s, members 4.3 s, peak hours 3.8 s, revenue 2.1 s at p95 (K-112).

### What the first run found, and what changed

The first timing, on the same data with the indexes as first written, took 6.7 s (p50) for a month-to-date
overview and, for the year to date, 64.9 s for the overview, 52 s for members, 27 s and 22 s for the two member
lists, 20 s for cohorts and 9.8 s for peak hours. A single branch's year-to-date overview did not finish in five
minutes. The query-plan test passed throughout. Two causes:

1. **Full scans in disguise.** The tenant scope adds `tenant_id = ?` to every statement. Without table statistics
   SQLite takes that one equality as selective, so an index that leads with `tenant_id` wins over a better one that
   does not: "these 500 members' terms" read every term the gym ever sold, through `memberships_tenant_created_idx
   (tenant_id=?)`, 50 times per read. Migration 0038 now leads every analytics index with `tenant_id`, adds
   covering indexes for terms by member and visits by branch and time, and partial indexes for unpaid invoices and
   desk overrides. Invoice lines, class bookings and store order lines are reached through the period's parent ids
   (`(tenant_id, parent_id)`), not by reading every line.
2. **An id list walked once per row.** With one branch, `branch_id in (?)` is an equality, and a join that repeated
   the period filter on both sides of `invoice_id in (select id …)` drove from the invoices and walked the whole id
   list for each one. The filter now sits in the subquery only.

Smaller changes: zone offsets cached per zone per UTC day (resolved per quarter hour only on a day with a clock
change); visits grouped by branch only when no heatmap is drawn; unique visitors read once when a group holds
every branch.

`s10-analytics-query-plan.integration.test.ts` now explains every report at the whole gym and at one branch and
fails on a full scan, a tenant-only search of a growing table, or an id list nested in a range loop. Wall-clock
time is not asserted in CI.

### Where the remaining time goes

At year scope the cost is in reading and mapping rows, not in finding them: the churn read walks about 100,000
term endings and every term of those members, the sales read about 60,000 terms with their history, payments join
their invoices for about 180,000 rows, and peak hours groups 1.1 million visits into quarter hours. Drizzle's row
mapping and garbage collection are a visible share. Precomputed daily roll-ups would remove most of it; that is
not done (K-112).

### Limits of this result

In process, sequential, warm cache, one shared container; not HTTP, not concurrent, not the production disk, not
an SLO. Bookings, PT, store and credit notes were not scaled. The figures follow the data the generator writes
(renewal and churn rates are generator settings, not business figures). Run `sample:scale` on the intended
hardware before onboarding a large gym.
