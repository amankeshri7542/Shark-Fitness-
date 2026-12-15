# Runbook: on-call checks for the scheduled jobs

**Status: not yet rehearsed** on a hosted server. The scheduler, its health view and the metrics are covered by API
tests (`apps/api/src/__tests__/scheduler-observability.integration.test.ts`, `s11-jobs-per-gym.integration.test.ts`, `metrics.integration.test.ts`). No alert has been wired to a
real channel yet (see [`docs/OPERATIONS-ALERTS.md`](../../OPERATIONS-ALERTS.md); its accounts are needs Aman).

## How the scheduler works

- One process runs every job on a timer (`apps/api/src/jobs/scheduler.ts`, list `JOBS`). There is one server, so
  there is one scheduler. Do not run a second copy of the API against the same database.
- `SHARK_DISABLE_JOBS=true` turns every job off. Use it only for a maintenance window, and turn it back on.
- Each run writes a row in `job_runs`: start, finish, status, duration, a short summary, an error category and the
  release it ran on.
- A per-gym job sweeps each gym in turn. One gym failing does not stop the others; the run is marked failed with
  `gymsFailed` and the first error in its summary.
- An async job still running from the last tick is skipped, not doubled.
- Every failure is sent to the error reporter tagged `job=<name>` (and the gym, for a per-gym job).

## The 21 jobs

| Job | Every | Scope | What it does |
|---|---|---|---|
| `deliver-automation-queue` | 1 min | per gym | Sends queued automation messages |
| `deliver-push-queue` | 1 min | system | Sends queued push notifications |
| `run-automations` | 1 h | per gym | Runs the automations that are due |
| `expire-memberships` | 6 h | per gym | Moves memberships to grace or expired by date |
| `start-scheduled-pauses` | 15 min | per gym | Starts membership pauses that were booked ahead |
| `roll-up-metrics` | 6 h | per gym | Builds the daily figures the dashboards read |
| `close-stale-check-ins` | 30 min | system | Closes visits left open at branch closing time |
| `expire-waitlist-offers` | 1 min | per gym | Ends unanswered waitlist offers and offers the next person |
| `release-expired-holds` | 1 min | per gym | Releases spots held during checkout |
| `run-dunning` | 15 min | per gym | Moves unpaid invoices through reminder steps |
| `run-autopay` | 15 min | per gym | Renews by autopay. **Mock provider**; autopay is off in every gym's settings |
| `sync-devices` | 15 min | system | Syncs door devices. **Mock driver only** |
| `sync-gym-software` | 1 h | system | Syncs with other gym software. **Mock**, schedule off by default |
| `extend-class-series` | 6 h | per gym | Adds future sessions to repeating classes |
| `prune-operational-data` | 24 h | system | Deletes old operational rows (`pruneOperationalData`); marks lapsed challenge invitations expired |
| `reconcile-payments` | 6 h | system | Matches payments against the provider |
| `deliver-webhooks` | 30 s | system | Sends gym webhooks; turns an endpoint off after 15 failures |
| `purge-withdrawn-photos` | 1 h | system | Deletes progress photos after consent is withdrawn (30 days) |
| `apply-privacy-retention` | 24 h | per gym | Applies the owner's retention periods. Does nothing while none is set (K-140) |
| `deliver-notifications` | 1 min | per gym | Sends member notifications on push, email, SMS, WhatsApp |
| `generate-tasks` | 15 min | per gym | Turns operational alerts into tasks for staff |

## Where failures show

| Where | What you see | Who can see it |
|---|---|---|
| Platform console → Health (`GET /v1/platform/health`, `services/platform.ts`) | Each job: `healthy`, `failing` (last run failed), `stale` (no run within twice its interval, at least 5 min), `never`, or `disabled` | Platform admin |
| Error reporter (Sentry or ntfy, `lib/error-reporting.ts`) | One report per failure, tagged `job` | Whoever gets the alerts (needs Aman) |
| `/metrics` (only when `SHARK_METRICS_TOKEN` is set, bearer token) | `job_runs_total` by outcome; `job_last_success_timestamp_seconds` per job | A scraper, if one is set up (none is) |
| `/ready` | `scheduler: enabled` or `disabled` | Uptime monitor (A1) |
| `job_runs` table | Full history | Server shell |

Alerts that cover jobs: A4 (failed twice in an hour), A5 (not succeeded for twice its interval). A5 needs a
scraper; until one exists, check Platform → Health by hand.

## Checks

**Daily (2 minutes)**

1. Platform console → Health. Every job should be `healthy`. `disabled` is wrong unless a maintenance window is on.
2. Any `failing` job: read its last error category. Find the error reports tagged with that job.

**Weekly**

1. Look for jobs that fail now and then (in `job_runs`, failed rows in the last 7 days).
2. Check that the backup check (A6) and uptime monitor (A1) are green. Those are not scheduler jobs but share the
   on-call.

**After a deploy or restart**

1. `/ready` shows `scheduler: enabled`.
2. Within 5 minutes, the 1-minute jobs show `healthy` and the release matches the one you deployed.

## What to do when a job fails

| Sign | First step |
|---|---|
| One gym fails, others pass | Read the error report for that gym. The other gyms are fine; the job retries on its next tick |
| Every run of a job fails | Check the error category. If it started with a deploy, roll back ([deploy-and-rollback.md](deploy-and-rollback.md)) |
| A job is `stale` | The process may be stuck. Check `/ready` and the container logs; restart the app container |
| Every job is `stale` or `never` | Check `SHARK_DISABLE_JOBS` in `/srv/shark-fitness/shark.env` |
| Messages not going out | See [provider-outage.md](provider-outage.md). Notifications retry twice (after 1 and 5 minutes) and then stop |
| A webhook endpoint turned off (A10) | Tell the gym; they fix the receiver and turn it on again ([provider-outage.md](provider-outage.md)) |

## Gaps

| Gap | Owner |
|---|---|
| Who is on call: every role in `docs/PILOT-OPERATING-PACK.md` is "Unassigned" | needs Aman |
| Alert accounts (Sentry or ntfy, UptimeRobot, healthchecks.io) and a metrics scraper for A5 | needs Aman |
| A drill: stop the API for 15 minutes on a hosted copy, confirm `stale` shows and alerts fire | not yet rehearsed |
