# Runbook: privacy requests and a personal-data breach

**Status: not yet rehearsed.** The flows below are covered by API and component tests. Nobody has worked a real
request or a breach drill end to end on a hosted server.

This is an engineering procedure, not legal advice. Deadlines, notice wording and who to tell are for counsel
(needs Aman). See `docs/SECURITY.md` ("DPDP") for the product's privacy design.

## Who can do what

| Step | Who | Where |
|---|---|---|
| Ask for an export, access summary, correction, grievance or nominee; ask to be deleted | The member | Member app → privacy centre at `/app/privacy` (`/v1/me/privacy`, `routes/me-privacy.ts`); deletion goes through `POST /v1/me/deletion-request` |
| Raise an export or deletion request for a member who phoned or wrote | Owner (permission `settings.manage`) | Settings → Privacy → Data requests (`POST /v1/admin/privacy/requests`) |
| Review, export, erase, answer | Owner (`settings.manage`) | Settings → Privacy (`routes/admin/privacy.ts`) |
| Place or release a legal hold | Owner | `POST /v1/admin/privacy/holds`, `…/holds/:id/release` |
| Keep the breach record | Owner only (`privacy.incident.manage`) | Settings → Privacy → Personal-data breaches |

A **fresh sign-in** (step-up) is asked before an export, an access summary, approving a deletion and erasing
(`requireFreshAuth` with `privacy.export`, `privacy.deletion_approve`, `privacy.erase`).

## Handle a rights request

1. **Open the queue.** Settings → Privacy → Data requests. Filter by kind or "only late ones". A request is "late"
   only if the owner has set a deadline for its kind. **All deadlines are unset today** (K-140), so nothing shows
   as late until the owner types them in Settings → Privacy → Timers and retention. The periods are needs Aman
   (with counsel).
2. **Check who asked.** A request raised by staff on someone's behalf releases nothing until staff record how they
   checked identity ("Who asked": photo ID in person, asked again in the app, call back on the number on file, email
   from the address on file, another way). A request the member made while signed in is already tied to them.
3. **Review.** Accept or refuse, with a note of at least four characters. The member is notified of the decision (`notifyRequestUpdate` in `services/privacy.ts`).
4. **Do the work, by kind.**

| Kind | What staff do | Notes |
|---|---|---|
| Export | "Build the package" (`POST …/requests/:id/export`) | Builds the file; sends nothing. The member downloads it from the privacy centre through a one-time link that lasts 15 minutes by default (K-147). |
| Access | Build the access summary (`POST …/requests/:id/summary`), then answer | DPDP Act s. 11 summary. Same one-time link. |
| Correction | Fix the record by hand on the member's page, then record "corrected" or why not (`POST …/requests/:id/correction`) | Nothing checks that the record really changed (K-83). |
| Deletion | Accept (step-up), then erase (`POST …/requests/:id/erase`) | Erase anonymises in place. It is refused, with the reason, while a legal hold is in place or while inside the business-profile retention window (1,095 days unless changed, K-142). |
| Grievance, nominee | Write the answer (`POST …/requests/:id/respond`) | The member reads the answer in the privacy centre. |

5. **After a restore from backup,** re-apply every erasure completed after the backup was taken. See
   [migrations-and-restore.md](migrations-and-restore.md).

### Retention

The `apply-privacy-retention` job runs once a day per gym. It does nothing for a gym until the owner sets at least
one retention period; **every period is unset today** (K-140). "Preview (dry run)" in Settings → Privacy → Retention shows
what a run would remove before it runs for real. Periods are needs Aman (with counsel).

## Handle a breach

Follow [`docs/privacy/BREACH-RUNBOOK.md`](../../privacy/BREACH-RUNBOOK.md). It is the single source. In short:

1. Owner opens a record in Settings → Privacy → Personal-data breaches at once, even with little known.
2. Contain: sign out devices, deactivate staff, rotate keys ([secrets-and-keys.md](secrets-and-keys.md)), place a
   legal hold. Do not delete logs or audit rows.
3. Scope from `audit_log`, the request log and server logs.
4. Counsel decides whether and when to tell the Data Protection Board and the people affected.
5. Record each date; close with a summary and a `KNOWN-ISSUES` row if the platform was the cause.

The record is a log, not a timer. It never says a notice is due (K-145).

## Gaps

| Gap | Owner |
|---|---|
| Who is on call for privacy and breaches: every role in `docs/PILOT-OPERATING-PACK.md` is "Unassigned" | needs Aman |
| Request deadlines and retention periods (K-140), download link length (K-147), the 1,095-day erasure window (K-142) | needs Aman, with counsel |
| Breach notice deadlines, Board contact, notice wording, how long to keep evidence | needs Aman, with counsel (list in `BREACH-RUNBOOK.md`) |
| A drill: one export, one erasure and one breach record on a hosted copy with SAMPLE data | not yet rehearsed |
