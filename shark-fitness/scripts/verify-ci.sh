#!/usr/bin/env bash
# The CI "verify" job (.github/workflows/ci.yml), runnable on a laptop or a
# build box. A phase or pull request is done only when this prints
# "verify: all passed" AND GitHub CI is green on the pushed commit.
#
#   bash scripts/verify-ci.sh [base-ref]     (from shark-fitness/; base defaults to origin/main)
#
# Why it exists: a local gate that skipped steps CI runs (whitespace check,
# commit subjects, route coverage with SHARK_ROUTE_COVERAGE_LOG set, screens,
# i18n, website budgets) reported "pass" while CI failed. Every step here is a
# step of that job, with the same environment. The browser smoke test needs
# Chrome and the e2e job needs Playwright browsers: run those with `pnpm e2e`.
# CI-only (S11): the dependency audit gate (needs the registry) and the
# Lighthouse floors (need Chromium and a fetched Lighthouse).
set -uo pipefail

cd "$(dirname "$0")/.." || exit 2
ROOT=$(git rev-parse --show-toplevel)
BASE=${1:-origin/main}
LOGS=${SHARK_VERIFY_LOGS:-$PWD/.verify-logs}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$LOGS"

export NODE_ENV=test SHARK_ECHO_OTP=false
export SHARK_PASS_SECRET=phase1-ci-pass-secret-not-for-production-use-48-bytes
export SHARK_DEMO_READER_KEY=phase1-test-reader-secret
export SHARK_ROUTE_COVERAGE_LOG="$TMP/route-coverage.ndjson"

failed=()
step() {
  local name=$1; shift
  if "$@" >"$LOGS/$name.log" 2>&1; then echo "$name: pass"; else echo "$name: FAIL (log: $LOGS/$name.log)"; failed+=("$name"); fi
}

whitespace() {
  git -C "$ROOT" diff --check "$BASE"...HEAD || return 1
  local status=0
  git -C "$ROOT" grep -nIE '^(<<<<<<<|=======|>>>>>>>)' -- . ':!*.md' || status=$?
  [ "$status" -eq 1 ]
}

secrets() {
  local status=0
  git -C "$ROOT" grep -nIE -e '(rzp_live_[A-Za-z0-9]{8,}|sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)' -- . | cut -d: -f1,2 || status=$?
  [ "$status" -eq 1 ]
}

commit_subjects() {
  local bad
  bad="$(git -C "$ROOT" log --no-merges --format='%h %s' "$BASE..HEAD" \
    | grep -vE '^[0-9a-f]+ (feat|fix|test|docs|chore|refactor|perf|build|ci|style|wip)(\([A-Za-z0-9 ,/_.-]+\))?!?: .+' \
    | grep -vE '^[0-9a-f]+ (Revert|Merge) ' || true)"
  [ -z "$bad" ] || { echo "$bad"; return 1; }
}

fresh_db() {
  local db="$TMP/fresh.db"
  SHARK_DB="$db" pnpm -F @shark/api migrate && SHARK_DB="$db" pnpm -F @shark/api seed &&
    SHARK_DB="$db" node -e "const D=require('./apps/api/node_modules/better-sqlite3');const d=new D(process.env.SHARK_DB,{readonly:true});const r=d.pragma('integrity_check',{simple:true});d.close();if(r!=='ok'){console.error(r);process.exit(1)}"
}

route_coverage() {
  local base_file="$TMP/route-coverage.base.json"
  if git -C "$ROOT" cat-file -e "$BASE:shark-fitness/apps/api/route-coverage.json" 2>/dev/null; then
    git -C "$ROOT" show "$BASE:shark-fitness/apps/api/route-coverage.json" >"$base_file"
    SHARK_ROUTE_COVERAGE_BASE="$base_file" pnpm -F @shark/api --fail-if-no-match route-coverage:check
  else
    pnpm -F @shark/api --fail-if-no-match route-coverage:check
  fi
}

step install pnpm install --frozen-lockfile
step whitespace whitespace
step secrets secrets
step commit-subjects commit_subjects
step fresh-db fresh_db
step migration-drift pnpm -F @shark/api db:check-drift
step backup-restore pnpm db:backup:verify
step deployment node scripts/verify-deployment.mjs
step lint pnpm lint
step typecheck pnpm typecheck
step test pnpm test
step route-coverage route_coverage
step screens pnpm screens:untested
step i18n pnpm i18n:check
step build env NODE_ENV=production pnpm build
step website-budgets pnpm -F @shark/website budgets
step bundle-budgets node scripts/bundle-budgets.mjs
step api-p95 pnpm perf:budget

if [ ${#failed[@]} -eq 0 ]; then
  echo "verify: all passed"
else
  echo "verify: FAILED (${failed[*]})"
  exit 1
fi
