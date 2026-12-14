# Phase S03: SaaS platform — module licences, plan limits, new-gym onboarding, regions

Branch `build/S03-saas-platform`, cut from `main` at 4db10be. 14 Dec 2026 (IST).
Status: **built; local gate green** (`pnpm verify`, every step). The Playwright e2e suite runs in CI only (this build
machine cannot download a browser), so CI on the pull request is the e2e proof.

## What was built

| Piece | Where |
|---|---|
| Module catalogue (16 modules, dependencies, nav and route maps, limit keys) | `packages/domain/src/modules.ts` |
| Licences per gym (`active`/`trial`/`suspended`, trial and paid-until dates; expiry derived from dates) and regions | `tenant_module_licences`, `regions`, `branches.region_id`, `staff.region_ids`; migrations 0026 (backfill: every existing gym gets every module, active) and 0027 (guards) |
| Licence guard on every admin and member mount, the door, the public website, attachments and progress photos | `services/licences.ts` (`adminModuleGuard`, `memberModuleGuard`, `assertLicensed`), `app.ts` |
| Jobs skip unlicensed gyms: dunning, automations, webhook fan-out (cursor kept), class series extension | `jobs/*`, `licenceCheckerFor` |
| Plan limits (branches, staff seats, active members), checked on create only | `assertWithinLimit` in staff, settings, member enrolment, roster import |
| Platform console: licence editor, limits editor, usage, new-gym form with one-time owner activation link | `routes/platform.ts`, `services/platform.ts`, `db/bootstrap.ts` (`insertGym`); admin-web `screens/platform/{TenantPlan,NewTenant}.tsx` |
| Regions: owner-only; a regional manager's branches follow the region; refuses changes that strand anyone | `services/regions.ts`, `routes/admin/settings.ts`; admin-web `screens/settings/Regions.tsx`, `screens/staff/StaffRegions.tsx` |
| Not-included screens and hidden nav for unlicensed areas (English and Hindi) | admin-web `ui/NotLicensed.tsx`, `lib/modules.ts`; member-pwa `ui/NotLicensed.tsx`, `lib/modules.ts` |
| Usage meters counted on real provider sends | `services/usage-meters.ts`, `services/notifications/service.ts` |
| K-02 fixed: `GET /v1/auth/tenants` (public list of every gym) removed | `routes/auth.ts` |
| Tests | `s03-licences.integration.test.ts` (27), domain `modules.test.ts` (19), admin-web Regions/StaffRegions/NotLicensed/modules/TenantPlan/NewTenant, member-pwa NotLicensed; IDOR and authorization gates map `regionId` |

## Behaviour changes

- A gym without a module gets **403 `MODULE_NOT_LICENSED`** on that module's admin and member routes; the screens say
  the area is not included. Its public website answers the same **404** as an unknown gym, so nobody outside can read a
  gym's plan. The door refuses with the same code and records no visit.
- Creating a branch, staff member or member past the plan's limit is **409 `LIMIT_REACHED`** with `{limit, max, used}`.
  Renewals and reactivations are never blocked.
- `GET /v1/auth/tenants` is gone (404). Staff sign in with their gym's code or link.
- Existing gyms keep every module (migration backfill), so nothing changes for them.

## Decisions

- **Pricing and trial length are Aman's (PRD-v3 §13).** No default trial length exists anywhere: a trial needs an explicit
  end date. No prices are stored or shown.
- A new gym's owner is created with no password and a one-day activation link, shown once to the platform admin.
- Region reach is copied into `staff.branch_ids` so every existing branch check keeps working unchanged.
- Webhook fan-out to an unlicensed gym waits instead of dropping events.

## Not done or not tested

- Playwright e2e not run locally (no browser download allowed here); relies on CI.
- Hindi strings for the new screens were machine-drafted and need a native speaker's review.
- Usage meters now count SMS and WhatsApp messages a provider accepted (not logged, failed or suppressed ones), per gym per UTC month; a new month starts with the plan's SMS quota. Broadcasts still don't check the quota before sending (K-04, S06).
- The PT commission tab in staff detail is not hidden separately; the API refuses it when PT is not licensed.
