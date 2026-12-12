#!/usr/bin/env python3
"""Shark Fitness v2 phase runner (amankeshri7542/Shark-Fitness-). Orchestration only: all product code is written by
Claude Code (Opus 5.5 = claude-opus-5-5 and Fable 5.2 = claude-fable-5-2 per task, --effort xhigh, headless -p). Ported from indians-gym-orchestration/runner.py (8 Dec 2026)
with: git/gh network calls under `timeout`, phase 'base' and extra 'merge' refs, Shark ports/env, per-process model pins.

Usage: runner.py | runner.py --sync-state [msg] | runner.py --push-phase | runner.py --status
Create a STOP file in this dir to stop after the current step.
- Phases from phases.json run in order (SHARK_LANES, default 1), each in a git worktree under WT_ROOT; a phase branch
  starts from its first dependency's branch. Each phase: implementation (+3 continuations), fresh review session,
  runner-verified checks.sh, up to 2 fix sessions while any check FAILs, plain push, draft PR to main. Never merges.
- After the fix rounds a fresh 'hardening' session (prompts/harden-template.md) attacks the phase, rates it before/after and fixes
  everything, then checks.sh runs again before the PR. Implementation prompt = PROMPT.md; named subagents (with their own models) = agents.json.
- Global cap: never starts a Claude session while GLOBAL_CAP or more `claude -p` processes run box-wide (shared with cement).
- Claude runs with --strict-mcp-config (no MCP servers: no Juice, no Vercel, no Gmail) and a deny list.
- Usage limits: log the reset text, wait 30 min, resume the same session, forever. Stall guard: silent 45 min -> kill + resume."""
import json, os, re, subprocess, sys, time, datetime, pathlib, shutil, threading, zoneinfo, glob

ORCH = pathlib.Path("/workspace/shark-fitness-orchestration")
REPO = pathlib.Path("/workspace/shark-fitness-repo")
WT_ROOT = pathlib.Path("/workspace/sf-wt")
LOGS = ORCH / "logs"; PHASES = ORCH / "phases"; PR = ORCH / "pr"
STATE = ORCH / "state.json"
# Aman, 12 Dec 2026: Opus 5.5 or Fable 5.2 according to the task (replaces the 9 Dec Opus-only rule). Both ids verified with 'claude -p --model'.
OPUS, FABLE = "claude-opus-5-5", "claude-fable-5-2"
MODEL = OPUS   # default / fallback session model: architecture, security review, hard debugging, fix rounds, hardening, resume
# Main-session model per role; implementation uses phases.json "model" ("fable" for UI-heavy phases such as S08 and S12, else opus).
# Subagents get their own model from agents.json (architect/security-attacker/debugger = Opus; implementer/ui-designer/qa-tester = Fable).
ROLE_MODEL = {"impl": None, "review": OPUS, "fix": OPUS, "harden": OPUS, "other": OPUS}
EFFORT = "xhigh"   # Claude Code effort level "Extra high" (levels: low, medium, high, xhigh, max); also exported as CLAUDE_CODE_EFFORT_LEVEL so subagents inherit it
FIRST_BASE = "integration/features"
STATE_BRANCH = "orchestration/state"
NODE_DIR = "/home/box/opt/node22"
LANES = int(os.environ.get("SHARK_LANES", "1"))
GLOBAL_CAP = int(os.environ.get("CLAUDE_GLOBAL_CAP", "6"))
STALL_S = 45 * 60
CLAUDE = "/home/box/.local/bin/claude" if os.path.exists("/home/box/.local/bin/claude") else (shutil.which("claude") or "claude")
DENY = ["Bash(git push*)", "Bash(git reset --hard*)", "Bash(git rebase*)", "Bash(git branch -D*)",
        "Bash(git branch -d*)", "Bash(git push --force*)", "Bash(git worktree remove*)", "Bash(gh pr merge*)",
        "Bash(gh pr create*)", "Bash(gh pr close*)", "Bash(gh pr comment*)", "Bash(gh pr review*)", "Bash(gh issue*)",
        "Bash(gh release*)", "Bash(gh repo*)", "Bash(git checkout main*)", "Bash(git switch main*)",
        "Bash(vercel*)", "Bash(render*)", "Bash(flyctl*)", "Bash(railway*)", "Bash(catalyst*)", "Bash(eas *)",
        "Bash(npm publish*)", "Bash(*tryjuice*)", "Bash(*juice.env*)", "Bash(*.secrets*)", "Read(/workspace/.secrets/**)",
        "Bash(gh api*)", "Bash(npx vercel*)"]
