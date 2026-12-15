# S11 security pass: OWASP ASVS 4.0.3 Level 2 and OWASP API Security Top 10 (2023)

15 Dec 2026, branch `feat/s11-security` from `main` 4881af3. Builder A of S11.

## Scope and method

- **What:** the API (`apps/api`), every route in the live Hono route table: 633 routes (`apps/api/route-coverage.json`,
  `totalRoutes`), under `/v1/admin`, `/v1/member`, `/v1/me`, `/v1/auth`, `/v1/platform`, `/v1/api` (public REST API),
  `/v1/public/:tenantSlug` (website forms), the device, door, kiosk, calendar, webhook and file routes. The browser
  apps only where the API decides for them (cookies, CSRF, headers, CSP). The DPDP privacy work of S11 is builder B's
  and is reviewed on its own branch.
- **How:** reading the code against each requirement, and the sweeps that walk the route table at test time, so a
  route added later is checked without being listed: `security-route-enumeration` (CSRF, rate limits, cross-gym 404),
  `authorization-matrix` (RBAC on every admin route), `s03-licences` (module licence on every area),
  `body-schemas` (closed allowlists), `tenant-isolation-http`, and the S11 suite `s11-adversarial` (problem+json on
  every refusal, oversize and nested bodies, prototype keys, list caps, BOLA between members, mass assignment).
  All under `apps/api/src/__tests__/`.
- **Not done:** no external penetration test, no DAST or fuzzing beyond the sweeps, no review of the hosting
  platform's TLS or network configuration (those are Render's and the pilot VM's; `docs/PILOT-HOSTING.md`).
- Evidence is `file:line` on this branch, paths under `apps/api/src/` unless they say otherwise. Line numbers drift;
  the symbol named beside each is the stable reference.

Result key: **Pass**; **Partial** (met in part, the gap is named); **Fail** (not met, tracked); **N/A** (does not
apply to this system).

## Summary

| | Count |
|---|---:|
| Rows checked: 88 ASVS L2 requirements or groups (V1 to V14, those that bear on an API) and API1 to API10 | 98 |
| Pass | 80 |
| Partial (gap named in the row) | 13 |
| Fail | 1 (2.1.7, K-135) |
| N/A | 4 |
| Fixed in S11 (below) | 8 |
| Open, tracked in `docs/KNOWN-ISSUES.md` | 9 (K-08, K-12, K-92, K-93, K-130, K-131, K-135, K-136, K-137) |

## Fixed in S11

| # | What was wrong | Requirement | Fix | Commit |
|---|---|---|---|---|
| F1 | Errors left as a custom JSON envelope, not RFC 9457 problem details (K-09) | API8, ASVS 7.4.1, 13.1.x | `lib/problem.ts:68` `problem()` writes every 4xx/5xx as `application/problem+json`; `instance` is the request id, never the path (`lib/problem.ts:64`); ADR 0009 | 2dcef29 |
| F2 | The member feed read `?limit=` with `Number()`: junk reached the query as `NaN` and nothing capped it | API4, ASVS 5.1.3 | Validated, capped query parameter (`routes/member/engagement.ts`); `s11-adversarial` checks every list limit has a ceiling and none is read raw | 247c91f |
| F3 | Production booted with the published development pass secret, the development MFA key, `.env.example` placeholders or obviously repetitive secrets | ASVS 2.10.4, 6.4.1, 14.1.3 | `lib/config.ts:35` `weakSecretReason`, `weakKeyReason`; refusal names the variable, never the value; `SHARK_E2E_FIXTURES` refused in production (`lib/config.ts:533`); `__tests__/config.test.ts` | 0187b21 |
| F4 | Log lines written by services had no request id, tenant or actor; bodies, names, addresses and API keys were not on the redaction list | ASVS 7.1.1, 7.1.2, 7.3.1 | `lib/log-context.ts`, `lib/observability.ts:12` `SENSITIVE`; `s11-structured-logs` sends real writes and a failed sign-in and finds no secret or personal value | 0102de6 |
| F5 | A refused password was only an anonymous 401: guessing against one account was not visible | ASVS 7.2.1 | `services/auth.ts:377` logs `auth_password_refused` with gym, user id and reason, never the email or password; tested in `s11-structured-logs` | 470be99 |
| F6 | Webhook deliveries still carried the deprecated `Shark-*` headers beside the Standard Webhooks ones (K-91) | API10, ASVS 13.1.x | Removed; receivers verify `webhook-signature` (`services/webhooks.ts`) | 0688ca3 |
| F7 | Every scheduled job ran in the system scope, so a sweep's tenant predicate was hand-written (K-12) | API1, ASVS 4.1.3 | 12 of the 20 jobs that touch member data now run once per gym (13 of 21 after the privacy merge: apply-privacy-retention too) under `withTenant` (`jobs/scheduler.ts:72` `eachGym`); `s11-jobs-per-gym` shows a sweep cannot write another gym's row. 8 remain (K-12) | 8a3701b |
| F8 | 10 high advisories in production dependencies | ASVS 14.2.1, 14.2.2 | Patch and minor upgrades and overrides; 2 high accepted with reasons and a review date (K-131); CI gate `scripts/audit-gate.mjs`; `docs/security/DEPENDENCIES.md` | edd3ce8 |

