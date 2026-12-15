# Demo script: release candidate 1 (S12)

A 15 to 20 minute walkthrough of Shark Fitness for a gym owner or an investor. It uses **only the SAMPLE seed
data** and the demo sign-ins that the seed creates (`apps/api/src/db/seed.ts`, `seed/people.ts`). No real gym,
member, price or money is involved.

**Status: not yet rehearsed in a browser.** The sign-ins below were checked against a freshly seeded database
(each returned 200). The screens were checked from the code and component tests. Do one dry run before showing it.

## Rules for whoever presents

- Say "sample data" once at the start. Every name, plan, price and class here is made up by the seed.
- Do not type real people's details into the demo.
- Online card payment is **not connected**. Without Razorpay test keys, the API refuses online checkout (it is not
  configured), so members pay at reception. Do not promise online payment.
- Door devices, gym software sync and autopay are **mocks**. Say so if asked.
- Website text (founding story, trial terms, coaches, FAQ) is **not confirmed** (K-154). Do not quote it as fact.
- Hindi is a **draft** that no native speaker has reviewed (K-71).

## Before you start (5 minutes, not part of the demo)

```bash
pnpm install
pnpm db:reset        # fresh SAMPLE data; also clears the owner's two-step enrolment
pnpm dev             # API :8787, member :5173, console :5174, website :5175
```

| What | Open |
|---|---|
| Member app | http://localhost:5173/app/ |
| Staff console | http://localhost:5174/admin/ |
| Website | http://localhost:5175/ |

Use three browser windows (or one normal and two private), so different people stay signed in. Set one window to
phone width (360 px) for the member app and the trainer.

The **owner account needs two-step sign-in**. On first sign-in it asks you to enrol: scan the QR code with any
authenticator app on your phone. After a reset you enrol again. Do this before the audience arrives.

### Demo sign-ins (from the seed)

Gym code for everyone: **`shark`**. Password for every account below: **`shark1234`**.

| Person (SAMPLE) | Role | Email | Where |
|---|---|---|---|
| Vikas Menon | Owner (two-step) | `owner@sharkfitness.in` | Console |
| Sunita Rao | Branch manager, Koramangala Depot only | `manager@sharkfitness.in` | Console |
| Deepa Kumar | Reception, Koramangala Depot | `reception@sharkfitness.in` | Console |
| Priya Sharma | Trainer (has PT availability) | `priya@sharkfitness.in` | Console |
| Rehan Ahmed | Trainer (Aman's coach) | `rehan@sharkfitness.in` | Console |
| Ravi Kulkarni | Accountant | `accounts@sharkfitness.in` | Console |
| Aman Mehra, SF-40219 | Member, Elite Annual, active | `aman@sharkfitness.in` | Member app |
| Rohit Bhaskar, SF-40188 | Member, Depot Monthly, in grace with an unpaid invoice | `rohit@sharkfitness.in` | Member app |
| Platform admin | Runs the platform (optional) | `platform@sharkfitness.io` | Console |

All other seeded members sign in by one-time code only, so do not use them.

The SAMPLE gym "Shark Fitness" has three branches: Koramangala Depot, Indiranagar Reef and HSR Trench (a SAMPLE
franchise branch). Plan prices are the seed's SAMPLE prices, shown before GST.

## The walkthrough

### 1. Owner: the whole business (3 minutes)

Sign in to the console as the owner.

1. **Command** (home): today's visits, money due, classes and tasks across all three branches.
2. **Analytics**: the trends built from 21 days of SAMPLE classes and visits.
3. **Settings → Franchise**: HSR Trench is marked as a franchise branch. There is **no royalty rule** on purpose:
   the rate is the owner's to decide. **Reports → Royalty** is empty until one is set.
4. **Settings → Privacy**: the request queue, the "Timers and retention" panel with every period **not set**, and a
   SAMPLE draft privacy notice that is not published. Say: "the legal text and deadlines come from the gym's lawyer".

### 2. Branch manager: one branch (2 minutes)

Sign in as Sunita (branch manager). Point out that she sees **only Koramangala Depot**.

1. **Schedule**: several upcoming classes are full (Spin Sprint, Apex HIIT, Reef Yoga, Strength Clinic). Open one:
   the roster and the waitlist.
2. **Community**: the SAMPLE announcement about new lockers and the SAMPLE poll about an extra class time.

### 3. Reception: the front desk (3 minutes)

Sign in as Deepa (reception). The rail is short on purpose: the jobs a desk does.

1. **Floor**: search **Aman Mehra** and check him in. Access is granted.
2. Search **Rohit Bhaskar** and try to check him in. Access is **refused**: he is in grace with an unpaid invoice
   (SF-2026-00090), and this gym's SAMPLE policy does not let members in during grace with money owed. Reception
   cannot override this; a branch manager or the owner can, with a reason.
3. Open Rohit's invoice and use **Record payment** to take the money at the desk (cash or UPI at the counter).
   Then check him in again.
4. **Leads**: the SAMPLE pipeline, from new enquiries to trial booked.

### 4. Trainer: on a phone (2 minutes)

In the phone-width window, sign in as Priya. A trainer lands on **Today**, not the owner's dashboard.

1. **Today**: her sessions and clients.
2. **PT**: her SAMPLE availability at Koramangala and the sessions members can book.

Optional: sign in as Rehan to show Aman as one of his clients.

### 5. Accountant: the money (2 minutes)

Sign in as Ravi (accountant).

1. **Billing**: invoices and payments, including Rohit's payment from step 3.
2. The reconciliation panel: it records that an item was dealt with; refunds and payments happen on the invoice.
3. **Reports**: Revenue and Sales, and a download.

### 6. Member: Aman, in English and Hindi (4 minutes)

In the phone-width window, open the member app and sign in as Aman (gym code `shark`).

1. Home tab: today's plan, his streak and level.
2. **Pass**: the QR gym pass he shows at the door.
3. Book a class (`/app/book`). Full classes offer the waitlist.
4. Start a workout and log a set.
5. **Progress**: his history from 35 SAMPLE sessions.
6. **Profile → Privacy centre** (`/app/privacy`): ask for a copy of my data, correct a detail, raise a grievance.
7. **Profile → language**: switch to **हिन्दी**. Walk two screens in Hindi. Say that Hindi is a draft that a native
   speaker still has to review. (The console also opens in Hindi with `?lang=hi` on the address.)

Optional: sign in as Rohit. His pass shows the grace state, and Billing shows the unpaid invoice. Online payment will not go
through, which is correct for this demo.

### 7. Website (2 minutes)

Open http://localhost:5175/.

1. **Plans** and **Locations**: the three SAMPLE branches.
2. **Free trial**: fill the form with obviously fake details ("Test Person"). Then show the new lead in the
   console under **Leads**, source "Website".
3. Point out that the site is **not indexed** by search engines, and that **Privacy** and **Terms** pages carry a
   "draft, needs counsel review" banner.

### 8. Close (1 minute)

What is real today: the gym software, its rules, its security and its tests. What is not yet real: hosting, online
payments, SMS and WhatsApp, door hardware, and the legal texts. See
[READINESS-REPORT.md](READINESS-REPORT.md) for the full list.

Optional for a technical audience: sign in as the platform admin and open **Platform → Health** to show the 21
scheduled jobs and their state.

## After the demo

Run `pnpm db:reset` before the next demo. It wipes anything typed during the demo, including the fake lead and
the owner's two-step enrolment.