ENV = dict(os.environ, COREPACK_HOME="/home/box/.corepack", CI="1", TZ="Asia/Kolkata", SHARK_API_PORT="3600", PORT="3600", SHARK_MEMBER_DEV_PORT="3601", SHARK_ADMIN_DEV_PORT="3602",
           SHARK_WEBSITE_PORT="3603", SHARK_E2E_PORT="3610", SHARK_E2E_RAZORPAY_PORT="3611", SHARK_API_DEV_ORIGIN="http://localhost:3600",
           SHARK_API_URL="http://localhost:3600", SHARK_E2E_WORKERS="2", PLAYWRIGHT_WORKERS="2",
           PATH=f"{NODE_DIR}/bin:/home/box/.local/bin:" + os.environ.get("PATH", ""))
for k in ("ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"): ENV.pop(k, None)   # no paid API calls from tests

# Pins (per process; ~/.claude/settings.json untouched). Any 'sonnet'/'haiku'/'opus' alias or background task resolves to Opus 5.5, never a cheaper model.
# CLAUDE_CODE_SUBAGENT_MODEL is deliberately NOT set: it would override the per-agent models in agents.json (verified 12 Dec). ANTHROPIC_MODEL is set per run.
for k in ("ANTHROPIC_DEFAULT_SONNET_MODEL","ANTHROPIC_DEFAULT_HAIKU_MODEL","ANTHROPIC_DEFAULT_OPUS_MODEL","ANTHROPIC_SMALL_FAST_MODEL"): ENV[k] = OPUS
ENV.pop("CLAUDE_CODE_SUBAGENT_MODEL", None)
ENV["ANTHROPIC_MODEL"] = MODEL
ENV["CLAUDE_CODE_EFFORT_LEVEL"] = EFFORT
LIMIT_RE = re.compile(r"usage limit|hit your [\w -]*limit|limit reached|limit .{0,3}resets|resets \d|5-hour|weekly limit|rate[ _-]?limit|429|overloaded|quota", re.I)
SYNC_GLOBS = ["runner.py", "start-runner.sh", "checks.sh", "phases.json", "state.json", "STATUS.md", "PHASE-PLAN.md", "DECISIONS.md",
              "PROMPT-GUIDE-NOTES.md", "PROMPT.md", "agents.json", "README-ORCHESTRATION.md", "V2-NOTES.md", "shark-db.sh", "prompts/*", "phases/*.md",
              "phases/*.json", "pr/*", "phases/*-screens/*.png"]
PUSH_POLL_S = 60; PUSH_MAX_GAP_S = 20 * 60
GIT_LOCK = threading.RLock(); STATE_LOCK = threading.RLock(); LAUNCH_LOCK = threading.Lock()

def now(): return datetime.datetime.now(zoneinfo.ZoneInfo("Asia/Kolkata")).strftime("%Y-%m-%d %H:%M IST")
def log(msg):
    line = f"[{now()}] {msg}"; print(line, flush=True)
    LOGS.mkdir(exist_ok=True)
    with open(LOGS / "runner.log", "a") as f: f.write(line + "\n")
def load_state():
    with STATE_LOCK: return json.loads(STATE.read_text()) if STATE.exists() else {"phases": {}}
def update_state(fn, sync=True):
    with STATE_LOCK:
        s = load_state(); fn(s); STATE.write_text(json.dumps(s, indent=2)); write_status(s)
    if sync: sync_state("state: " + ", ".join(f"{k}={v.get('state')}" for k, v in s.get("phases", {}).items()))
    return s
def set_phase(pid, **kw): return update_state(lambda s: s["phases"].setdefault(pid, {}).update(kw))
def add_blocker(msg): update_state(lambda s: (s.setdefault("blockers", []).append(msg) if msg not in s.get("blockers", []) else None))
def drop_blocker(msg): update_state(lambda s: s.__setitem__("blockers", [b for b in s.get("blockers", []) if b != msg]))
NET_RE = re.compile(r"^\s*(git (fetch|push|pull|ls-remote|clone)\b|gh )")
def sh(cmd, cwd=None, check=False, env=None, timeout=None):
    if NET_RE.match(cmd): cmd = "timeout -k 10 150 " + cmd   # a hung git fetch stalled the gym runner twice (8 Dec)
    r = subprocess.run(cmd, cwd=cwd or REPO, shell=True, capture_output=True, text=True, env=env or ENV, timeout=timeout)
    if check and r.returncode: raise RuntimeError(f"{cmd}: {r.stderr[-2000:]}")
    return r

def plan():
    ps = json.loads((ORCH / "phases.json").read_text())["phases"]
    for i, p in enumerate(ps):
        if "depends" not in p: p["depends"] = [ps[i - 1]["id"]] if i else []
    return ps
