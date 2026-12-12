# Shark Fitness orchestration v2: decisions and setup (8 Dec 2026, IST)
Trigger: Aman, 8 Dec 10:14 IST: "gym app" meant Shark Fitness (his real SaaS); apply everything from the Indian's The Gym
platform work to it, aim above Cult.fit / Gold's Gym, Claude Code on Fable for Shark (8 Dec); 9 Dec switched to Opus only; **12 Dec: Opus 5.5 or Fable 5.2 according to the task** (see DECISIONS.md).

## What was done
- **Indian's The Gym paused.** P05 WIP committed + pushed `23d61bf` (phase/P05-members-billing). Gym runner, its Claude
  session and gym Postgres (55700) stopped. Something restarted the gym runner at 10:24 (probably the
  `cement-gym-build-check` routine or start-runner.sh); it was stopped again and `/workspace/indians-gym-orchestration/PAUSED`
  + a guard at the top of its start-runner.sh now make start-runner.sh exit without starting (delete PAUSED to resume).
- **Old Shark work saved.** Uncommitted 26 Nov work in sf-wt/P08, P09, P10 committed as WIP and pushed:
  P08 `85c6ff5`, P09 `9ee499d`, P10 `2acde89`. (Commits made with `-n`/no hooks, secrets-scanned first.)
- **Plan** on branch `planning/shark-v2` (`6781fcb`, from integration/features), folder `shark-fitness/docs/platform/`:
  PRD-v3.md, GAP-ANALYSIS.md, ENGINEERING-STANDARDS.md (adapted from gym-os), PHASE-PLAN.md, platform-competitors.md
  (gym research + Cult.fit, Gold's Gym, Zenoti, Wodify, TeamUp addendum).
- **Base:** build on existing code (no rewrite). S01 starts from `integration/features` (PR #35) and merges P08/P09/P10.
- **Model (updated 12 Dec 2026; replaces the 8 Dec Fable-only and 9 Dec Opus-only rules):** Opus 5.5 (alias opus = claude-opus-5-5) or
  Fable 5.2 (alias fable = claude-fable-5-2) according to the task, both at --effort xhigh (+ CLAUDE_CODE_EFFORT_LEVEL=xhigh).
  Both ids verified on 12 Dec with 'claude -p --model <x> --output-format json' (modelUsage key). Main session: Opus 5.5 for architecture,
  security review, hard debugging, fix rounds, hardening and S01-S07, S09-S11 implementation; Fable 5.2 for the implementation session of
  UI-heavy phases (S08, S12; phases.json "model"). Named subagents in agents.json carry their own model: architect, security-attacker,
  debugger = Opus 5.5; implementer, ui-designer, qa-tester = Fable 5.2. Env pins per process: ANTHROPIC_MODEL (per run),
  ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL and ANTHROPIC_SMALL_FAST_MODEL = claude-opus-5-5. CLAUDE_CODE_SUBAGENT_MODEL is not set
  because it would override the per-agent models. ~/.claude/settings.json NOT changed (cement relies on it).
- **Prompt (12 Dec):** PROMPT.md is the implementation prompt (XML-structured per Anthropic's prompting best practices and the Opus 5.5 and
  Fable 5.2 prompting pages; sources in PROMPT-GUIDE-NOTES.md). prompts/review-template.md and prompts/harden-template.md add the
  independent review and the adversarial hardening pass with before/after ratings; prompts/unattended-append.md is appended to the system prompt.

## Orchestration v2 files (old v1 files in backups-pre-v2/)
- runner.py: ported from indians-gym runner (sessions/<phase>.json + --resume, usage-limit parse + 30-min retries, stall
  guard 45 min, heartbeat logs/heartbeat, impl (PROMPT.md) + 3 continuations → fresh independent adversarial review → runner-verified
  checks.sh → up to 2 fix rounds → hardening pass (attack, rate before/after, fix) → checks.sh + up to 2 fix rounds → stacked draft PR; plain pushes only, never merge). Changes: every `git fetch/push/pull/
  ls-remote/clone` and `gh` call wrapped in `timeout -k 10 150`; phase `base` and extra `merge` refs (S01 merges P08–P10);
  merges skipped (left to Claude) if the worktree is dirty or mid-merge; Shark ports/env; `--strict-mcp-config`; deny list
  (no push/rebase/reset --hard/gh pr/deploy CLIs).
- start-runner.sh (`--check`, `--foreground`), lock `/tmp/shark-runner.lock`, CLAUDE_GLOBAL_CAP=4 (box-wide `claude -p`).
- checks.sh: pnpm install --frozen-lockfile, typecheck, lint, test, test:integration (if present), build, e2e (flock
  /tmp/shark-e2e.lock, workers 2), db (once the API depends on pg), secrets-scan, tree-clean.
- shark-db.sh: Postgres 17 cluster `/workspace/shark-pgdata` on 127.0.0.1:55800, DBs `shark_<checkout>_{dev,test}`, role
  `shark` (superuser for dev; S02 must create a non-superuser app role to test RLS).
- phases.json S01–S12 (one lane, stacked), PHASE-PLAN.md (= repo copy), DECISIONS.md, prompts/impl-template.md and
  review-template.md (role, context, decisions, spec, task, constraints, acceptance criteria, verification, final report).
- Ports: Shark 3600–3699 (API 3600, member 3601, admin 3602, website 3603, e2e 3610, Razorpay mock 3611); Postgres 55800.
- Worktrees: /workspace/sf-wt/S01… ; v1 worktrees (INT1, P02–P10, planning) left in place.
- Planning docs for the MacBook: the runner pushes orchestration files (plan, status, notes, reviews, prompts) to
  `origin/orchestration/state` on Shark-Fitness- after commits / every 20 min; PRD docs live on `planning/shark-v2` and in
  every phase branch. The /workspace/planning-docs-push loop was not changed (still gym + cement).
- Keep-awake: ka.sh now logs `shark_runner` instead of `gym_runner` (backup ka.sh.bak-20261208); restarted with setsid nohup.

## Open questions for Aman
1. Postgres + RLS (S02) vs staying on SQLite/D1 — plan assumes Postgres; answer before S02 starts.
2. Pricing/bundles per module, real Razorpay/WhatsApp/SMS accounts, hosting/region, legal texts (PRD-v3 §13).
3. Old open PRs #27–#35 stay open; v2 S01 PR will stack on integration/features. Close or keep the old ones? (not touched)
4. The 40-min routine `cement-gym-build-check` should watch cement + Shark, not the gym runner.