## ASVS 4.0.3, Level 2

### V1 Architecture

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 1.4.1 | Access control enforced at a trusted service layer | Pass | Every protected mount runs session, rate limits and role gate before any handler: `app.ts:224` (`/v1/member`), `app.ts:250` (`/v1/admin`); permission per action `lib/context.ts:48` `requirePermission` |
| 1.4.4 | One vetted access-control mechanism | Pass | `requirePermission` plus `staffOnly` / `memberOnly` / `platformOnly` (`middleware/index.ts:269`, `:320`, `:297`); tenant scope in the query compiler (`db/tenant-scope.ts:86`, ADR 0006) |
| 1.5.x | Input/output architecture | Pass | Zod at every boundary (`middleware/validate.ts`); one error writer (`lib/problem.ts:68`) |
| 1.14.1 | Segregation of components of differing trust | Partial | One process serves the apps and the API (ADR-001). Public, device, kiosk and webhook routes have their own credential and limiter chains (`app.ts:188` onwards); there is no network segregation by design at pilot scale |

### V2 Authentication

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 2.1.1 | Passwords at least 12 characters | Pass | Activation and recovery: `routes/auth.ts:82`, `services/account-recovery.ts:29` (`min(12)`) |
| 2.1.2 | At least 64 characters allowed, more than 128 refused | Pass | Same lines, `max(128)` |
| 2.1.7 | New passwords checked against breached passwords | **Fail** | No check exists. K-135 |
| 2.1.9 | No composition rules | Pass | Length only (same lines) |
| 2.2.1 | Anti-automation against credential stuffing and brute force | **Partial** | 10 sign-ins a minute per address (`routes/auth.ts:166`), OTP 5 attempts per challenge (`services/auth.ts:19`), 10 OTP starts a minute per address (`routes/auth.ts:152`) and per destination (`lib/otp-limits.ts`). No limit per account across addresses; refusals now logged per account (F5). K-136 |
| 2.2.3 | Notify on credential changes | Partial | MFA reset and recovery are audited (`services/account-recovery.ts`, `services/mfa.ts`); the person is not sent a message. Noted under K-136 |
| 2.4.1 | Passwords stored with an approved one-way KDF and salt | Pass | scrypt, N = 16 384, 16-byte salt, 64-byte key (`lib/crypto.ts:3`, `hashPassword`) |
| 2.4.4 | Work factor sufficient | Pass | scrypt N = 2^14, r = 8 (Node default): OWASP's minimum for scrypt |
| 2.5.2 | No password hints or knowledge questions | Pass | None exist |
| 2.5.4 | No default accounts in production | Pass | Demo seed only with `SHARK_SEED_DEMO`; `pnpm db:bootstrap` creates a gym with a generated id (`db/bootstrap.ts`) |
| 2.7.x | Out-of-band OTP: short-lived, single-use, attempts limited | Pass | 10 min TTL (`services/auth.ts:18`), stored hashed (`codeHash`), 5 attempts (`:19`) |
| 2.8.x | TOTP second factor for staff | Pass | Mandatory for owner, regional manager and platform roles (`services/mfa.ts:24` `MFA_MANDATORY_ROLES`), for other staff when the gym requires it; enrolment gate (`mfa.integration.test.ts` "enrolment gate"); secrets encrypted with `SHARK_MFA_ENCRYPTION_KEY` |
| 2.9.x | Cryptographic authenticators | N/A | No client certificates or hardware keys |
| 2.10.1 | Service secrets not hard-coded | Pass | All from the environment, production refuses weak ones (F3) |
| 2.10.4 | Secrets not in source in production | Pass | Development defaults refused in production (`lib/config.ts:35`) |

