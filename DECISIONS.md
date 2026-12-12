# Shark Fitness v2: binding decisions (8 Dec 2026)
Source: Aman Keshri, 8 Dec 2026 10:14 IST: "analyse what you have done in indian gym and apply all that things into shark
fitness. That shark fitness is my real SAAS. I want a full top notch IT like cult or gold's gym have or maybe better than them
use claude code properly ... use fable for the codebase change of shark fitness and UIUX and frontend". Plus his standing
build rules from 7 Dec (self-review, adversarial testing, autonomous work, draft PRs per phase, never merge/deploy).

1. **Product:** Shark Fitness is Aman's real multi-tenant gym SaaS. Spec of record: `shark-fitness/docs/platform/PRD-v3.md`
   (branch `planning/shark-v2`, copied into each phase branch from S01), with GAP-ANALYSIS.md, ENGINEERING-STANDARDS.md,
   platform-competitors.md and PHASE-PLAN.md beside it. Root PRDs 01–05 remain background; PRD-v3 wins where they conflict.
2. **Build on the existing code** (Hono + Drizzle API, React/Vite member PWA and staff console, Astro website, Sonar design).
   No rewrite. Keep the Sonar design language; improve, don't replace it.
3. **Model:** ~~Fable only~~, superseded by the 9 Dec Opus-only rule and then by the **12 Dec model split** below.
4. **Modules sold separately** behind server-enforced per-tenant licences; **integrations** so gyms can run Shark alongside
   existing software (API, webhooks, CSV, adapters).
5. **Payments** only via the PaymentProvider interface: mock provider in tests, Razorpay **test mode** at most; manual
   cash/UPI/card recording always works. No real keys anywhere. **Messaging** (WhatsApp/SMS/email/push) only via provider
   interfaces with log/mock providers; never send a real message.
6. **Honesty:** never present invented prices, trainers, reviews, members or gym facts as real. Seed/demo data is generic and
   labelled SAMPLE. Existing demo accounts in context.md are SAMPLE logins.
7. **Privacy & security:** DPDP Act 2023, health data sensitive, tenant isolation tested adversarially, RBAC + licence guard on
   every route, OWASP ASVS L2 / API Top 10 2023.
8. **UX:** mobile-first (360 px), EN + HI for member surfaces (staff later), ≤ 3 taps for core tasks, every screen has
   loading/empty/error/no-permission/not-licensed states, WCAG 2.2 AA.
9. **Database:** plan assumes PostgreSQL 17 + RLS from S02 (ADR). Aman may veto before S02 starts; if this file then says
   "S02: stay on SQLite", S02 builds the repository layer + isolation tests on SQLite instead.
10. **Machine limits:** box shared with the cement project. One Shark Claude session at a time; ports 3600–3699 only;
    Postgres only via `/workspace/shark-fitness-orchestration/shark-db.sh` (127.0.0.1:55800); Playwright workers ≤ 2; one
    production build at a time; ≤ 4 subagents at once (12 Dec; only one starts servers or builds); stop every server you start. Never touch ports 41100–41199,
    55600–55699, 3417–3419, 55700 or any file outside the Shark worktree and orchestration folder.
11. **Standing rules for every phase:** implement → self-review (diff, bugs, edge cases, security) and fix → adversarial
    testing (auth bypass, IDOR/cross-tenant, role escalation, licence bypass, injection incl. CSV/formula, webhook
    forgery/replay, idempotency/double-submit, races, IST midnight/month-end/leap-day edges, huge/emoji/Hindi inputs,
    offline/slow network) and fix → runner-verified checks → orchestrator pushes and opens a draft PR stacked on the
    previous phase. Never merge, deploy, force-push, spend money or commit secrets.
12. **Work autonomously:** Aman cannot be asked during a run. Make the decision a senior engineer would make consistent with
    PRD-v3, record it in notes/ADR and the PR, and keep going. PRD-v3 §13 decisions are Aman's: build mechanisms with mocks
    and list the question; never decide or fake them.

## Decision (Aman, 8 Dec 2026 10:39 IST)
S02: stay on SQLite. Do NOT migrate to PostgreSQL. S02 builds the tenant-scoped repository layer, enforced tenant/branch scoping and two-tenant isolation tests on the existing SQLite (Drizzle) stack, keeping it portable for a later Postgres move.

## 9 Dec 2026 02:24 IST: model change
Aman: "We next switch. to opus for both builds. We do not use fable." Shark Fitness now runs Claude Code `claude-opus-5-5` at effort `xhigh`, including subagents, same as cement. This replaces decision 3 (Fable).

## 12 Dec 2026: model split, subagents and hardening (Aman, 12 Dec 2026)
Aman: use Opus 5.5 or Fable 5.2 according to the task; spawn multiple subagents to move quickly; code to best practices with excellent
UI/UX; after each phase break your own code, rate it, fix every issue and vulnerability. This replaces the 9 Dec Opus-only, no-Fable rule.
Model ids (verified 12 Dec with a one-turn 'claude -p --model X --effort xhigh' test, modelUsage key): Opus 5.5 = **claude-opus-5-5**
(alias opus), Fable 5.2 = **claude-fable-5-2** (alias fable). Effort: xhigh everywhere.
- **Opus 5.5:** main sessions for architecture and integration, S01-S07 and S09-S11 implementation, the independent review, the hardening pass,
  every fix round, resume of interrupted sessions; subagents architect, security-attacker, debugger. Reason: hardest reasoning and
  security work, where a missed flaw is costly.
- **Fable 5.2:** the implementation session of UI-heavy phases S08 (member app v2) and S12 (UI polish); subagents implementer, ui-designer,
  qa-tester (fast slices, UI/UX, tests). Reason: Aman's 8 Dec preference for Fable on UI/UX and frontend, and speed for well-specified slices.
- **Mechanics:** main model chosen per run in runner.py (model_for: phases.json "model" for implementation, Opus otherwise); subagent
  models come from agents.json via --agents; CLAUDE_CODE_SUBAGENT_MODEL is intentionally unset so it cannot override them.
- **Prompt:** PROMPT.md (implementation), prompts/review-template.md, prompts/harden-template.md, prompts/unattended-append.md, written to
  Anthropic's current prompting guidance (XML sections, reasons for rules, parallel tool calls, subagent briefs, verification before claims).
- **Per-phase flow:** implement (+ self-review with before/after ratings) → independent review (ratings) → checks.sh + 2 fix rounds → hardening
  pass (attack, rate before/after, fix) → checks.sh + 2 fix rounds → stacked draft PR. Ratings are recorded in phases/<ID>-notes.md,
  <ID>-review.md, <ID>-hardening.md and pr/<ID>.md.
