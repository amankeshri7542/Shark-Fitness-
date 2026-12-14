# Phase S06 (part B): Campaigns, DLT, the SMS allowance and sales reports

Branch `feat/s06-campaigns-reports` (from `main` 504d18a). 14 Dec 2026 (IST). Builder B of S06; builder A's leads,
referrals and renewals work is on its own branch with migration 0031, and the lead merges both. This file covers
campaigns to members and leads, DLT details on SMS templates, the SMS allowance check (K-04) and the Reports → Sales tab.

Every business number here is the gym owner's (PRD-v3 §13). Nothing new invents a price, a quota or a threshold: the
DLT rule is off by default, the approval threshold and the SMS allowance are the existing settings, and the seed adds
only clearly labelled SAMPLE rows (one SMS template with no DLT ids, one draft campaign that is never sent).

## Pieces

| Piece | Where |
|---|---|
| Domain rules: DLT id and header shapes, `dltReady`, `smsQuotaDecision`, `leadConsentAllows`, funnel stages, median, campaign code | `packages/domain/src/campaigns.ts` (+ test, 10) |
| Migration 0032 | `campaigns` table (unique `(tenant_id, code)`); `message_templates` gains `dlt_entity_id`, `dlt_template_id`, `sender_id`, `dlt_approval_state` (default `draft`); `notification_deliveries` gains `lead_id` (indexed); tenant guards for `campaigns` and the new reference (now 135 guarded tables) |
| DLT and messaging policy, SMS allowance | `apps/api/src/services/messaging-policy.ts` |
| Campaigns (preview, dry run, approve, send, schedule, cancel, results) | `services/campaigns.ts`, `routes/admin/campaigns.ts` at `/v1/admin/campaigns` (messaging licence via `ADMIN_MOUNT_MODULES`) |
| Lead recipients in the notification path | `services/notifications/service.ts` (a lead is a recipient with its own consent rows) |
| Broadcasts check DLT and the allowance before they send | `services/broadcasts.ts` `guardBroadcastSend` |
| Sales reports and CSV | `services/sales-reports.ts`, `routes/admin/reports.ts` |
| "No real message" test helper | `apps/api/src/__tests__/helpers/no-real-messages.ts` `guardMessages()` |
| Console | Marketing → Campaigns (`screens/marketing/Campaigns.tsx`), DLT fields on SMS templates (`screens/automations/DltFields.tsx` in `Templates.tsx`), Reports → Sales (`screens/reports/Sales.tsx`). Copy in `i18n/en-campaigns.ts`; `hi-campaigns.ts` is a **draft** that needs a native speaker's review |

## Endpoints (refusals are 412 with `error.details.code`)

| Route | Who | Answer |
|---|---|---|
| `GET /v1/admin/campaigns` | `broadcast.send` | `{items, templates, approvalThreshold, channels, settings}`, within the person's branches |
| `GET` / `PUT /v1/admin/campaigns/settings` `{requireDltForSms}` | `broadcast.send` / `settings.manage` | `{settings, smsQuota}`; turning the rule **off** needs a fresh sign-in (401 `STEP_UP_REQUIRED`) |
| `POST /v1/admin/campaigns/preview` (campaign body) | `broadcast.send` | the preview: audience size, recipients, held for quiet hours, exclusions by reason, cost estimate, approval, DLT, SMS allowance |
| `POST /v1/admin/campaigns` + `Idempotency-Key`; `GET` / `PATCH …/:campaignId` | `broadcast.send` | 201 `{campaign, preview}`; 409 `CAMPAIGN_CODE_TAKEN`; 422 for a bad body; 404 outside the gym or the person's branches; PATCH only while draft (409) |
| `POST …/:campaignId/dry-run` | `broadcast.send` | `{preview}`, recorded (`last_dry_run_at`, audit); nothing queued |
| `POST …/:campaignId/approve` | `broadcast.approve`, fresh sign-in | `{campaign}` |
| `POST …/:campaignId/send` `{scheduledAt?}` + `Idempotency-Key` | `broadcast.send` | `{campaign, queued}`; `CAMPAIGN_APPROVAL_REQUIRED`, `DLT_TEMPLATE_REQUIRED`, `SMS_QUOTA_EXCEEDED` `{needed, remaining, limit, used, pending}`; 422 when `scheduledAt` is under a minute ahead or over 30 days; a replay with the same key returns the same answer, a new key on a sent campaign is 409 |
| `POST …/:campaignId/cancel` | `broadcast.send` | `{campaign, withdrawn}`: a draft or scheduled campaign; scheduled deliveries are suppressed |
| `PATCH /v1/admin/automations/templates/:templateId/dlt` `{dltEntityId?, dltTemplateId?, senderId?, dltApprovalState?}` | `automation.manage` | `{template}`; 422 for a non-SMS template, a bad shape, or `approved` without all three ids; 404 outside the gym |
| `POST /v1/admin/broadcasts/:id/send` (existing) | unchanged | now also `DLT_TEMPLATE_REQUIRED` and `SMS_QUOTA_EXCEEDED` before anything is queued |
| `GET /v1/admin/reports/leads/funnel?from&to&branchId` | `report.view`, reports licence | `{meta, totals, funnel, byBranch}` |
| `GET /v1/admin/reports/leads/sources?from&to&branchId` | `report.view`, reports licence | `{meta, totals, bySource, byUtm, byCampaign}` |
| `POST /v1/admin/reports/leads/export` `{kind: funnel\|sources, from, to, branchId?}` | `report.view` + `report.export`, fresh sign-in | `{filename, contentType, rows, csv}`; audited `report.export` |