def branch(p): return f"phase/{p['id']}-{p['slug']}"
def wt(p): return WT_ROOT / p["id"]
def by_id(): return {p["id"]: p for p in plan()}
def base_of(p):
    d = by_id(); return branch(d[p["depends"][0]]) if p["depends"] else p.get("base", FIRST_BASE)

def write_status(s):
    if not (ORCH / "phases.json").exists(): return
    rows = ["| Phase | Title | Depends | State | Branch | PR | Checks (runner-verified) | Notes |", "|---|---|---|---|---|---|---|---|"]
    for p in plan():
        st = s["phases"].get(p["id"], {})
        rows.append(f"| {p['id']} | {p['title']} | {','.join(p['depends']) or FIRST_BASE} | {st.get('state','pending')} | `{branch(p)}` | {st.get('pr','')} | {st.get('checks','')} | {st.get('note','')} |")
    txt = (f"# Shark Fitness v2 build status\n\nUpdated {now()} by runner.py. Models: Opus 5.5 `{OPUS}` (architecture, review, security, debugging, fixes, hardening) and Fable 5.2 `{FABLE}` (UI-heavy implementation, UI/implementation/QA subagents); Claude Code CLI, effort {EFFORT}. "
           f"Lanes: {LANES}; global Claude session cap {GLOBAL_CAP}.\n\n"
           f"Runner: `{ORCH}/runner.py`, log `{LOGS}/runner.log`. Worktrees: `{WT_ROOT}/<phase>`. First base: `{FIRST_BASE}`.\n"
           f"Backups on origin: phase branches `phase/*` (pushed after every commit), orchestration state on `{STATE_BRANCH}`.\n"
           f"Last pushes: {json.dumps(s.get('pushes', {}))}\n\n" + "\n".join(rows) +
           "\n\n## Blockers / waiting\n" + ("\n".join(f"- {b}" for b in s.get("blockers", [])) or "- none") + "\n" +
           (f"\nFinished: {s['finished']}\n" if s.get("finished") else ""))
    (ORCH / "STATUS.md").write_text(txt)

def section(pid):
    text = (ORCH / "PHASE-PLAN.md").read_text()
    m = re.search(rf"^## Phase {pid}:.*?(?=^## |\Z)", text, re.S | re.M)
    sec = m.group(0).strip() if m else f"(section for {pid} not found; read PHASE-PLAN.md)"
    b = re.search(r"^## Environment bootstrap.*?(?=^## |\Z)", text, re.S | re.M)
    pb = None
    return (b.group(0).strip() + "\n\n" if b else "") + (pb.group(0).strip() + "\n\n" if pb else "") + sec
def is_platform(pid): return True   # every Shark v2 phase stacks its PR on the previous phase
def render(tpl, p, extra=""):
    t = (ORCH / "PROMPT.md").read_text() if tpl == "impl-template.md" and (ORCH / "PROMPT.md").exists() else (ORCH / "prompts" / tpl).read_text()
    for k, v in {"ID": p["id"], "TITLE": p["title"], "BRANCH": branch(p), "BASE": base_of(p), "WT": str(wt(p)),
                 "SECTION": section(p["id"]), "MERGE_NOTE": extra,
                 "DECISIONS": (ORCH / "DECISIONS.md").read_text() if (ORCH / "DECISIONS.md").exists() else ""}.items():
        t = t.replace("{{" + k + "}}", v)
    return t

# ---------- backups to origin (plain pushes only, never --force) ----------
def push_branch(b):
    if not b or b in ("main", "master") or not b.startswith("phase/"): return False
    msg = ""; r = None
    with GIT_LOCK:
        if sh(f"git rev-parse --verify --quiet refs/heads/{b}").returncode: return False
        sh(f"git fetch origin --quiet {b}")
        if sh(f"git rev-parse --verify --quiet refs/remotes/origin/{b}").returncode == 0:
            if sh(f"git rev-list --count origin/{b}..{b}").stdout.strip() == "0": return False
            if sh(f"git merge-base --is-ancestor origin/{b} {b}").returncode:
                msg = f"push of {b} skipped: origin/{b} has diverged from local (no force-push; needs a human)"
        if not msg: r = sh(f"git push --quiet -u origin refs/heads/{b}:refs/heads/{b}")
    if msg: log(msg); add_blocker(msg); return False
    if r.returncode: log(f"push of {b} failed: {r.stderr.strip()[-300:]}"); return False
    head = sh(f"git rev-parse --short {b}").stdout.strip(); log(f"pushed {b} @ {head}")
    update_state(lambda s: s.setdefault("pushes", {}).__setitem__(b, f"{head} at {now()}"), sync=False)
    return True

