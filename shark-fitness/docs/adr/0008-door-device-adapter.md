# ADR 0008: Door and biometric devices behind an adapter, mock vendors only

Date: 14 Dec 2026 (IST). Status: accepted. Phase: S05.

## Context

PRD-v3 §6 asks for door hardware (turnstiles, fingerprint and face readers) to admit members by the same rules as the
pass scan. Gyms in India mostly buy eSSL or ZKTeco units, but which vendor to support first, and on what terms, is an
open owner decision (PRD-v3 §13, decision 6). No device, SDK, cloud account or network access is available to the
build, and nothing in this phase may talk to real hardware.

Two things must not depend on that decision:

- **The access rule.** A punch must be judged exactly like a scan at the door or the desk (`decideAccess`, including the
  S04 network rules, visit caps, hours, anti-passback and capacity), so that a turnstile can never be looser than
  reception.
- **The trust boundary.** A device is a machine on the gym's LAN posting to the API. It must prove which device it is
  without a staff session, and a stolen key must be replaceable.

## Decision

1. **One adapter interface.** `apps/api/src/services/devices/adapter.ts` defines `DeviceAdapter`: `checkUserId`,
   `listUsers`, `pushUsers`, `removeUsers`, `takePunches`, `health`, all async (a real adapter talks to a device or a
   vendor cloud). An unreachable device throws `DeviceUnreachableError`; per-user failures come back in `failed`, never
   as a throw. Adapters are looked up by vendor in `registry.ts`; an unknown vendor throws.
2. **Two mock vendors only.** `mock_essl` (alphanumeric user ids up to 24 characters, 5 000 users) and `mock_zkteco`
   (numeric ids up to 9 digits, 3 000 users) live in memory inside the server (`devices/mock.ts`). They reach no
   network and no hardware; tests steer them through `mockDeviceControl` (punch, go offline, reset). The capacities and
   id formats are illustrative, not taken from a vendor manual. The console says "Test devices only" on the screen.
3. **A contract suite every adapter must pass.** `__tests__/device-adapter-contract.test.ts` runs the same cases
   against each registered adapter (empty start, idempotent push, removing an absent user, a refused user id, punches
   returned once and in order, isolation between devices, unreachable behaviour, capacity). A real adapter is accepted
   when it passes the suite against a test device.
4. **Punch intake.** `POST /v1/devices/punches` takes `x-device-id` and `x-device-key`. The key (`sfd_` + 24 random
   bytes) is shown once at creation or rotation; only its SHA-256 hash and last four characters are stored. Unknown
   device, wrong key and a device turned off all answer the same 401, and the hash is compared in constant time even
   when the device does not exist. The device's own row names its gym and branch, so the route binds the tenant from
   it (`routes/device-intake.ts` is on the `TENANT_SCOPE_BOUNDARY` list for that reason, as the door reader is). The
   access module licence is checked after binding. Rate limited to 240 requests a minute.
5. **The same decision.** `services/access-decision.ts` `judgeMember` gathers the facts the door uses and calls
   `decideAccess`; an admitted punch writes a `check_ins` row with method `device` through the same bookkeeping as a
   door entry (visit number, last visit, settlement, audit, events). A refusal is written the way the door writes one
   (a refused row in the door feed with its decision code, audited `attendance.denied`) and on the punch. A punch is unique on (device, device user id, punched-at), so a replay
   is answered `duplicate: true` and changes nothing. A punch older than 6 hours or more than 5 minutes in the future is
   recorded and not judged. Punches carry no direction, so devices never check anyone out.
6. **Sync.** Enrolment gives a member a device user id (the next free number from 1001, or one the owner types). A sync
   (on demand, and job `sync-devices` every 15 minutes) judges each enrolled member in eligibility mode (ignoring the
   clock, capacity and anti-passback), pushes those who may enter, removes those who may not, and reads the device's
   own list so a device that lost its memory is refilled. An unreachable device is recorded on the sync summary and
   nothing changes.

## Consequences

- Adding eSSL or ZKTeco for real is one new adapter file, a registry entry and a green contract suite, plus whatever the
  vendor needs at the edge (a LAN bridge or their cloud). The access rule and the intake do not change.
- Mock devices exist in every environment, production included: an owner can try enrolment and sync before buying
  hardware. Anything holding a device key can post punches, exactly as a real unit would, so a mock device's key is a
  credential like any other and its admissions are real check-ins.
- Two places still gather door facts on their own (`services/access.ts` `decideScan` and the desk in
  `routes/admin/attendance.ts`); they agree today and are tested to, but should call `judgeMember` (KNOWN-ISSUES K-50).

## Revisit when

- The owner chooses a vendor (open decision 6): write the adapter, decide where the bridge runs, and review this record.
- A vendor needs push from the device side (webhooks) rather than the device posting punches: the key scheme stays,
  the intake may grow a vendor-specific body.
