# Personal-data breach runbook

What a gym on Shark Fitness, and the Shark Fitness team, do when personal data may have been exposed, changed,
lost or made unavailable. Written in S11 (15 Dec 2026) for India's Digital Personal Data Protection Act 2023 (DPDP
Act) and the DPDP Rules.

**This is an engineering procedure, not legal advice, and following it does not make anyone compliant.** Every
deadline, every recipient and the wording of every notice below is **to confirm with counsel** before a gym relies
on it. Where this document says "counsel decides", it means exactly that: the product and its builders do not.

## Who is who

| Role | Who | What they own |
|---|---|---|
| Data fiduciary | The gym (its owner) | Deciding whether a breach happened, telling the Data Protection Board of India and the people affected, the incident record |
| Processor | Shark Fitness (the platform operator) | Finding, containing and explaining what happened on the platform; telling the gym without delay; evidence |
| Incident lead | Named by the gym owner for each incident | Running this list, keeping the incident record current |
| Counsel | The gym's lawyer | Whether and when to notify, what the notices say, anything statutory |

Who is on call at Shark Fitness, and how a gym reaches them, is in `docs/PILOT-OPERATING-PACK.md`. The contact for
the Board and any form it prescribes are **to confirm with counsel**; this document does not name them.

## The incident record in the console

Settings → Privacy → **Breaches** (owner only, permission `privacy.incident.manage`). Each record holds a title,
what happened, when it was found, the categories of data involved, how many people may be affected (or "not known
yet"), and the dates it was contained, the Board was told, the people were told, and it was closed. Every change
adds a dated note and an audit entry (`privacy.incident.*`). States move `open → contained → notified → closed`
only forwards (`packages/domain/src/privacy.ts` `canMoveIncident`).

The record is a log, not a timer. It never says that a notice is due or late, because those periods are not
settled here (K-145).

## Steps

1. **Open a record at once.** As soon as anyone suspects a breach, the owner opens a record with what is known,
   even if it is little. The time found is when someone first had reason to think so, not when it was confirmed.
2. **Contain.** Stop the exposure first, keep evidence second, fix third.
   - Cut off the access involved: a member can sign their own devices out (the privacy centre's devices list);
     a staff account is deactivated from its page in Staff; the platform team can end any session on the server
     (sessions are server-side, `docs/SECURITY.md` "Browser sessions").
   - Rotate any key or secret that may have leaked (`docs/SECURITY.md`, "Key custody"); API keys in Settings →
     Integrations.
   - An export or access download link is one-time and expires; a spent or expired link cannot be reopened
     (`services/privacy-rights.ts` `redeemDownloadLink`), so a leaked link is mostly dead already. Record whether it
     was opened (the grant's use is audited).
   - Do not delete logs, audit rows or the affected records. A legal hold (`POST /v1/admin/privacy/holds`; the
     console shows a hold on the request it blocks) stops erasure and the retention job from touching a person's
     data while it is investigated.
   - Mark the record **contained**, with a note of what was done.
3. **Work out the scope.** From the audit trail (`audit_log`; the platform team can read it), the request log and, for the platform, the
   server logs: which gym, which people, which categories of data, from when to when. Health data (measurements,
   check-ins, progress photos, health notes) and children's data are named separately in the record, because counsel
   will ask.
4. **Decide with counsel.** Counsel decides whether it is a personal-data breach under the Act, whether and when the
   Board must be told, and what the people affected must be told. Write the decision and its reasons in the record.
5. **Tell the Board, if counsel says so.** In the form and within the time counsel confirms. Set the "Board told"
   date in the record.
6. **Tell the people affected, if counsel says so.** In plain words, in the language they use with the gym, by the
   channels on file. The console's announcement and message tools can reach members; promotional consent does not
   apply to such a notice, but a message to a child goes to their guardian as recorded. Wording is counsel's. Set the
   "people told" date in the record.
7. **Fix and learn.** What failed, the fix, and the test that now covers it. A platform cause gets a `KNOWN-ISSUES`
   row until fixed. Close the record with a summary.

## What the platform does on its side

- Tells every affected gym owner without delay, with what is known, and keeps them updated.
- Keeps the evidence (logs, audit rows, database snapshots) for as long as counsel or the gym asks.
- Never contacts a gym's members or the Board on a gym's behalf unless the gym asks in writing.

## To confirm with counsel

- Every deadline: for telling the Board, for telling the people affected, and for any follow-up report.
- The Board's contact and any form it prescribes.
- What a notice to the people affected must say, and in which languages.
- Whether a processor's own notice duties apply to Shark Fitness, and its contract terms with gyms.
- How long incident records and evidence must be kept.