def sync_state(msg="sync"):
    files = sorted({str(f.relative_to(ORCH)) for g in SYNC_GLOBS for f in ORCH.glob(g) if f.is_file()})
    if not files or not (REPO / ".git").exists(): return
    idx = f"/tmp/shark-orch-index-{os.getpid()}-{threading.get_ident()}"
    genv = dict(ENV, GIT_INDEX_FILE=idx, GIT_WORK_TREE=str(ORCH), GIT_DIR=str(REPO / ".git"))
    with GIT_LOCK:
        try:
            sh(f"git fetch origin --quiet {STATE_BRANCH}", env=genv)
            parent = sh(f"git rev-parse --verify --quiet refs/remotes/origin/{STATE_BRANCH}", env=genv).stdout.strip()
            sh("rm -f " + idx); sh("git read-tree --empty", env=genv, check=True)
            sh("git add -f -- " + " ".join(f"'{f}'" for f in files), cwd=ORCH, env=genv, check=True)
            tree = sh("git write-tree", env=genv, check=True).stdout.strip()
            if parent and sh(f"git rev-parse {parent}^{{tree}}", env=genv).stdout.strip() == tree: return
            commit = sh(f"git commit-tree {tree} {'-p ' + parent if parent else ''} -m {json.dumps(msg[:300])}", env=genv, check=True).stdout.strip()
            r = sh(f"git push --quiet origin {commit}:refs/heads/{STATE_BRANCH}", env=genv)
            if r.returncode: print(f"[{now()}] state sync push failed: {r.stderr.strip()[-300:]}", flush=True)
            else: sh(f"git update-ref refs/remotes/origin/{STATE_BRANCH} {commit}", env=genv)
        except Exception as e:
            print(f"[{now()}] state sync failed: {e}", flush=True)
        finally:
            sh("rm -f " + idx)

def project_dir(cwd): return pathlib.Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(cwd))
class Watcher(threading.Thread):
    """While a session runs: push its branch after commits / every 20 min; kill it if its transcript is silent > STALL_S."""
    def __init__(self, b, cwd, proc, started):
        super().__init__(daemon=True); self.b, self.cwd, self.proc, self.started = b, cwd, proc, started
        self.stop = threading.Event(); self.killed = False
    def run(self):
        last = time.time()
        while not self.stop.wait(PUSH_POLL_S):
            try:
                if self.b and (push_branch(self.b) or time.time() - last >= PUSH_MAX_GAP_S):
                    sync_state(f"progress sync during {self.b}"); last = time.time()
                fs = glob.glob(str(project_dir(self.cwd) / "*.jsonl"))
                newest = max([os.path.getmtime(f) for f in fs] + [self.started])
                if time.time() - newest > STALL_S and self.proc.poll() is None:
                    kids = sh(f"pgrep -P {self.proc.pid}").stdout.split()
                    busy = any(sh(f"pgrep -P {k}").stdout.strip() for k in kids)   # a long test run is not a stall
                    if not busy:
                        log(f"session in {self.cwd} silent {int(time.time()-newest)}s: killing pid {self.proc.pid} (will resume)")
                        self.killed = True; self.proc.terminate(); time.sleep(20); self.proc.kill() if self.proc.poll() is None else None
            except Exception as e:
                print(f"[{now()}] watcher error: {e}", flush=True)

MIN_FREE_MB = int(os.environ.get("SHARK_MIN_FREE_MB", "900"))
def mem_avail_mb():
    try:
        for l in open("/proc/meminfo"):
            if l.startswith("MemAvailable:"): return int(l.split()[1]) // 1024
    except Exception: pass
    return 99999
def claude_count():
    n = 0
    for l in sh("pgrep -af -- ' -p '").stdout.splitlines():
        parts = l.split()
        if len(parts) > 2 and parts[1].endswith("/claude") or (len(parts) > 2 and parts[1] == "claude"):
            if parts[2] == "-p": n += 1
    return n

SESS = ORCH / "sessions"
def _sess_file(tag): return SESS / (tag.split("-")[0] + ".json")
def _sess_load(tag):
    try: return json.loads(_sess_file(tag).read_text())
    except Exception: return None
def _sess_save(tag, **kw):
    try:
        SESS.mkdir(exist_ok=True); f = _sess_file(tag); rec = _sess_load(tag) or {}; rec.update(kw)
        t = f.with_suffix(".tmp"); t.write_text(json.dumps(rec)); os.replace(t, f)
    except Exception as e: print(f"[{now()}] session record failed: {e}", flush=True)
def _track_session(tag, base, cwd, proc, started):
    """Remember the live session id so a runner restart (e.g. to change effort) can --resume the same session instead of starting over."""
    last = None
    while proc.poll() is None:
        try:
            sid = latest_session(cwd, started)
            if sid and sid != last: _sess_save(tag, tag=tag, base=base, sid=sid, active=True, updated=now()); last = sid
        except Exception: pass
        time.sleep(20)