### V3 Session management

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 3.1.1 | No session token in URLs | Pass | Cookie only; calendar feeds and signed file paths carry their own scoped tokens, not the session |
| 3.2.1 | New token on authentication | Pass | `createSession` issues a fresh random token at every sign-in (`services/auth.ts`, `token()`), stored as SHA-256 (`:427`) |
| 3.2.2 | At least 64 bits of entropy | Pass | 256 bits: `lib/ids.ts:16` `token()` is 32 random bytes |
| 3.2.3 | Stored in a cookie with secure attributes | Pass | `lib/security.ts:18` `httpOnly`, `SameSite=Lax`, `Secure` in production (`:22`) |
| 3.3.1 | Logout invalidates the session server-side | Pass | `routes/auth.ts:183` calls `revokeSession` (`services/auth.ts:534`) |
| 3.3.2 | Periodic re-authentication | **Partial** | Staff: 12 h absolute (`services/auth.ts:33`) and a gym-set idle timeout (`session-policy` tests). Members: 30-day sliding session with no absolute end. K-137 |
| 3.3.3 | Option to end other sessions after a credential change | Pass | Recovery revokes every session (`services/account-recovery.ts:110`); `POST /v1/me/sessions/sign-out-others` (`routes/me.ts:216`) |
| 3.3.4 | See and end active sessions | Pass | `routes/me.ts:192`, `:197` |
| 3.4.1-3.4.3 | Secure, HttpOnly, SameSite | Pass | `lib/security.ts:15` `setSessionCookie` |
| 3.4.4 | `__Host-` prefix | Partial | Not used: the cookie name is shared with development over http, where `__Host-` would be refused. Accepted; host-only cookie with `Path=/` and no `Domain` gives the same scope |
| 3.5.x | Token-based sessions | Pass | API keys hashed, rotatable with overlap (`services/api-keys.ts:160`, `:204`) |
| 3.7.1 | Re-authentication before sensitive actions | Pass | `lib/step-up.ts:59` `requireFreshAuth` on 20 actions, among them exports, refunds, write-offs, API key creation and rotation, erasure, staff access changes and security settings; step-up audited (`routes/auth.ts:224`) |

