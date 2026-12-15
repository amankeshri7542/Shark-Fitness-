# Architecture decision records

One file per decision that is not obvious from the code: context, decision, consequences. New records go here as
`NNNN-title.md` (ENGINEERING-STANDARDS §6), numbered on from the four written before this folder existed. Those four
stay where they are because code comments and other documents link to them.

| No. | Decision | File | Phase |
|---|---|---|---|
| 001 | Runtime: one Node process, SQLite, in-process jobs | [`../ADR-001-runtime.md`](../ADR-001-runtime.md) | P01 |
| 002 | Member mobile app: installable PWA plus Android TWA | [`../ADR-002-member-mobile-app.md`](../ADR-002-member-mobile-app.md) | P04 |
| 003 | Payments behind a `PaymentProvider` interface | [`../ADR-003-payment-provider.md`](../ADR-003-payment-provider.md) | P02 |
| 004 | Staff two-step sign-in with TOTP | [`../ADR-004-mfa-totp.md`](../ADR-004-mfa-totp.md) | P06 |
| 0005 | i18n foundation: `@shark/i18n`, ICU-subset catalogues, Hindi as a scaffold | [`0005-i18n-foundation.md`](0005-i18n-foundation.md) | S01 |
| 0006 | Tenant isolation on SQLite: scoped query compiler, database guards, path to Postgres RLS | [`0006-tenant-scope-on-sqlite.md`](0006-tenant-scope-on-sqlite.md) | S02 |
| 0007 | UPI autopay as a test-mode mock only, behind a setting that is off (supersedes ADR-003 §7 in part) | [`0007-upi-autopay-test-mode-mock.md`](0007-upi-autopay-test-mode-mock.md) | S04 |
| 0008 | Door and biometric devices behind an adapter, mock vendors only | [`0008-door-device-adapter.md`](0008-door-device-adapter.md) | S05 |
| 0009 | Errors as `application/problem+json` (RFC 9457), legacy `error` member kept for a transition | [`0009-problem-json.md`](0009-problem-json.md) | S11 |

A record is changed only to mark it superseded; a new decision gets a new record.
