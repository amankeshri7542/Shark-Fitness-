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
    // Haptics changes this member's branch anti-passback window: a branch no
    // other check-in spec uses (Bengaluru HSR; the second pool: Indiranagar).
    preferences: 'rahul.mehta@example.com',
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
    spare: 'aisha.khan@example.com',
  },
  {
    payments: 'trisha.dutta@example.com',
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
    notifications: 'neha.sinha@example.com',
    reducedMotion: 'priya.iyer@example.com',
    deskMessages: 'omkar.deshpande@example.com',
    community: 'gaurav.thakur@example.com',
    signOut: 'anjali.prasad@example.com',
    spare: 'ritika.chandra@example.com',
  },
] as const;

export type MemberRole = keyof (typeof POOLS)[0];

/** Projects that run the same specs side by side take different pools. */
const SECOND_POOL = new Set(['iphone13', 'tablet-768']);

export function memberFor(role: MemberRole, testInfo: TestInfo): { email: string; password: string } {
  const pool = POOLS[SECOND_POOL.has(testInfo.project.name) ? 1 : 0];
  return { email: pool[role], password: DEMO.member.password };
}
