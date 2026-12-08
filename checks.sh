#!/usr/bin/env bash
# Shark Fitness v2 verification gate, run by the orchestrator (and by Claude sessions).
#   bash checks.sh <worktree>     prints one "<step>:pass|FAIL|skip" line per step; logs in <worktree>/.local/logs/
# Never deploys, pushes, sends messages or calls paid APIs. Ports 3600-3699 only.
set -uo pipefail
[ $# -ge 1 ] || { echo "usage: checks.sh <worktree>" >&2; exit 2; }
WT=$(cd "$1" 2>/dev/null && pwd -P) || { echo "checkout:FAIL"; exit 1; }
CO="$WT/shark-fitness"; [ -d "$CO" ] || CO="$WT"
export PATH="/home/box/opt/node22/bin:/home/box/.local/bin:$PATH" COREPACK_HOME=/home/box/.corepack CI=1 TZ=Asia/Kolkata
export SHARK_API_PORT=${SHARK_API_PORT:-3600} PORT=${PORT:-3600} SHARK_MEMBER_DEV_PORT=${SHARK_MEMBER_DEV_PORT:-3601} SHARK_ADMIN_DEV_PORT=${SHARK_ADMIN_DEV_PORT:-3602}
export SHARK_E2E_PORT=${SHARK_E2E_PORT:-3610} SHARK_E2E_RAZORPAY_PORT=${SHARK_E2E_RAZORPAY_PORT:-3611} SHARK_E2E_WORKERS=${SHARK_E2E_WORKERS:-2} PLAYWRIGHT_WORKERS=2
export SHARK_API_DEV_ORIGIN=${SHARK_API_DEV_ORIGIN:-http://localhost:3600}
unset ANTHROPIC_API_KEY OPENROUTER_API_KEY
L="$WT/.local/logs"; mkdir -p "$L"; cd "$CO"
# Postgres (S02 on): only when the API depends on a Postgres driver
if grep -qE '"(pg|postgres|@neondatabase/serverless)"' apps/api/package.json 2>/dev/null; then
  if dbenv=$(bash /workspace/shark-fitness-orchestration/shark-db.sh env "$WT" 2>"$L/shark-db.log"); then eval "$dbenv"; echo "db:pass"; else echo "db:FAIL"; fi
fi
has() { node -e "process.exit(require('./package.json').scripts?.['$1']?0:1)" 2>/dev/null; }
run() { local name=$1; shift; if "$@" >"$L/$name.log" 2>&1; then echo "$name:pass"; else echo "$name:FAIL"; fi; }
run install pnpm install --frozen-lockfile
for s in typecheck lint test test:integration build; do
  n=${s//:/-}; if has $s; then run $n timeout 2400 pnpm run $s; else echo "$n:skip"; fi
done
if has e2e; then run e2e flock -w 3600 /tmp/shark-e2e.lock timeout 3600 pnpm run e2e; else echo "e2e:skip"; fi
cd "$WT"
sec=$(git ls-files -z | xargs -0 grep -nIE '(rzp_live_[A-Za-z0-9]{8,}|sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)' 2>/dev/null)
if [ -n "$sec" ]; then echo "$sec" | cut -c1-120 > "$L/secrets.log"; echo "secrets-scan:FAIL"; else echo "secrets-scan:pass"; fi
if [ -z "$(git status --porcelain)" ]; then echo "tree-clean:pass"; else git status --porcelain > "$L/tree.log"; echo "tree-clean:FAIL"; fi
