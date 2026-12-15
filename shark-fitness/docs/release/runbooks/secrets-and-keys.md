# Secrets and keys

Status: **not yet rehearsed.** No secret has ever been rotated on a server. The effects below are read from the code.

Secrets live in `/srv/shark-fitness/shark.env` (mode 600). A change takes effect with `docker compose up -d` in
`/srv/shark-fitness/src/deploy/pilot` (Compose recreates the app when its environment changed). Keep a copy of
`shark.env` in the owner's password manager. Every variable is validated at boot (`apps/api/src/lib/config.ts`);
production refuses short, repeated, published or placeholder secrets.

Background: [SECURITY.md](../../SECURITY.md) "Key custody" and "Required production configuration";
[PILOT-HOSTING.md](../../PILOT-HOSTING.md) "Environment variables" and "Key custody".

## When to rotate

- A secret was pasted somewhere it should not be (chat, ticket, screenshot, git).
- Someone who could read `shark.env` or the server leaves.
- A breach investigation says so ([Privacy requests and breaches](privacy-requests-and-breach.md)).

Rotate one thing at a time. Note the time and what you changed.

## What each secret does, and what rotating it breaks

| Secret | Signs or encrypts | Rotating it | How |
|---|---|---|---|
| `SHARK_PASS_SECRET` (48+ bytes) | Members' rotating entry passes (`lib/pass-token.ts`), kiosk credentials (`services/kiosk.ts`), five-minute media links (`lib/media-storage.ts`, `services/media.ts`), import confirmations (`services/roster-import.ts`, `services/data-exchange/import.ts`) | Current passes stop scanning until the app shows the next one (they rotate every 30 seconds). Kiosks must be set up again. Open photo links and import previews must be requested again. Nothing stored is lost | `openssl rand -base64 48`, edit `shark.env`, `docker compose up -d` |
| `SHARK_MFA_ENCRYPTION_KEY` (exactly 32 bytes, base64) | **Three** things at rest (`lib/field-encryption.ts`): staff TOTP secrets, webhook signing secrets, and members' **health notes** | See the next section. There is no re-encryption tool | Do not rotate unless it has leaked |
| `SHARK_METRICS_TOKEN` | Bearer token for `/metrics` | The scraper gets 401 until it has the new token | `openssl rand -hex 32`, update the scraper |
| `SHARK_RAZORPAY_KEY_SECRET`, `SHARK_RAZORPAY_WEBHOOK_SECRET` (when set) | Razorpay API calls and webhook signatures | Roll the key in the Razorpay dashboard first, then `shark.env`. Webhooks signed with the old secret are refused; the `reconcile-payments` job (every 6 hours) settles what they missed | [PAYMENTS-RAZORPAY.md](../../PAYMENTS-RAZORPAY.md) |
| Provider keys: `SHARK_MSG91_*`, `SHARK_TWILIO_*`, `SHARK_RESEND_API_KEY`, `SHARK_WHATSAPP_ACCESS_TOKEN` (none set today) | Sending codes and notices | Sends fail and retry until the new key is in place ([Provider outage](provider-outage.md)) | Roll in the provider's console, then `shark.env` |
| `SHARK_VAPID_PRIVATE_KEY` (none set today) | Web push | Effect on existing subscriptions: **not known**; not tested | — |
| `SHARK_READER_KEYS_JSON` (empty in the pilot) | Physical door readers | Each reader needs its new key | — |
| `SHARK_ERROR_DSN`, `SHARK_ERROR_REPORTING_ENDPOINT` | Where error reports go | An ntfy topic name is a secret: anyone who knows it can read it. Make a new random topic | `openssl rand -hex 16` |
| `SHARK_BACKUP_AGE_RECIPIENT` (public) and the owner's private age key | Off-site backup encryption | If the private key leaks or is lost: new key pair, update the recipient, treat old copies as unreadable, delete them if it leaked | PILOT-HOSTING §9 "Key custody" |
| rclone remote credentials (`/root/.config/rclone/rclone.conf`) | Upload to the bucket | Make a new bucket key limited to the bucket, `sudo rclone config`, run `backup.sh` | PILOT-HOSTING §9 |

Keys the gym manages in the console (step-up sign-in needed):

| Key | Where | Notes |
|---|---|---|
| Public API keys | Settings → Integrations → API keys | Rotate with or without a one-hour overlap; revoke at once if leaked ([S09 notes](../../phases/S09/PHASE-NOTES.md)) |
| Webhook signing secrets | Settings → Integrations | Rotate the endpoint's secret; the receiver needs the new one |
| Staff passwords and two-step sign-in | Staff page; Settings → Security | An owner resets a colleague's two-step sign-in; platform support resets an owner's ([SECURITY.md](../../SECURITY.md)) |
| Members' sessions | The member's own privacy centre device list; the platform team can end any session on the server | Sessions are server-side ([SECURITY.md](../../SECURITY.md) "Browser sessions") |

## `SHARK_MFA_ENCRYPTION_KEY` (the health-note key)

The same master key, split per purpose by HKDF, encrypts staff TOTP secrets, webhook secrets and members' free-text
health notes (purpose `health-note`, `services/health-notes.ts`). `SECURITY.md` "Key custody" and `.env.example`
mention only the first two.

There is no tool that decrypts with an old key and encrypts with a new one. So changing the key, on purpose or by
restoring a backup without it, means:

- every staff member with two-step sign-in must enrol again (an owner through platform support);
- every webhook secret must be rotated in Settings → Integrations, and each receiver updated;
- **every existing health note becomes unreadable.** `decryptField` throws `FieldDecryptionError` and nothing catches
  it in `services/health-notes.ts`, so any read that includes an old note (a member's notes, a staff health read, the
  member's own export) fails with a server error. The notes are lost unless the old key is put back.

So: keep the key with the backup key, in the owner's password manager and offline. Rotate only when it has leaked,
and then decide with the owner, in writing, that old health notes will be lost. A re-encryption tool is a code change
that needs Aman's decision ([READINESS-REPORT.md](../READINESS-REPORT.md)).

## After any rotation

1. `curl -s https://<domain>/ready` reports ready.
2. Owner signs in (with two-step sign-in).
3. Check the thing the secret protected: a pass scans at reception; `/metrics` with the new token; a webhook test
   delivery; a backup run prints `offsite=uploaded`.
4. Record what changed, when and who did it.