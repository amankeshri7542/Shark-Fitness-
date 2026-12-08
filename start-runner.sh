#!/usr/bin/env bash
# Idempotent launcher for the Shark Fitness v2 phase runner (orchestration only; Claude Code writes all product code).
#   start-runner.sh               restore anything missing, check logins, start runner.py in the background if not running
#   start-runner.sh --foreground  same, but run in the foreground
#   start-runner.sh --check       exit 0 running (or all phases finished), 3 not running, 4 stalled, 2 login problem
# On a fresh box (gh logged in):
#   gh api -H 'Accept: application/vnd.github.raw' 'repos/amankeshri7542/Shark-Fitness-/contents/start-runner.sh?ref=orchestration/state' | bash
set -uo pipefail
ORCH=/workspace/shark-fitness-orchestration
REPO=/workspace/shark-fitness-repo
URL=https://github.com/amankeshri7542/Shark-Fitness-.git
STATE_BRANCH=orchestration/state
NODE_DIR=/home/box/opt/node22
LOCK=/tmp/shark-runner.lock
export CLAUDE_GLOBAL_CAP=${CLAUDE_GLOBAL_CAP:-4} TZ=Asia/Kolkata PATH="$NODE_DIR/bin:/home/box/.local/bin:$PATH"
MODE=background
case "${1:-}" in --foreground) MODE=foreground ;; --check) MODE=check ;; esac
say() { local l="[$(date '+%Y-%m-%d %H:%M IST')] start-runner: $*"; echo "$l"; mkdir -p "$ORCH/logs" 2>/dev/null && echo "$l" >> "$ORCH/logs/runner.log"; }
logins_ok() {
  local ok=0
  timeout 60 /home/box/.local/bin/claude auth status 2>/dev/null | grep -q '"loggedIn": true' || { say "Claude Code is NOT logged in (account sauravkeshri333@gmail.com); a human must log in"; ok=1; }
  timeout 60 gh auth status >/dev/null 2>&1 || { say "gh is NOT logged in (account amankeshri7542)"; ok=1; }
  return $ok
}

if ! flock -n "$LOCK" true 2>/dev/null; then
  pid=$(pgrep -f "python3 runner.py" | while read p; do [ "$(readlink /proc/$p/cwd)" = "$ORCH" ] && echo $p; done | head -1)
  now=$(date +%s)
  hb=$(( now - $(stat -c %Y "$ORCH/logs/heartbeat" 2>/dev/null || echo 0) ))
  age=$(( now - $(stat -c %Y "$ORCH/logs/runner.log" 2>/dev/null || echo 0) ))
  newest=$(ls -t /home/box/.claude/projects/-workspace-sf-wt-*/*.jsonl 2>/dev/null | head -1)
  sage=$([ -n "$newest" ] && echo $(( now - $(stat -c %Y "$newest") )) || echo 999999)
  say "runner running (pid ${pid:-?}); heartbeat ${hb}s ago; runner.log idle ${age}s; newest Claude transcript idle ${sage}s"
  if [ "$MODE" = check ]; then
    grep -h "^| S" "$ORCH/STATUS.md" 2>/dev/null | awk -F'|' '{print "  " $2 "|" $5 "|" $7 "|" $8}'
    logins_ok || exit 2
    [ -z "$pid" ] && { say "STALLED: lock held but no runner.py process found"; exit 4; }
    [ "$hb" -gt 900 ] && { say "STALLED: runner heartbeat older than 15 min"; exit 4; }
    [ "$sage" -gt 10800 ] && [ "$age" -gt 10800 ] && { say "STALLED: no Claude or runner activity for >3 h"; exit 4; }
  fi
  exit 0
fi

[ -x "$NODE_DIR/bin/node" ] || { say "Node 22 missing at $NODE_DIR"; exit 1; }
/home/box/.local/bin/claude --version >/dev/null 2>&1 || { say "Claude Code CLI missing"; exit 1; }

if ! git -C "$REPO" rev-parse --verify -q HEAD >/dev/null 2>&1; then
  [ -e "$REPO" ] && mv "$REPO" "$REPO.stub-$(date +%s)"
  timeout -k 10 600 git clone -q "$URL" "$REPO" || { say "clone failed (is gh logged in?)"; exit 1; }
  say "cloned $URL"
fi
git -C "$REPO" config user.name >/dev/null || git -C "$REPO" config user.name "Aman Kumar"
git -C "$REPO" config user.email >/dev/null || git -C "$REPO" config user.email "110554971+amankeshri7542@users.noreply.github.com"
timeout -k 10 150 git -C "$REPO" fetch -q origin || say "warning: git fetch failed"

if [ ! -f "$ORCH/runner.py" ] || [ ! -f "$ORCH/phases.json" ] || [ ! -f "$ORCH/PHASE-PLAN.md" ]; then
  if git -C "$REPO" rev-parse --verify -q "refs/remotes/origin/$STATE_BRANCH" >/dev/null; then
    mkdir -p "$ORCH" && git -C "$REPO" archive "origin/$STATE_BRANCH" | tar -x -C "$ORCH" --skip-old-files
    say "restored orchestration files from origin/$STATE_BRANCH"
  fi
fi
[ -f "$ORCH/runner.py" ] || { say "runner.py missing and could not be restored"; exit 1; }
[ -f "$ORCH/prompts/impl-template.md" ] || { say "prompts missing"; exit 1; }
mkdir -p "$ORCH/logs" "$ORCH/phases" "$ORCH/pr"
git -C "$REPO" worktree prune 2>/dev/null

logins_ok || exit 2

if [ "$MODE" = check ]; then
  if [ -f "$ORCH/state.json" ] && python3 -c "import json,sys;sys.exit(0 if json.load(open('$ORCH/state.json')).get('finished') else 1)"; then say "runner finished all phases"; exit 0; fi
  say "runner NOT running (run start-runner.sh to start it)"; exit 3
fi
rm -f "$ORCH/STOP"
cd "$ORCH"
if [ "$MODE" = foreground ]; then exec flock -n "$LOCK" python3 runner.py >> logs/runner.out 2>&1; fi
setsid nohup flock -n "$LOCK" python3 runner.py >> logs/runner.out 2>&1 < /dev/null &
sleep 3; say "runner started in background (pid $!); log $ORCH/logs/runner.log, status $ORCH/STATUS.md"
