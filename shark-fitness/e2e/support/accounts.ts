import type { TestInfo } from '@playwright/test';
import { DEMO } from './demo';

/**
 * Seeded members for specs that change member data (bookings, waitlist,
 * credits, photos, payments, sessions, preferences), so specs running in
 * parallel workers never act as the same person (apps/api/src/db/e2e-accounts.ts gives
 * these accounts the demo password).
 *
 * Two pools: the same spec runs on two projects at once (pixel7 and iphone13
 * for the member app; desktop-1440 and tablet-768 for the console), and each
 * project of a pair takes its own pool. Specs that only read may use Aman.
 */
const POOLS = [
  {
    payments: 'rohit@sharkfitness.in',
    workout: 'rhea.kapoor@example.com',
    offline: 'siddharth.venkatesh@example.com',
    session: 'nikita.bhat@example.com',
    // Haptics checks this member in at a branch no other check-in spec uses
    // (HSR; the second pool: Indiranagar) and changes its anti-passback
    // window. An all-branch, any-hour plan, so the desk admits her whatever
    // time of day the suite runs (an off-peak plan is refused after 16:00).
    preferences: 'neha.sinha@example.com',
    push: 'meera.joshi@example.com',
    book: 'arjun.nair@example.com',
    waitlistFirst: 'kavya.reddy@example.com',
    waitlistSecond: 'imran.sheikh@example.com',
    credits: 'vikram.chawla@example.com',
    photos: 'karthik.subramanian@example.com',
    messages: 'farhan.qureshi@example.com',
    notifications: 'lakshmi.menon@example.com',
    reducedMotion: 'nikhil.verma@example.com',
    deskMessages: 'shruti.kulkarni@example.com',
    community: 'zoya.ansari@example.com',
    signOut: 'manish.gupta@example.com',
    // S08: saves the app language to the account (member-locale.spec.ts, @single, so this pool only).
    // In grace in the seed's mix: signs in and holds a membership.
    locale: 'trisha.dutta@example.com',
    // S12: reads only (member-hindi-overflow.spec.ts opens screens in Hindi).
    spare: 'aisha.khan@example.com',
  },
  {
    // Seeded with an open invoice, like Rohit in the first pool.
    payments: 'gaurav.thakur@example.com',
    workout: 'ishita.banerjee@example.com',
    offline: 'varun.malhotra@example.com',
    session: 'sameer.fernandes@example.com',
    preferences: 'tanvi.desai@example.com',
    push: 'yash.patil@example.com',
    book: 'devraj.rao@example.com',
    waitlistFirst: 'ananya.ghosh@example.com',
    waitlistSecond: 'sneha.pillai@example.com',
    credits: 'divya.krishnan@example.com',
    photos: 'aditya.shetty@example.com',
    messages: 'pooja.agarwal@example.com',
    notifications: 'rahul.mehta@example.com',
    reducedMotion: 'priya.iyer@example.com',
    // Koramangala: the desk that answers (reception@) only sees its own branch's threads.
    deskMessages: 'ritika.chandra@example.com',
    // Koramangala, where the seeded feed posts are.
    community: 'harsh.vora@example.com',
    signOut: 'anjali.prasad@example.com',
    // Not used while the locale spec is @single; here so every role has one per pool.
    locale: 'nandini.raghavan@example.com',
    spare: 'omkar.deshpande@example.com',
  },
] as const;

export type MemberRole = keyof (typeof POOLS)[0];

/** Projects that run the same specs side by side take different pools. */
const SECOND_POOL = new Set(['iphone13', 'tablet-768']);

/** 0 or 1: which pool this project uses. Also for picking different shared records (a feed post, a coach's member). */
export function poolIndex(testInfo: TestInfo): 0 | 1 {
  return SECOND_POOL.has(testInfo.project.name) ? 1 : 0;
}

/** The seeded demo accounts that are not `first.last@example.com`. */
const NAMES: Record<string, string> = { 'rohit@sharkfitness.in': 'Rohit Bhaskar', 'aman@sharkfitness.in': 'Aman Mehra' };

/** "Shruti Kulkarni" for shruti.kulkarni@example.com: the name staff screens list the member under. */
function displayName(email: string): string {
  return (
    NAMES[email] ??
    email
      .split('@')[0]!
      .split('.')
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join(' ')
  );
}

export function memberFor(role: MemberRole, testInfo: TestInfo): { email: string; password: string; name: string } {
  const email = POOLS[poolIndex(testInfo)][role];
  return { email, password: DEMO.member.password, name: displayName(email) };
}
