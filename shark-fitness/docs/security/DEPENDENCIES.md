# Dependency audit (S11)

`pnpm audit` on 15 Dec 2026 against the lockfile, before and after the S11 bumps. Advisory ids are GitHub's (GHSA).

| Scope | Before (main 4881af3) | After (feat/s11-security) |
|---|---|---|
| Production dependencies (`pnpm audit --prod`) | 10 high | 2 high, 1 moderate |
| All dependencies (`pnpm audit`) | 5 critical, 25 high | 2 critical, 2 high, 13 moderate |

## What changed

Patch and minor versions only. Drizzle stays at 0.38.4 (ADR 0006).

| Package | From | To | Where |
|---|---|---|---|
| `hono` | 4.6.20 | 4.13.27 | apps/api |
| `@hono/node-server` | 1.13.8 | 1.19.20 | apps/api |
| `tsx` | 4.19.2 | 4.23.16 | apps/api |
| `ws` | 8.18.0 | 8.23.2 | apps/api |
| `vitest` | 3.0.5 | 3.2.7 | every package |
| `vite` | 6.0.11 | 6.4.6 | admin-web, member-pwa |

Transitive packages are lifted with `pnpm.overrides` in the root `package.json`, each to the patched release of the line already in use: `brace-expansion` (2.1.8, 5.1.4), `cross-spawn` 7.1.2, `fast-uri` 3.1.9, `nanoid` 3.3.20, `serialize-javascript` 7.1.5, `shell-quote` 1.12.0, `source-map-js` 1.3.0, `terser` 5.51.4, `undici` 8.14.1 and `zod` 4.6.7 (only where something already used zod 4).

## What remains, and why

| Severity | Package | Advisory | Scope | Why it stays |
|---|---|---|---|---|
| High | `drizzle-orm` 0.38.4 | GHSA-gpj5-g38j-94v9 | production | Fixed in 0.45.2. Drizzle is pinned because the tenant scope patches its internals (ADR 0006), so moving it is its own reviewed change. The flaw needs an SQL identifier built from input; every identifier here is a static schema name. Accepted in `audit-allowlist.json` until 31 Mar 2027 |
| High | `zod` 3.24.1 | GHSA-mrhx-c7xc-m3w5 | production | Fixed only in zod 4.6.6, a major upgrade of every schema in `packages/contracts`. The memory exhaustion needs an oversized collection; API bodies are capped at 1 MiB before validation and uploads have smaller caps. Accepted until 31 Mar 2027 |
| Moderate | `@hono/node-server` 1.19.20 | GHSA-rmxm-3fg6-px4f | production | Fixed in 2.1.3, a major release. Below the gate's threshold; K-132 |
| Critical (2) | `tinypool` via `vitest` | GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr | development | Fixed in tinypool 2.1, which only vitest 4 uses. Test runner only; nothing ships it. K-132 |
| Moderate | `vitest`, `@vitest/mocker` | GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 | development | Fixed in vitest 4.1. Test runner only. K-132 |
| Moderate | `esbuild` via `drizzle-kit` | GHSA-67mh-4wv8-2f99 | development | The dev-server flaw of esbuild ≤ 0.24; drizzle-kit only generates migrations and never serves. Moves with Drizzle |
| Moderate | `minimatch` via `eslint`, `glob` via `workbox-build`, `css-what` via `astro`/`svgo` | several | development | Fixed only in major releases of those lines; build tools that read files in this repository, not input from outside |

## The gate

`node scripts/audit-gate.mjs` (also `pnpm audit:gate`) runs `pnpm audit --prod --json` and fails on any high or critical advisory that `docs/security/audit-allowlist.json` does not accept, or whose `reviewBy` date has passed. It needs the npm registry, so it runs in CI only (the `dependency-audit` job), not in `scripts/verify-ci.sh`. Its decision logic is unit-tested offline (`scripts/audit-gate.test.mjs`).

Adding an entry to the allowlist needs a reason a reviewer can check and a review date no more than about a quarter out.