def wall_sleep(sec):
    """Sleep by wall clock so box suspends don't stretch the wait."""
    end = time.time() + sec
    while time.time() < end:
        time.sleep(min(30, max(1, end - time.time())))

def model_for(tag):
    pid, _, rest = tag.partition("-")
    role = "impl" if rest.startswith("impl") else "review" if rest.startswith("review") else "harden" if rest.startswith("harden") else "fix" if "fix" in rest else "other"
    m = ROLE_MODEL.get(role)
    if m: return m
    try: want = next((q.get("model") for q in plan() if q["id"] == pid), None)
    except Exception: want = None
    return {"fable": FABLE, "opus": OPUS}.get((want or "opus").lower(), OPUS)

def agents_json():
    try: return json.dumps(json.loads((ORCH / "agents.json").read_text()))
    except Exception as e: log(f"agents.json unreadable ({e}); running without named subagents"); return None

def system_append():
    try: return (ORCH / "prompts" / "unattended-append.md").read_text()
    except Exception: return None

def run_claude(prompt, tag, cwd, resume=None, max_turns=400, push=None):
    attempt = 0
    model = model_for(tag); run_env = dict(ENV, ANTHROPIC_MODEL=model)
    base = re.sub(r"-cont\d+$", "", tag); rec = _sess_load(tag)
    if resume is None and rec and rec.get("active") and rec.get("base") == base and rec.get("sid"):
        resume = rec["sid"]; prompt = "The orchestration runner was restarted (settings change: models, prompt and subagents). Continue the task from exactly where you stopped; check your progress file, git status and git log first, do not redo finished work, and follow the updated instructions: use the named subagents in parallel for independent work, and finish with the adversarial self-review and before/after ratings."
        log(f"{tag}: resuming interrupted session {resume} after runner restart")
    while True:
        if (ORCH / "STOP").exists(): log(f"STOP file present; {tag} not started"); raise SystemExit(0)
        attempt += 1
        out = LOGS / f"{tag}-{attempt}.json"; err = LOGS / f"{tag}-{attempt}.err"
        cmd = [CLAUDE, "-p", prompt, "--model", model, "--effort", EFFORT, "--dangerously-skip-permissions",
               "--add-dir", str(ORCH), "--strict-mcp-config", "--max-turns", str(max_turns), "--output-format", "json",
               "--disallowedTools", *DENY]
        _aj, _sa = agents_json(), system_append()
        if _aj: cmd += ["--agents", _aj]
        if _sa: cmd += ["--append-system-prompt", _sa]
        if resume: cmd += ["--resume", resume]
        with LAUNCH_LOCK:
            waited = False
            while claude_count() >= GLOBAL_CAP:
                if not waited: log(f"{tag}: {claude_count()} Claude sessions already running (cap {GLOBAL_CAP}); waiting"); waited = True
                time.sleep(60)
            t0 = time.time()
            while mem_avail_mb() < MIN_FREE_MB and time.time() - t0 < 1800:
                if t0 and int(time.time() - t0) < 61: log(f"{tag}: only {mem_avail_mb()} MB RAM available (< {MIN_FREE_MB}); waiting up to 30 min")
                time.sleep(60)
            log(f"claude run {tag} attempt {attempt} (resume={resume}, model={model}, effort={EFFORT}) in {cwd}")
            o, e = open(out, "w"), open(err, "w")
            started = time.time()
            proc = subprocess.Popen(cmd, cwd=cwd, stdout=o, stderr=e, env=run_env)
            time.sleep(5)
        w = Watcher(push, cwd, proc, started); w.start()
        threading.Thread(target=_track_session, args=(tag, base, cwd, proc, started), daemon=True).start()
        try: rc = proc.wait()
        finally:
            w.stop.set(); w.join(timeout=120); o.close(); e.close()
        if push: push_branch(push); sync_state(f"after {tag} attempt {attempt}")
        raw = out.read_text() + err.read_text()
        try: res = json.loads(out.read_text().strip().splitlines()[-1])
        except Exception: res = {}
        if w.killed:
            sid = res.get("session_id") or latest_session(cwd, started)
            if sid: resume = sid; prompt = "Your previous turn stalled and was restarted. Continue the task from where you stopped; check your progress file, git status and git log first."
            continue
        limited = (res.get("is_error") and LIMIT_RE.search(str(res.get("result", "")) + str(res.get("api_error_status", "")))) \
                  or (not res and LIMIT_RE.search(raw))
        if limited:
            _rm = re.search(r"resets?[^\n\"]{0,60}", str(res.get("result", "")) + raw, re.I)
            msg = f"{now()}: Claude usage limit hit during {tag}; limit says: {_rm.group(0) if _rm else 'reset time unknown'}; retrying every 30 min and resuming the same session"
            add_blocker(msg); log(msg)
            sid = res.get("session_id") or latest_session(cwd, started)
            if sid: resume = sid; prompt = "You were interrupted by a usage limit. Continue the task from where you stopped; check your progress file first."
            wall_sleep(1800); drop_blocker(msg)
            continue
        if res.get("is_error") and (res.get("num_turns") or 0) <= 1 and not w.killed:
            msg = f"{now()}: {tag} ended at once with an error ({str(res.get('result',''))[:120]}); waiting 10 min then retrying"
            add_blocker(msg); log(msg); wall_sleep(600); drop_blocker(msg)
            continue
        if not res and attempt < 6:
            log(f"claude run {tag} produced no JSON (rc={rc}); retry in 2 min"); time.sleep(120)
            sid = latest_session(cwd, started)
            if sid: resume = sid; prompt = "Your previous run ended unexpectedly. Continue the task from where you stopped; check your progress file, git status and git log first."
            continue
        _sess_save(tag, active=False, finished=now())
        log(f"claude run {tag} finished rc={rc} subtype={res.get('subtype')} turns={res.get('num_turns')} cost={res.get('total_cost_usd')}")
        return res