Every write is audited: `campaign.created`, `.updated`, `.dry_run`, `.approval_requested`, `.approved`, `.sent` /
`.scheduled`, `.cancelled`; `template.dlt_updated`; `template.saved` (now with the DLT state);
`tenant.messaging_settings_updated`; `report.export` (entity `leads_funnel` or `leads_sources`).

## Policy fields and their defaults

| Field | Stored in | Default |
|---|---|---|
| `messaging.requireDltForSms` | gym (`tenants.policy`) | `false`: SMS does not need a DLT template |
| Approval threshold | the existing `broadcastApprovalThreshold` (gym, then branch) | unchanged (existing default) |
| SMS allowance | the existing `tenants.quotas.smsPerMonth` | unchanged; `null` means no limit is checked |
| Template DLT fields | each SMS template version | all empty, state `draft` |

## Decisions and judgement calls

- **DLT shapes** (flagged as unsure). The entity ID and template ID are checked as 12 to 25 digits, and the header as
  six capital letters or six digits. These come from operator and gateway help pages, not from a TRAI rule text:
  TRAI's advice to senders (https://trai.gov.in/advice-to-senders), Fast2SMS (https://www.fast2sms.com/help/?p=16542),
  Plivo (https://plivo.com/docs/messaging/concepts/dlt-registration-process) and Infobip
  (https://www.infobip.com/docs/essentials/asia-registration/dlt-registration). The pages agree that IDs are long
  numbers (19 digits is common) and headers are six characters; the exact lengths an operator accepts, and whether a
  numeric header is always promotional, should be checked against the gym's own DLT portal before the rule is relied on.
- **What "approved" means.** Shark records what the gym's portal shows; it registers nothing. `approved` needs all
  three identifiers. New wording is a new template version and starts at `draft` with no template ID (the entity ID
  and header carry over), because a registration covers exact words.
- **The DLT rule** applies to SMS sends from campaigns and broadcasts only, and is checked before anything is queued.
- **Lead recipients.** A delivery to a lead stores the lead id in `lead_id` and also in the NOT NULL `user_id` column
  (which is not a foreign key), so the existing queue, retries and quiet-hours deferral work unchanged. Leads are
  reached on email, SMS or WhatsApp, only with a recorded marketing consent on that channel (`lead_consents`, newest
  row wins); no consent, an opt-out, a converted or duplicate lead, a missing number and a second lead with the same
  destination in one send are each left out and counted by reason.
- **Quiet hours and consent** are checked at preview and again when the queue runs, as for broadcasts.
- **SMS allowance (K-04).** Before a campaign or broadcast queues SMS, the month's sent SMS (usage meter) plus SMS
  already waiting are added to the recipients; over `smsPerMonth` is 412 `SMS_QUOTA_EXCEEDED`. Nothing is sent in part.
- **Scheduled campaigns** queue their deliveries at send time, due at the scheduled time; the campaign shows as sent when it is
  next read after that time.
- **Funnel.** The cohort is the leads created in the period (branch-local days), followed to where each stands now,
  counted by the furthest stage it reached. Win rate is won out of closed (won, lost, disqualified); conversion is won
  out of all leads; median days to won is rounded to the half day. A rate with nothing to divide by is shown as a dash.
- **CSV.** Cells that start with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` (the existing `toCsv`).
- **Scheduling in the console** takes the time in the browser's own zone and sends it as an ISO instant.
- The dev and demo setup already defaults every channel to the log driver (`SHARK_NOTIFY_*_DRIVER=log` in
  `.env.example`, `'log'` in `lib/config.ts`); this phase did not change that. `guardMessages()` fails a test if any
  driver is not the log driver, if any delivery is `sent` or carries a provider id, or if `fetch` was called.

## Owner decisions still needed

- Whether to require DLT for SMS, and the gym's DLT entity ID, headers and registered templates.
- The monthly SMS allowance per gym, and the approval threshold for campaigns.

## Tests

- API: `s06-campaigns.integration.test.ts` (16: preview and exclusions, dry run, send, idempotent replay, mock log only,
  quiet hours, members by segment, validation, schedule and cancel, DLT required and the DLT form, quota exceeded for a
  campaign and a broadcast, approval with step-up, cross-gym 404, cross-branch scope, wrong permission, messaging
  licence off); `s06-sales-reports.integration.test.ts` (10: funnel and sources numbers against a fixture cohort, branch
  totals, UTM and campaign rows, CSV injection, bad export body, manager scope, other gym, trainer 403, reports licence
  off). Both restore every policy, quota and licence they change and delete their rows in `afterAll`.
- Security gates: route enumeration and the authorization matrix know `:campaignId` and `:templateId`; the tenant
  isolation areas include campaigns; tenant guards count 135 tables.
- Console: `marketing/__tests__/Campaigns.test.tsx` (11), `automations/__tests__/DltFields.test.tsx` (6),
  `reports/__tests__/Sales.test.tsx` (9).

## Not done or not tested

- DLT is not checked for automations, dunning or one-to-one SMS, and the DLT ids are not passed to the SMS driver (no
  real driver is used). Real providers need the template ID on each send.
- A campaign dry run on the SAMPLE template is covered by `e2e/specs/crm-lead-to-member.spec.ts` (not run here: browsers
  are not installed; CI runs it). Sending, scheduling and the Sales tab have no Playwright e2e.
- Campaign results count deliveries; there is no click or reply tracking, and attribution is by campaign code only.
- `tenants.feature_flags`, which K-04 also mentioned, is still stored and read by nothing; module licences replaced it.
  K-04 is closed for the SMS quota; the flags column can be dropped in a later clean-up.
- Migration 0032's snapshot was generated from 0030; after builder A's 0031 is merged, the 0032 snapshot's `prevId`
  needs re-chaining (or regenerating) so drizzle's metadata check passes.
- Hindi copy (`hi-campaigns.ts`) is a draft and needs a native speaker's review.
