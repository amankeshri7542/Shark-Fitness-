# Phase S06: CRM, sales and retention

Branch `feat/s06-crm-sales-retention` (from `main` 504d18a). 14 Dec 2026 (IST). Two builders worked in parallel: one on
the lead pipeline, follow-ups, the renewal desk and referrals (this section, migration 0031); one on campaigns, DLT
templates, quotas and sales reports (its own section, migration 0032).

Every business rule here is the gym owner's (PRD-v3 §13). Each is stored per gym, and its default is off or null,
which keeps the behaviour the product shipped with. Nothing is sent to anyone: renewal calls are logged by staff, and
no message goes out from these screens. The seed writes no member referral code (test fixtures copy seeded member
rows, and the code is unique per gym); the demo member's sample referral rows now share one code, which becomes theirs
when staff press "Make a code".

## Pipeline, follow-ups, renewals and referrals

| Piece | Where |
|---|---|
| Pipeline rules: moves, reasons, follow-up SLA, referral rule and checks, renewal windows | `packages/domain/src/crm.ts` (the API re-exports the moves from `services/leads.ts`) |
| Link a lead to an existing member, win-back conversion, member origin | `apps/api/src/services/lead-pipeline.ts` |
| Follow-up pool, claim and assign | `services/lead-pipeline.ts`; routes in `routes/admin/leads.ts` |
| Renewal desk, call log, lapsed members, win-back leads | `services/renewals.ts`, `routes/admin/renewals.ts` at `/v1/admin/renewals` |
| Referrals: codes, recording from a lead, conversion, approve and reject, reward rule | `services/referrals.ts`, `services/crm-settings.ts`, `routes/admin/referrals.ts` at `/v1/admin/referrals`, `routes/admin/member-referrals.ts` |
| Reward issue | `services/credit-ledger.ts` `grantCredits` (one grant per referral, idempotent by reference) |
| Contracts | `packages/contracts/src/schemas/crm.ts` |
| Permissions | `lead.assign` and `referral.approve` (owner, regional manager, branch manager) |
| Licence | `/renewals` and `/referrals` mount under `crm` (`ADMIN_MOUNT_MODULES`); the member referral-code route uses `requireModule('crm')` under the core members mount |
| Console | Leads board "Move to…" menu and Pool view (`screens/crm/MoveMenu.tsx`, `crm/Pool.tsx`); `screens/Renewals.tsx`, `screens/Referrals.tsx` (nav under CRM); lead detail link panel; member profile "Came from" and referral code (`members/MemberCrm.tsx`). English and Hindi (`i18n/en-crm.ts`, `hi-crm.ts`; the Hindi is a draft and needs a native speaker's review) |
| Migration 0031 | `leads.member_id` (the member a win-back lead is for); `members.source_lead_id` (backfilled from converted leads) and `members.referral_code` (unique per gym); `referrals` gains `lead_id` (unique per gym), `referred_member_id`, `decided_by_id`, `decided_at`, `rejected_reason`, `reward_kind`, `reward_units`, `reward_credit_id`, `updated_at`; new `renewal_contacts`. Tenant guards for the new table and every new reference (135 guarded tables); `SEED_WIPE_TABLES` child-first |

### Endpoints (refusals carry `error.details.code`)

| Route | Who | Answer |
|---|---|---|
| `POST /v1/admin/leads/:leadId/link-member` `{memberId}` | `lead.manage` | `{ok, leadId, memberId}`; 404 a member in another gym or out of branch scope; 409 `LEAD_ALREADY_LINKED`, `LEAD_NOT_OPEN`, `MEMBER_MERGED`, `MEMBER_ALREADY_LINKED`, `LEAD_FOR_OTHER_MEMBER` |
| `POST /v1/admin/leads/:leadId/convert` (changed) | `lead.manage` | a win-back lead closes against its member, `{winBack: true}`, nobody enrolled; 409 `LEAD_ALREADY_CONVERTED`; 409 `LEAD_MATCHES_MEMBER` with `existingMemberId`, `existingMemberName` |
| `POST /v1/admin/leads` (changed) | `lead.manage` | source is a staff source (not `website` or `win_back`); optional `referralCode` records a pending referral; answer adds `referralId` |
| `GET /v1/admin/leads/pool?branchId` | `lead.view` | `{serverNow, items, total, canAssign}`: open, unowned leads in scope, soonest due first |
| `POST /v1/admin/leads/:leadId/claim` | `lead.manage` | `{leadId, ownerId}`; 412 `NOT_STAFF`; 409 `LEAD_CLOSED`, `LEAD_ALREADY_YOURS`, `LEAD_ALREADY_CLAIMED` (a conditional update: one claim wins) |
| `POST /v1/admin/leads/:leadId/assign` `{ownerId}` | `lead.assign` | `{leadId, ownerId}`; 422 an owner who cannot work that branch |
| `PATCH /v1/admin/leads/:leadId` `{ownerId}` (changed) | `lead.manage`; `lead.assign` to give the lead to someone else or clear its owner | `{ok}`; 403 `LEAD_ASSIGN_REQUIRED` |
| `GET` / `PUT /v1/admin/leads/sla-policy` `{slaHoursByStage}` | `lead.view` / `settings.manage` | `LeadSlaPolicyView`; 422 hours outside 1–720 or a closed stage |
| `GET /v1/admin/renewals?within=7\|15\|30&branchId` | `lead.view` | `{within, today, items}` with risk, reasons, last call; dues only with `billing.view` |
| `GET /v1/admin/renewals/lapsed?days=30\|60\|90&branchId` | `lead.view` | `{days, today, items}` with any open win-back lead |
| `GET` / `POST /v1/admin/renewals/:memberId/contacts` `{outcome, note?, followUpAt?}` | `lead.view` / `lead.manage` | `{items}` / 201 the call; 422 a follow-up in the past |
| `POST /v1/admin/renewals/:memberId/win-back` | `lead.manage` | 201 `{leadId, created: true}`, or 200 the open one; 409 `MEMBER_STILL_ACTIVE`, `MEMBER_MERGED` |
| `POST /v1/admin/members/:memberId/referral-code` | `lead.manage` | 201 `{memberId, code, created: true}` (the code the member already shared on a referral row, if free), 200 the existing code; 409 `REFERRAL_CODE_UNAVAILABLE` |
| `GET /v1/admin/referrals?state&branchId` | `lead.view` | `{items, policy, canApprove}`; the referrer's home branch must be in scope |
| `GET` / `PUT /v1/admin/referrals/settings` | `lead.view` / `settings.manage` | `ReferralPolicyView`; 422 switching on without a reward |
| `POST /v1/admin/referrals/:referralId/approve` | `referral.approve` | `{referral, alreadyApproved}`; 412 `REFERRAL_REWARD_NOT_CONFIGURED`; 409 `REFERRAL_NOT_CONVERTED`, `REFERRAL_REJECTED`, `REFERRAL_SELF` |
| `POST /v1/admin/referrals/:referralId/reject` `{reason}` | `referral.approve` | `{referral}`; 409 `REFERRAL_ALREADY_REWARDED`, `REFERRAL_ALREADY_DECIDED` |

Changed reads: member detail adds `origin` (needs `lead.view`) and `referralCode`, both absent when the gym does not
hold CRM; lead detail adds `winBackMemberId`; the member app's referral card shows the member's own code and counts
converted and approved referrals as joined.

**Member referral card (K-56, closed).** `GET /v1/member/engagement` (`referral`) and `/v1/member/engagement/referrals`
now carry `reward` (`{kind, units, validDays, requiresApproval}` from the gym's rule, or `null` when the rule is off,
unset, or on without a reward), `gymName` and `branchName`. `target` is `null` (no gym rule sets one; the old
hard-coded 3 is gone) and `progressPct` is `null` with it. `shareMessage` no longer promises anyone credit ("Use my code
… when you join", with the gym's own name instead of a hard-coded "Shark Fitness"), and `rewardNote` states the rule:
with none, that the gym offers no reward right now; with one, how many class or PT credits the referrer gets, that the
friend gets none, whether the gym approves each reward, and how long the credits last. The member app words the card
itself from `reward` in English and Hindi (`pack.referral.*`; Hindi is a draft), hides the progress bar when there is
no target, and no longer shows a rupee amount "pending" (S06 rewards are credits, never money; the amounts were on
pre-S06 sample rows). Tests: `member-engagement-routes.integration.test.ts` (rule unset, off, on with no reward, class
with approval and expiry, PT automatic) and `member-pwa` `Pack.test.tsx` (5 new: no rule, older server, reward with
approval, automatic with a target, Hindi). The public website's lead form passes a `referralCode` on to the same
recording, with a device fingerprint (hash of address and browser) for the existing same-device check.

Audited: `lead.linked_to_member`, `lead.won_back`, `lead.claimed`, `lead.assigned`, `lead.win_back_opened`,
`renewal.contact_logged`, `member.referral_code_created`, `referral.recorded`, `referral.approved`,
`referral.rewarded_automatically`, `referral.rejected`, `tenant.crm_sla_updated`, `tenant.referral_policy_updated`.

### Policy fields and their defaults (gym policy, owner only)

| Field | Default |
|---|---|
| `crm.slaHoursByStage` (hours per open stage, 1–720) | `null`: the shipped rule, a lead is overdue 72 hours after it was last touched, or when its next action passes |
| `referral.enabled` | `false`: referrals are recorded, nothing is earned |
| `referral.rewardKind` (`class` or `pt` credits), `referral.rewardUnits` (1–100) | `null`, `null` |
| `referral.rewardValidDays` (1–730) | `null`: credits do not expire |
| `referral.requiresApproval` | `true` |

The bounds (1–720 hours, 1–100 credits, 1–730 days) are input validation, not business numbers.

### Decisions and judgement calls

- **Linking** keeps the first touch: `members.source_lead_id` is set only when empty, and a second lead for the same
  member is refused (`MEMBER_ALREADY_LINKED`) rather than overwriting where the member came from. Converting a lead
  whose phone or email matches a member now answers `LEAD_MATCHES_MEMBER`, and the console offers the link instead.
- **Win-back** is a lead with source `win_back` tied to the member; converting it marks it won against that member and
  enrols nobody. Opening one twice returns the open one.
- **Pool** due times use the same rule as the board and the task generator. Countdowns run from `serverNow`.
  `PATCH /leads/:id {ownerId}` (K-58, closed): taking the lead yourself or sending the owner unchanged needs only
  `lead.manage`; giving it to someone else or clearing the owner needs `lead.assign` (403 `LEAD_ASSIGN_REQUIRED`,
  nothing changed), the same as `POST /:leadId/assign`. The console has no form that sends this PATCH (owners change
  through the pool's Assign and Claim), so there is no console 403 to handle. Creating a lead in someone else's name is
  unchanged (K-60).
- **Staff lead create** no longer accepts `website` (the public site's) or `win_back` (the renewal desk's); the list
  filter accepts every source. This fixes the mismatch where the filter allowed `website` and create did not say so.
- **Referral reward** is credits on the referrer's credit ledger (class or PT), never money; one grant per referral.
  With approval off, it is issued when the friend becomes a member, unless the referral was flagged. A self-referral
  (same phone or email as the referrer) is flagged and can never be approved. Flags reuse the S02 device rule.
- **Lapsed** reads membership states as stored: an `active` membership past its end date that no job has expired yet
  is on neither list until it is expired (K-57).
- **Renewals** lists memberships ending in the window by the branch's local date, skips a member who already has a
  later live membership, and shows the churn risk from `retentionRisk` with its reasons. Dues need `billing.view`.

### Owner decisions still needed

- Follow-up hours per stage, if three days is not right.
- Whether referrals earn anything, what (class or PT credits), how many, for how long, and whether a manager approves.
- Whether a referral target (a number of friends to aim for) belongs in the rule; the member card shows none until
  then.

### Tests

- API: `s06-crm-pipeline.integration.test.ts` (18, with the K-58 edit-route owner rule: link refusals, cross-gym and cross-branch members, wrong role,
  licence off; convert origin and converting twice; pool countdown, two claims at once, assign permissions, SLA hours;
  renewal windows, scope, call log, lapsed, win-back idempotent and converting without enrolling; referral code
  idempotent and keeping a code shared before S06; desk and website referrals, self-referral, conversion; approve with the rule off, two approvals at once
  give one grant, reject, automatic issue and not for a flagged referral). The suite restores the gym policy and the
  CRM licence, retires the members it creates and disqualifies its open leads.
- Domain: `retention.test.ts` (20: every reason code, each threshold on both sides, bands, the score as the sum of its
  reasons, suppression, recommended action, `canSendAutomatedOutreach` in order) and `crm.test.ts` (13). The scoring
  numbers are unchanged.
- Security gates: `:referralId` added to the route enumeration and authorization matrix; tenant guards count 135;
  the HTTP tenant-isolation suite lists `/renewals` and `/referrals` under the leads area and adds six cross-gym
  attacks (link, claim, assign, renewal call, win-back, referral code). The SLA body is a closed list of stages, so the
  mass-assignment check stays clean. Route coverage 489 of 492 with every route of this section covered by a success
  (the 3 uncovered are older).
- Console: `screens/__tests__/Crm.test.tsx` (22: the move menu by keyboard, allowed moves only, a reason before lost,
  a refused move rolled back; pool, renewals and referrals in every state; link from lead detail; member panel).

### Member app offline start (K-55, closed)

`apps/member-pwa/src/lib/query-client.ts` sets TanStack Query's online state from `navigator.onLine` before the client
is made, as the console has since S05. An app opened with no network now behaves as one that went offline mid-session
already did: queries pause on the saved snapshot instead of failing after retries, writes made through a mutation wait
for the connection (the outbox, the pass and Pause screens were already independent of this), and everything paused
resumes on the browser's `online` event, which before was not seen as a change and refetched nothing. Checked against
the offline e2e specs (`mobile/offline-and-updates`, `freestyle-offline`, `member-pass`), which go offline mid-session
or reload offline on a snapshot and read the banner from the browser's own state; none depends on a query failing at
an offline start. Test: `src/lib/__tests__/query-client.test.ts` (offline start pauses and resumes; online start).

### Not done or not tested

- Playwright: `e2e/specs/crm-lead-to-member.spec.ts` (@admin, as the branch manager, so no TOTP window) creates a lead
  with its own name and phone, moves it new → contacted → qualified with the keyboard "Move to…" menu, converts it, and
  checks the member's profile ("Came from") and `origin` through the API; opens the renewal desk's 7, 15 and 30 day
  tabs (a list or the empty state, whichever today holds); and saves a campaign on the SAMPLE SMS template, dry-runs
  it, and checks it is still a draft with no delivery report and SMS on the log driver. It was typechecked and its
  selectors read against the screens, but **not run here** (browsers are not installed locally); CI runs it. The
  pool and referrals screens still have no e2e.
- Two claims at once are tested through the API, where SQLite serialises them; the conditional update is the guard.
- No drag and drop on the board: the menu is the way to move a card.
- Hindi copy is a draft, the member app's referral card (`pack.referral.*`) included.
- Creating a lead in a colleague's name still needs only `lead.manage` (K-60).
- The member app's main chunk is 130 bytes under its 250 KiB precache file limit (K-61). The referral note is one
  ICU message (count, kind, approval, days) and the share line one more, to fit; the next main-catalogue strings need
  screen-only messages moved out of the main chunk first.