def latest_session(cwd, since):
    fs = [f for f in glob.glob(str(project_dir(cwd) / "*.jsonl")) if os.path.getmtime(f) >= since]
    return pathlib.Path(max(fs, key=os.path.getmtime)).stem if fs else None

def progress_done(pid):
    try: return json.loads((PHASES / f"{pid}-progress.json").read_text()).get("status") == "done"
    except Exception: return False

def checks(cwd):
    if (ORCH / "checks.sh").exists():
        r = sh(f"timeout 5400 bash '{ORCH}/checks.sh' '{cwd}'", cwd=cwd)
    else:
        r = sh("npm ci >/dev/null 2>&1; for c in typecheck lint test build; do npm run $c >/tmp/shark-$c.log 2>&1 && echo \"$c:pass\" || echo \"$c:FAIL\"; done", cwd=cwd, timeout=5400)
    return " ".join(l for l in r.stdout.split() if ":" in l)[-400:] or f"checks produced no result (rc={r.returncode})"

def ensure_worktree(p):
    """Worktree WT_ROOT/<id> on the phase branch: reuse local branch, else origin's (fresh box), else create from base."""
    b, path, base = branch(p), wt(p), base_of(p)
    with GIT_LOCK:
        sh("git fetch origin --quiet")
        local = sh(f"git rev-parse --verify --quiet refs/heads/{b}").returncode == 0
        remote = sh(f"git rev-parse --verify --quiet refs/remotes/origin/{b}").returncode == 0
        if not local:
            if remote: sh(f"git branch --track {b} origin/{b}", check=True); log(f"restored {b} from origin")
            else:
                start = base if sh(f"git rev-parse --verify --quiet refs/heads/{base}").returncode == 0 else f"origin/{base}"
                sh(f"git branch {b} {start}", check=True)
        if not (path / ".git").exists():
            sh("git worktree prune"); WT_ROOT.mkdir(exist_ok=True)
            if path.exists(): path.rename(str(path) + f".stale-{int(time.time())}")
            sh(f"git worktree add '{path}' {b}", check=True)
        elif remote and sh(f"git merge-base --is-ancestor {b} origin/{b}", cwd=path).returncode == 0:
            sh(f"git merge --ff-only origin/{b}", cwd=path)
    # merge the other dependency branches (runner tries; on conflict Claude does it)
    pending = []
    d = by_id()
    refs = []
    for dep in p["depends"][1:]:
        db = branch(d[dep]); refs.append(db if sh(f"git rev-parse --verify --quiet refs/heads/{db}").returncode == 0 else f"origin/{db}")
    refs += p.get("merge", [])
    busy = bool(sh("git status --porcelain", cwd=path).stdout.strip()) or sh("git rev-parse -q --verify MERGE_HEAD", cwd=path).returncode == 0
    for ref in refs:
        if sh(f"git merge-base --is-ancestor {ref} HEAD", cwd=path).returncode == 0: continue
        if busy: pending.append(ref); continue   # never abort a merge/edit a Claude session left in progress
        r = sh(f"git merge --no-edit {ref}", cwd=path)
        if r.returncode:
            sh("git merge --abort", cwd=path); pending.append(ref); log(f"{p['id']}: merge of {ref} conflicts; Claude will merge it")
        else: log(f"{p['id']}: merged {ref}")
    return pending