### V4 Access control

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 4.1.1 | Enforced on a trusted server | Pass | As 1.4.1 |
| 4.1.2 | Attributes cannot be changed by the user | Pass | Role, tenant and branch reach come from the session row, never the request (`middleware/index.ts` `sessionFrom`); `x-branch-id` is checked against the session's branches |
| 4.1.3 | Least privilege | Pass | `authorization-matrix` checks reception, trainer and accountant are refused whatever the owner's call needed on every admin route |
| 4.1.5 | Fails securely | Pass | Unknown errors are a generic 500 problem (`middleware/index.ts:135`); a cross-gym reference is a 404 (`:112`) |
| 4.2.1 | Protected against IDOR | Pass | Cross-gym: every `:id` route answers 404 (`security-route-enumeration` "[P09-SEC-IDOR]"); within a gym, every member route that takes an id refuses another member's record (`s11-adversarial` "[S11-API1]") |
| 4.2.2 | Anti-CSRF | Pass | Origin allowlist and double-submit token (`lib/security.ts:137`), swept over every mutating route |
| 4.3.1 | Administrative interfaces use MFA | Pass | Platform routes `platformOnly` (`middleware/index.ts:297`); platform and owner roles must hold TOTP (`services/mfa.ts:24`) |
| 4.3.2 | Directory browsing off, no metadata exposed | Pass | No directory listing; private files only through signed, 5-minute paths (`lib/media-storage.ts:89`, `:99`) |

### V5 Validation, sanitization and encoding

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 5.1.1 | HTTP parameter pollution | Pass | Query strings parsed by strict Zod schemas; a repeated parameter is refused, not merged |
| 5.1.2 | Mass assignment | Pass | Closed allowlists (`body-schemas` "[P09-SEC-MASS]"); every validated write tried with privileged and unknown fields (`s11-adversarial` "[S11-API3]") |
| 5.1.3 | All input validated | Pass | `validate()` on every body (`body-schemas` second sweep lists the reviewed raw-body exceptions: webhooks, uploads) |
| 5.1.4 | Structured data strongly typed | Pass | Zod types, enums for every state field |
| 5.2.x | Sanitization of HTML and templates | Pass | No server-rendered HTML from input; CSV export neutralises formulas (`packages/domain/src/report-table.ts`) |
| 5.3.4 | Parameterised queries | Pass | Drizzle throughout; no `sql.raw` in routes, services, lib or db |
| 5.3.x | Output encoding for JSON | Pass | `c.json` / `JSON.stringify` only |
| 5.5.2 | XML parser hardened against XXE | Pass | Wearable imports parse with `saxes`, which does not resolve external entities (`services/wearables`) |
| 5.5.3 | Deserialisation of untrusted data | Pass | `JSON.parse` only; prototype keys pollute nothing (`s11-adversarial` "a __proto__ or constructor key") |

### V7 Error handling and logging

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 7.1.1 | No credentials or session tokens logged | Pass | `lib/observability.ts:12`; `s11-structured-logs` |
| 7.1.2 | No other sensitive data logged | Pass | Same; names, phones, emails, addresses, bodies redacted; paths masked on the start line (`lib/log-context.ts` `pathShape`) |
| 7.1.3 | Security events logged | Pass | Step-up, MFA, recovery, permission and key changes in the audit log (`lib/audit.ts:45`); refused passwords (F5) |
| 7.1.4 | Each event has the information to investigate | Pass | Request id, tenant, actor on every line written during a request (F4) |
| 7.2.1 | Authentication decisions logged | Pass | F5; MFA outcomes `routes/mfa.ts:60` |
| 7.2.2 | Access-control decisions loggable | Partial | A 403 is on the request's end line with route and actor; refusals are not written to the audit log |
| 7.3.1 | Log injection prevented | Pass | JSON lines; values are serialised, not concatenated (`lib/observability.ts`) |
| 7.3.3 | Logs protected | N/A | Stdout to the host's collector; retention is the host's |
| 7.4.1 | Generic error with a reference id | Pass | `INTERNAL` problem with `requestId` and `instance` (F1) |
| 7.4.2 | Exceptions handled across the codebase | Pass | `app.onError` (`app.ts:173`); `s11-adversarial` "[S11-API8]": no 500 on any route unauthenticated or with junk |

### V8 Data protection

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 8.1.1 | Sensitive data not cached | Partial | Private files are `private, no-store` (`routes/files.ts:49`) behind 5-minute signatures; JSON responses carry no `Cache-Control: no-store` |
| 8.2.x | Client-side data | N/A | Browser apps; reviewed in their own phases (service-worker caching, S01) |
| 8.3.1 | Sensitive data in the body or headers, not the URL | Pass | Tokens in bodies and headers; feed and file URLs carry single-purpose capability tokens only |
| 8.3.4 | Personal data identified and handled | N/A | Reviewed in builder B's DPDP work on the S11 privacy branch, not in this pass |

