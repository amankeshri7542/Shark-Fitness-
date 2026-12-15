# Deploy and roll back

Status: **not yet rehearsed on a real host.** `deploy.sh` runs in the CI `Pilot stack` workflow, including a redeploy.
A rollback to an older commit has never been run anywhere.

Full background: [PILOT-HOSTING.md](../../PILOT-HOSTING.md) §4 and §11.

## What `deploy.sh` does

[`deploy/pilot/deploy.sh`](../../../../deploy/pilot/deploy.sh) `[ref]` (default `origin/main`; `--current` deploys the
checkout as it is):

1. Fetches and checks out the ref (detached).
2. If a database exists, takes a `pre-deploy` backup with `backup.sh pre-deploy`, because the new release migrates the
   database on start and migrations only go forward.
3. Builds the image, tags it `shark-fitness:<12-character commit>`, writes `SHARK_RELEASE` to
   `/srv/shark-fitness/release.env`.
4. `docker compose up -d`. The container entrypoint
   ([`docker-entrypoint.sh`](../../../../docker-entrypoint.sh)) runs `pnpm db:migrate`, then starts the API. It seeds
   demo data only when the database file is new **and** `SHARK_SEED_DEMO=true`; `compose.yaml` fixes it to `false`.
5. Waits up to about two minutes for `/ready` to answer with this commit as `release`, then checks the HTTPS address.

Expect 10 to 30 seconds of downtime. Deploy outside opening hours.

## Deploy

1. Check the commit is green in CI (`CI` and `Pilot stack`).
2. Tell reception. The door and the desk scan fail closed while the app restarts.
3. On the server, as root:

   ```bash
   /srv/shark-fitness/src/deploy/pilot/deploy.sh <commit-or-tag>
   ```

4. From your own machine: `curl -s https://<domain>/ready`. Expect `"status":"ready"`, `"schema":"ready"`,
   `"scheduler":"enabled"` and `"release"` equal to the commit.
5. Sign in to `/admin/` as the owner. Open Command Center and one member.
6. Check the boot line names the error reporter you expect:
   `docker compose logs app | grep api_listening` (field `errorReporter`).

## When the deploy fails

| What you see | Likely cause | Do this |
|---|---|---|
| `deploy.sh` ends without a ready line | Migration failed, or a setting is refused at boot | `docker compose logs --tail 100 app`. A refused setting names the variable (`apps/api/src/lib/config.ts`). Fix `shark.env`, then `docker compose up -d` |
| The app container restarts in a loop | The entrypoint exits on any error (`set -eu`), so a failed `db:migrate` stops the start | Roll back (below). Keep the logs |
| HTTPS does not answer, `/ready` inside works | Caddy or DNS | `docker compose logs caddy`; check the A record |

## Roll back

S12 (RC1) adds no migration, so RC1 and S11 (`7c8e3ad`) read the same schema. That makes this first rollback the easy
case. Check `git diff --stat <old>..<new> -- shark-fitness/infrastructure/migrations` before any later rollback.

1. Find the previous commit: `docker image ls shark-fitness` lists the commits built on this server, or read
   `release.env` before you deploy.
2. If the newer release added **no** migration, deploy the older commit:

   ```bash
   /srv/shark-fitness/src/deploy/pilot/deploy.sh <previous-commit>
   ```

   `deploy.sh` rebuilds from git; it does not reuse the old image tag.
3. If the newer release **did** add a migration, the older code may not read the migrated database. Restore the
   `pre-deploy` copy that `deploy.sh` took, with the older commit, as in
   [Migrations and restoring a backup](migrations-and-restore.md). Anything written since that copy is lost and must
   be re-entered from reception's records.
4. Confirm `/ready` reports the older commit. Sign in as the owner.
5. Write down what failed in [KNOWN-ISSUES.md](../../KNOWN-ISSUES.md) or an incident note.

Never run `pnpm db:seed` or `pnpm db:reset` against the gym's database. Never point `scripts/postman/run.mjs` at the
pilot; it expects the demo seed.

## Not covered

- Blue-green or zero-downtime deploys: not built (one instance only).
- Down migrations: none exist ([PRODUCTION-READINESS.md](../../PRODUCTION-READINESS.md) §14).
- The free Render demo (`render.yaml`) deploys itself from `main` and resets its data; it is not the pilot.