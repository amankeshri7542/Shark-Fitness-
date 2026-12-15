# Migrations and restoring a backup

Status: backup, restore check and the restore drill run in CI (`Pilot stack`) and in `pnpm db:backup:verify`.
**Not yet rehearsed on a real host:** a restore into the live database, an off-site restore from a real bucket, and
recovery onto a new server.

Full background: [PILOT-HOSTING.md](../../PILOT-HOSTING.md) §9, §10 and §12;
[PRODUCTION-READINESS.md](../../PRODUCTION-READINESS.md) §1, §2 and §14.

## Migrations

- 41 migrations, `shark-fitness/infrastructure/migrations/0000` to `0040`. Forward only; there are no down migrations.
- They run on every container start (`docker-entrypoint.sh` → `pnpm db:migrate` →
  `apps/api/src/db/migrate.ts`). That applies the generated SQL, then the extra triggers and partial indexes
  (`extras` in `migrate.ts`), idempotently.
- `/ready` answers 503 with `"schema":"missing"` when the schema is incomplete (`apps/api/src/lib/readiness.ts`).
- CI fails on schema drift (`pnpm -F @shark/api db:check-drift`).

To run them by hand (rarely needed; a deploy does it):

```bash
cd /srv/shark-fitness/src/deploy/pilot
docker compose run --rm --no-deps -T --entrypoint pnpm app -s run db:migrate
```

If a migration fails: stop. Do not edit the database by hand. Keep the logs and the `pre-deploy` copy, roll back
([Deploy and roll back](deploy-and-rollback.md)), and fix the migration in code.

## Backups that exist

| Kind | When | Where |
|---|---|---|
| `nightly` | 02:00 India time, systemd timer `shark-backup.timer` | `/srv/shark-fitness/backups/nightly/` |
| `pre-deploy` | Before every `deploy.sh` when a database exists | `/srv/shark-fitness/backups/pre-deploy/` |
| `manual` | `deploy/pilot/backup.sh` with no argument | `/srv/shark-fitness/backups/manual/` |
| off-site | Each of the above, when `SHARK_BACKUP_OFFSITE_REMOTE` and `SHARK_BACKUP_AGE_RECIPIENT` are set | `<remote>/<kind>/shark-<time>.db.age` |

Each copy is `shark-<UTC time>.db`, its `.manifest.json` (size and SHA-256) and, when there are uploads, a
`.media.tar`. `backup.sh` restores each copy into a scratch path to prove it before it prunes anything
([`deploy/pilot/backup.sh`](../../../../deploy/pilot/backup.sh), `scripts/sqlite-backup.mjs`).

Local copies sit on the same disk as the database. Only off-site copies survive losing the server, and none is
configured yet.

## Before any restore

1. Decide the cut-off: which copy, and what will be lost after it. Tell the owner.
2. Keep the current (bad) database: run `/srv/shark-fitness/src/deploy/pilot/backup.sh` (it goes to `manual/`).
3. Stop writers: `docker compose stop app`. The door and the desk stop admitting people.
4. Make sure you have the same `SHARK_MFA_ENCRYPTION_KEY` the copy was written with. Without it, staff two-step
   secrets, webhook secrets and members' health notes in the copy cannot be read
   ([Secrets and keys](secrets-and-keys.md)).

## Restore on the same server

1. Drill the copy first, without touching the live app:

   ```bash
   /srv/shark-fitness/src/deploy/pilot/restore-drill.sh --gym <gym code> --email <owner email> /srv/shark-fitness/backups/<kind>/shark-<time>.db
   ```

   A pass ends with `drill=passed`.
2. Put it in place (the same commands as PILOT-HOSTING §12):

   ```bash
   cd /srv/shark-fitness/src/deploy/pilot
   docker compose stop app
   install -d -m 700 -o 1000 -g 1000 /srv/shark-fitness/backups/restore
   install -m 600 -o 1000 -g 1000 -t /srv/shark-fitness/backups/restore shark-<time>.db shark-<time>.db.manifest.json
   docker compose run --rm --no-deps -T --entrypoint pnpm app -s run db:restore /var/backups/shark-fitness/restore/shark-<time>.db /var/lib/shark-fitness/shark.db --replace --yes-replace
   docker compose up -d
   ```

   Copy the `.media.tar` beside the `.db` too when it exists. `db:restore` checks the manifest and every media file
   before it replaces anything, and refuses to overwrite without both `--replace` and `--yes-replace`.
3. Check `/ready`, sign in as the owner, and compare members, balances and today's check-ins with reception's records.
4. **Erasures.** Erasures completed after the copy was taken show as still open in Settings → Privacy. Apply them
   again before the gym reopens. Requests made after the copy are missing; re-enter them from the off-server erasure
   log (PILOT-HOSTING §9, "Retention and deleted members").
5. Re-enter anything written after the copy from reception's paper or till records.

## Restore from off-site, or onto a new server

Follow PILOT-HOSTING §10 ("Drilling an off-site copy") and §12. The private age key comes to the server only for the
restore, lives in `/run`, and is shredded straight after. **Not yet rehearsed: no bucket or key exists.**

## Monthly

Run the restore drill on a copy that has been off the server (PILOT-HOSTING §10) and record the output under
"Evidence" there.