### V9 Communications

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 9.1.1 | TLS for all connections | Pass | HSTS in production (`lib/security.ts:196`); TLS terminated by the host |
| 9.2.1 | TLS to back-end services | Pass | Outbound webhooks https only in production (`lib/safe-http.ts:98`); push https only (`services/push.ts:61`) |

### V10 Malicious code

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 10.3.2 | Dependencies from trusted sources, integrity | Pass | Lockfile with integrity hashes, `--frozen-lockfile` in CI; build scripts only for `better-sqlite3` and `esbuild` (`package.json` `onlyBuiltDependencies`) |

### V11 Business logic

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 11.1.2 | Business limits per user | Pass | Per actor 600/min and per gym 5 000/min (`app.ts:115`, `:121`); booking caps, strikes, credits in the domain rules |
| 11.1.4 | Anti-automation on business flows | Partial | Rate limits as above; no flow-specific limit on, for example, desk bookings beyond the actor limit |
| 11.1.5 | Limits on value | Pass | Money in integer minor units; refunds and write-offs need a fresh sign-in (`lib/step-up.ts:59`) and the permission for them |

### V12 Files

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 12.1.1 | Size limits | Pass | 1 MiB default while streaming (`app.ts:163`), 10 MB photos (`routes/member/photos.ts:27`), 20 MB wearable exports |
| 12.2.1 | Type from content | Pass | Magic numbers (`lib/media-image.ts:35`, `lib/media-storage.ts:130`) |
| 12.3.x | No user-controlled path | Pass | Stored under generated ids in `SHARK_MEDIA_DIR`, outside the web root |
| 12.4.1 | Stored outside the web root | Pass | As above |
| 12.5.1 | Served only through re-authorised, signed URLs | Pass | `lib/media-storage.ts:99`; `files` routes re-check access per request |
| 12.6.1 | SSRF | Pass | Outbound webhook URLs: DNS resolved once, every address checked against private, loopback, link-local (169.254/16, `lib/safe-http.ts:29`), metadata and reserved ranges, connection pinned; push only to known push services, no redirects (`services/push.ts:88`) |

### V13 API

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 13.1.1 | Same encoding and parsers everywhere | Pass | JSON only, one validator |
| 13.1.3 | No secrets in URLs | Pass | As 8.3.1 |
| 13.1.4 | Authorisation at the URI and at the resource | Pass | Mount gate plus `requirePermission` plus tenant scope; licence guard per area (`app.ts:226`, `:252`, `s03-licences`) |
| 13.1.5 | Content type validated | Pass | `validate('json')` refuses a non-JSON body |
| 13.2.1 | Only allowed methods | Pass | Hono answers 404 problem for an unrouted method |
| 13.2.3 | CSRF on cookie-authenticated RESTful services | Pass | As 4.2.2 |
| 13.2.5 | Content type checked on incoming requests | Pass | As 13.1.5 |
| 13.2.6 | Message headers and payload trusted | Pass | Inbound Razorpay webhooks verified by HMAC over the raw bytes (`routes/webhooks.ts:19`); outbound signed (Standard Webhooks) |

### V14 Configuration

| ID | Requirement (short) | Result | Evidence |
|---|---|---|---|
| 14.1.3 | Server configuration hardened | Pass | Production configuration validated at boot (`lib/config.ts`), weak secrets refused (F3) |
| 14.2.1 | Components up to date, no known vulnerable ones | Partial | 2 accepted high advisories (drizzle-orm pinned by ADR 0006, zod 3), K-131; CI gate |
| 14.2.2 | Unneeded features removed | Pass | Runtime image carries no build tooling (`.github/workflows/ci.yml`, image job) |
| 14.3.2 | No debug modes or stack traces in production | Pass | Generic 500 (F1); `SHARK_ECHO_OTP` refused in production (`lib/config.ts:572`) |
| 14.4.x | Security headers | Pass | `lib/security.ts:180`: CSP per surface, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP, CORP, HSTS |
| 14.5.3 | CORS allowlist, no wildcard with credentials | Pass | `app.ts:135` origin from the configured allowlist only |

