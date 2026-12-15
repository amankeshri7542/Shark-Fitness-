# Operator runbooks (release candidate 1)

Short procedures for the person who runs the server. They are written for the one-server pilot host in
[PILOT-HOSTING.md](../../PILOT-HOSTING.md) (`deploy/pilot/` at the repository root) and match what the scripts and code
do today. They link to the longer documents instead of repeating them.

No server exists yet. So nothing below has been done on a real host. Each runbook says which steps have been rehearsed
somewhere (CI, a laptop) and which are **not yet rehearsed**.

| Runbook | Use it when |
|---|---|
| [Deploy and roll back](deploy-and-rollback.md) | Shipping a new commit, or going back to the last one |
| [Migrations and restoring a backup](migrations-and-restore.md) | A migration fails, data is wrong, or the server is lost |
| [Secrets and keys](secrets-and-keys.md) | A secret may have leaked, or someone with access leaves |
| [Provider outage](provider-outage.md) | Razorpay, SMS, WhatsApp, email, push or the error collector is down |
| [Privacy requests and breaches](privacy-requests-and-breach.md) | A member asks for their data, or personal data may be exposed |
| [Scheduled jobs: on-call checks](scheduled-jobs-on-call.md) | Daily and weekly checks, or a job alert fires |

## Rehearsal status at a glance

| What | Where it has run | On a real host |
|---|---|---|
| Provision, deploy, HTTPS, empty gym, nightly backup, restore drill, off-site copy to a local rclone remote, redeploy | CI `Pilot stack` workflow on every change to `deploy/pilot/` (green on `main` at 7c8e3ad) | not yet rehearsed |
| `pnpm db:backup:verify` (backup, restore, boot, sign in) | `scripts/verify-ci.sh` and CI `verify` | not yet rehearsed |
| Rolling back to an older commit | never | not yet rehearsed |
| Restoring onto a new server | never | not yet rehearsed |
| Rotating any secret or key | never | not yet rehearsed |
| A real provider outage | never (no provider is connected) | not yet rehearsed |
| A rights request answered by a person | API, component and Playwright tests only | not yet rehearsed |
| A breach handled end to end | never | not yet rehearsed |
| Alerts reaching a phone | never (no alert account exists) | not yet rehearsed |

## Paths used in these runbooks

| On the server | What |
|---|---|
| `/srv/shark-fitness/src` | The git checkout; `deploy/pilot/` is inside it |
| `/srv/shark-fitness/shark.env` | Secrets and options, mode 600, never in git |
| `/srv/shark-fitness/data/shark.db` | The database (`/var/lib/shark-fitness/shark.db` inside the container) |
| `/srv/shark-fitness/data/media/` | Private uploads (`SHARK_MEDIA_DIR`, fixed in `compose.yaml`) |
| `/srv/shark-fitness/backups/{nightly,pre-deploy,manual}/` | Backup copies and their manifests |

Run `docker compose` commands from `/srv/shark-fitness/src/deploy/pilot`.