# Performance baselines

Two measurements: the 5,000-member HTTP baseline of 27 August 2026, and the S10
analytics reads at 50,000 SAMPLE members of 15 December 2026 (at the end).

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
