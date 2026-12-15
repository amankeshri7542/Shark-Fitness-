# Provider outage

Status: **not yet rehearsed.** No outside provider is connected in RC1, so no real outage has happened. The behaviour
below is read from the code and its tests. Every provider is optional: the gym keeps working at the desk without any
of them.

## First five minutes

1. Is it us or them? `curl -s https://<domain>/ready`. If `/ready` fails, this is not a provider outage: see
   [OPERATIONS-ALERTS.md](../../OPERATIONS-ALERTS.md) A1.
2. Check the provider's own status page.
3. `docker compose logs --since 30m app | grep -i <provider>` in `/srv/shark-fitness/src/deploy/pilot`.
4. Tell reception what still works (below). Do not change code or settings to "work around" a provider.

## By provider

| Provider | What stops | What keeps working | What the app does by itself | After it recovers |
|---|---|---|---|---|
| Razorpay (test mode only in RC1) | Members paying in the app; payment links; online refunds stay pending | Reception records cash or UPI received at the desk | Webhooks are stored before processing and are idempotent; the `reconcile-payments` job (every 6 hours) fetches what webhooks missed and settles captured payments. No provider call runs inside a database transaction | Billing → Reconciliation: resolve each exception with a reason (step-up). Do not record a desk payment for money that may also have been paid online until reconciliation says so ([PAYMENTS-RAZORPAY.md](../../PAYMENTS-RAZORPAY.md)) |
| SMS (MSG91, Twilio), email (Resend), WhatsApp (Twilio, Cloud API) | Sign-in codes; automated and broadcast messages | Password sign-in and activation links (the pilot's way in); in-app notices | A failed retryable send is tried 3 times in all, 1 minute then 5 minutes apart, then marked failed with the reason (`packages/domain/src/notifications.ts`, `services/notifications/service.ts`). Automation sends are deduplicated by a unique index | Messages that failed are not resent automatically. Decide with the owner whether to send again (a broadcast or campaign is a new send) |
| Web push (Google, Mozilla, Apple, Microsoft) | Push notices | In-app notices | Push sends are durable rows (`push_deliveries`) swept every minute by `deliver-push-queue`. Retry details: not checked for this runbook | Nothing |
| A gym's webhook receiver | That gym's integration | Everything else | Retries; after 15 failed deliveries the endpoint is turned off and the gym's owners are told in the app (OPERATIONS-ALERTS A10) | The owner sets the endpoint active again and can replay failed deliveries (Settings → Integrations; `PATCH` and `…/deliveries/:id/replay` in `routes/admin/integrations.ts`) |
| Error collector (Sentry-style DSN or ntfy) | Error alerts | The app | A report that cannot be sent is dropped; the log line `[error-report] the … collector could not be reached.` is written (`lib/error-reporting.ts`) | Read the JSON logs for the gap: `docker compose logs app` |
| healthchecks.io, UptimeRobot | Alerts about backups and downtime | Backups still run | Nothing | Check `journalctl -u shark-backup` for the missed days |
| Backup bucket (rclone remote) | Off-site copies | Local copies | A failed upload keeps every local copy, skips local pruning, pings `/fail` and marks the unit failed (PILOT-HOSTING §9) | Fix the remote, then run `backup.sh`; check `offsite=uploaded` |
| Door devices, other gym software | Nothing real: only mock adapters exist (K-53, K-100) | — | — | — |

## What to tell members

- "Pay at reception today." Staff record the payment as usual.
- "Sign in with your password." Codes may not arrive.
- Do not promise a time the provider will be back.

## Rules

- Never turn on a provider with live keys during an outage. Razorpay live keys are refused by config in RC1.
- Never edit payment or invoice rows by hand to match what you think happened. Reconciliation is the record.
- If an outage may have exposed personal data (for example a provider reports a breach), open a breach record:
  [Privacy requests and breaches](privacy-requests-and-breach.md).