## OWASP API Security Top 10 (2023)

| Risk | Result | Evidence |
|---|---|---|
| API1 Broken object level authorisation | Pass | Tenant scope in the compiler (ADR 0006); cross-gym 404 on every `:id` route; member-to-member BOLA sweep (`s11-adversarial` "[S11-API1]"); jobs per gym (F7; 8 jobs still in the system scope, K-12) |
| API2 Broken authentication | Partial | As V2 and V3: scrypt, OTP limits, TOTP for staff, step-up. Open: no per-account throttle (K-136), no breached-password check (K-135), member sessions slide for 30 days (K-137) |
| API3 Broken object property level authorisation | Pass | Closed body allowlists and the S11 mass-assignment sweep; the public API's responses are checked against the OpenAPI schemas (`s09-openapi-contract`), and an error body with an undocumented member fails it |
| API4 Unrestricted resource consumption | Pass | Streamed body caps, list ceilings (F2), rate limits per address, actor, gym and key, upload caps; nested JSON never a 500. Console and member lists still offset-paginated (K-08) |
| API5 Broken function level authorisation | Pass | `authorization-matrix` over every admin route; `platformOnly` refuses an impersonated session first; licence guard on every licensed area (`s03-licences`) |
| API6 Unrestricted access to sensitive business flows | Partial | Sign-in, OTP, activation, recovery, public forms and the public API have their own limits; no flow-specific limit for bookings or referrals beyond the per-actor limit (V11.1.4) |
| API7 Server-side request forgery | Pass | `lib/safe-http.ts`, push allowlist (V12.6.1) |
| API8 Security misconfiguration | Pass | Headers, CORS, production configuration checks, problem+json without internals (F1, F3) |
| API9 Improper inventory management | Partial | The route table is the inventory (`route-coverage.json`), the OpenAPI document covers the public API and is contract-tested; it is not served (K-93); `Shark-*` legacy headers gone (F6); the legacy `error` member is deprecated with an end condition (K-130) |
| API10 Unsafe consumption of APIs | Partial | Razorpay webhooks verified by HMAC over the raw bytes; outbound webhook requests time out and cap the response (`lib/safe-http.ts:21`, `:22`); Razorpay calls time out and a refusal becomes a typed `ProviderError` (`services/payments/razorpay.ts`), but a successful answer is read field by field, not validated against a schema; device and gym-software adapters are mocks behind one contract (`device-adapter-contract.test.ts`) |

## Open items

| K | What | Why it stays |
|---|---|---|
| K-135 | No breached-password check when a password is set (ASVS 2.1.7) | Needs a password list shipped with the image or a k-anonymity lookup to an outside service; either is a decision, not a patch |
| K-136 | No sign-in limit per account across addresses (ASVS 2.2.1) | A per-account limit lets anyone lock a member out by guessing; needs a design (soft delay, notice to the person). Refusals are now logged per account (F5) |
| K-137 | Member sessions slide for 30 days with no absolute end (ASVS 3.3.2 L2) | A product decision for the member app (members stay signed in on their phone); owner to decide |
| K-131 | Two accepted high advisories in production dependencies | `docs/security/DEPENDENCIES.md` |
| K-130 | The legacy `error` member in error bodies | ADR 0009 |
| K-12 | 8 scheduled jobs still sweep in the system scope | Listed in the K-12 row |
| K-08, K-92, K-93 | Offset pagination; unconfirmed public API limits; OpenAPI not served | Unchanged by S11 |