def open_pr(p):
    b, base = branch(p), (base_of(p) if is_platform(p["id"]) else "main")   # platform PRs stack on the previous phase
    push_branch(b)
    sh(f"git push -u origin {b}", check=True)   # never force
    existing = sh(f"gh pr list --head {b} --state all --json url -q '.[0].url'").stdout.strip()
    if existing: return existing
    f = PR / f"{p['id']}.md"
    body = f.read_text() if f.exists() else f"Phase {p['id']}: {p['title']}\n\nSee PHASE-PLAN.md."
    lines = body.splitlines(); hashed = bool(lines) and lines[0].startswith("#")
    title = lines[0].lstrip("# ").strip() if hashed else f"{p['id']}: {p['title']}"
    rest = "\n".join(lines[1:]) if hashed else body
    rest += (f"\n\n---\nPhase {p['id']} of the Shark Fitness v2 build plan (orchestration on branch `{STATE_BRANCH}`). "
             f"Branch starts from `{base_of(p)}`, so this PR also contains earlier phases until they are merged. Code written by "
             f"Claude Code (Opus 5.5 `{OPUS}` and Fable 5.2 `{FABLE}`), reviewed by a separate fresh Claude Code session and hardened by an adversarial pass with before/after ratings. Runner-verified checks: "
             f"{load_state()['phases'].get(p['id'], {}).get('checks', 'n/a')}. Not merged automatically; please review.")
    bf = PR / f"{p['id']}.body.md"; bf.write_text(rest)
    r = sh(f"gh pr create --draft --base '{base}' --head '{b}' --title {json.dumps(title[:200])} --body-file '{bf}'")
    if r.returncode: raise RuntimeError(r.stderr)
    return r.stdout.strip().splitlines()[-1]

def run_phase(p):
    pid, b, path = p["id"], branch(p), wt(p)
    st = load_state()["phases"].get(pid, {})
    try:
        pending = ensure_worktree(p)
    except Exception as e:
        set_phase(pid, state=st.get("state", "pending"), note=f"worktree failed: {str(e)[:200]}"); log(f"{pid}: worktree failed: {e}"); time.sleep(600); return False
    merge_note = ""
    if pending:
        merge_note = ("<merge_first>\nBefore anything else, merge these dependency branches into " + b + " with "
                      "`git merge --no-edit <ref>` (one at a time), resolve every conflict by keeping both sides' intent, "
                      "run the checks, and commit the merge: " + ", ".join(pending) + "\n</merge_first>")
    if st.get("state") in (None, "pending", "implementing"):
        set_phase(pid, state="implementing", started=st.get("started") or now())
        res = run_claude(render("impl-template.md", p, merge_note), f"{pid}-impl", path, push=b)
        sid = res.get("session_id")
        for i in range(3):
            if progress_done(pid) and not sh("git status --porcelain", cwd=path).stdout.strip(): break
            res = run_claude(f"Your checklist in {PHASES}/{pid}-progress.json still has open items, or the working tree has uncommitted changes. Continue with the open items now (use the named subagents in parallel for independent work), run the full verification, complete the adversarial self-review with before/after ratings in {PHASES}/{pid}-notes.md, commit everything on {b}, write {PR}/{pid}.md, and set status done. If an item is truly blocked, mark it blocked with the reason, say what is blocking it, and finish the rest.",
                             f"{pid}-impl-cont{i+1}", path, resume=sid, push=b)
            sid = res.get("session_id", sid)
        set_phase(pid, state="reviewing", note="" if progress_done(pid) else "impl not marked done after 3 continuations")
        st = load_state()["phases"][pid]
    if st.get("state") == "reviewing":
        run_claude(render("review-template.md", p), f"{pid}-review", path, max_turns=250, push=b)
        if sh("git status --porcelain", cwd=path).stdout.strip():
            run_claude(f"Commit all remaining changes from your review on {b} with a fix:/test: message and make sure the working tree is clean.", f"{pid}-review-commit", path, max_turns=30, push=b)
        set_phase(pid, state="checking")
    def fix_rounds(c, prefix):
        for i in range(2):
            if "FAIL" not in c and "no result" not in c: break
            set_phase(pid, checks=c, note=f"fixing failed checks (round {i+1})")
            run_claude(f"The orchestrator ran `bash {ORCH}/checks.sh {path}` on {b} and got: {c}. Logs are in {path}/.local/logs/. "
                       f"Investigate every FAIL (use the debugger subagent for hard ones, in parallel where independent), fix the root cause (never weaken, skip or delete tests), "
                       f"self-review and attack your diff, re-run the checks until all pass, commit on {b}, and update {PR}/{pid}.md test results and the before/after ratings if they changed.",
                       f"{pid}-{prefix}{i+1}", path, max_turns=200, push=b)
            c = checks(path); log(f"{pid}: checks after fix round {i+1}: {c}")
        return c
    if load_state()["phases"][pid].get("state") == "checking":
        log(f"{pid}: runner-verified checks"); c = checks(path); log(f"{pid}: checks {c}")
        c = fix_rounds(c, "fix")
        set_phase(pid, checks=c, state="hardening", note="" if "FAIL" not in c else "some checks still FAIL after 2 fix rounds; hardening pass will address them")
    if load_state()["phases"][pid].get("state") == "hardening":
        set_phase(pid, note="adversarial hardening pass: attack, rate before/after, fix")
        run_claude(render("harden-template.md", p), f"{pid}-harden", path, max_turns=300, push=b)
        if sh("git status --porcelain", cwd=path).stdout.strip():
            run_claude(f"Commit all remaining changes from your hardening pass on {b} with a fix:/test:/docs: message and make sure the working tree is clean.", f"{pid}-harden-commit", path, max_turns=30, push=b)
        log(f"{pid}: runner-verified checks after hardening"); c = checks(path); log(f"{pid}: checks after hardening {c}")
        c = fix_rounds(c, "hfix")
        set_phase(pid, checks=c, state="pr", note="" if "FAIL" not in c else "some checks still FAIL after hardening and 2 fix rounds (see PR)")
    if load_state()["phases"][pid].get("state") == "pr":
        try: set_phase(pid, pr=open_pr(p), state="done", finished=now())
        except Exception as e:
            n = f"PR/push failed: {str(e)[:200]}"; log(n); set_phase(pid, note=n, state="pr", finished=now())
    return load_state()["phases"][pid].get("state") == "done"

def finished(pid):
    st = load_state()["phases"].get(pid, {})
    return st.get("state") == "done" or bool(st.get("finished"))

def discover():
    pp, pj = ORCH / "PHASE-PLAN.md", ORCH / "phases.json"
    if pp.exists() and pj.exists() and pj.stat().st_size > 0: return
    log("PHASE-PLAN.md/phases.json missing: running the Claude Code discovery session (prompts/00-discovery.md)")
    with GIT_LOCK: sh(f"git checkout -q {FIRST_BASE}")
    run_claude((ORCH / "prompts" / "00-discovery.md").read_text(), "00-discovery", REPO, max_turns=300)
    if not (pp.exists() and pj.exists()):
        log("discovery did not produce PHASE-PLAN.md and phases.json; retrying once")
        run_claude("Finish the discovery task: write PHASE-PLAN.md, phases.json and checks.sh as specified in your instructions.", "00-discovery-cont", REPO, max_turns=150)
    if not (pp.exists() and pj.exists()): log("discovery failed twice; stopping"); sys.exit(1)
    if sh("git status --porcelain").stdout.strip(): log("warning: discovery left changes in the main clone: " + sh("git status --porcelain").stdout[:300])
    sync_state("discovery: PHASE-PLAN.md and phases.json")

def main():
    discover()
    update_state(lambda s: None)
    running = {}
    while True:
        if (ORCH / "STOP").exists() and not running: log("STOP file present; exiting"); return
        for pid, t in list(running.items()):
            if not t.is_alive(): running.pop(pid)
        ps = plan()
        if all(finished(p["id"]) for p in ps) and not running: break
        if not (ORCH / "STOP").exists():
            for p in ps:
                if len(running) >= LANES: break
                if p["id"] in running or finished(p["id"]): continue
                if all(finished(d) for d in p["depends"]):
                    log(f"=== phase {p['id']} {p['title']} (base {base_of(p)}, depends {p['depends']}) ===")
                    t = threading.Thread(target=lambda p=p: guarded(p), daemon=True); t.start(); running[p["id"]] = t
                    time.sleep(30)
        (LOGS / "heartbeat").write_text(now() + "\n")
        time.sleep(30)
    log("all phases processed"); update_state(lambda s: s.__setitem__("finished", now()))

def guarded(p):
    try: run_phase(p)
    except SystemExit: pass
    except Exception as e:
        log(f"phase {p['id']} crashed: {e}"); set_phase(p["id"], note=f"runner error: {str(e)[:200]}")
        time.sleep(300)   # main loop will start it again (state kept)

if __name__ == "__main__":
    LOGS.mkdir(exist_ok=True); PHASES.mkdir(exist_ok=True); PR.mkdir(exist_ok=True)
    if "--sync-state" in sys.argv:
        i = sys.argv.index("--sync-state"); sync_state(sys.argv[i + 1] if len(sys.argv) > i + 1 else "manual sync"); sys.exit(0)
    if "--push-phase" in sys.argv:
        for p in plan():
            if p["id"] in load_state()["phases"]: push_branch(branch(p))
        sys.exit(0)
    if "--status" in sys.argv: update_state(lambda s: None, sync=False); print((ORCH / "STATUS.md").read_text()); sys.exit(0)
    main()
