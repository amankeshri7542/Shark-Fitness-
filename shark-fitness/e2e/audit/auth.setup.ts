import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { test } from '../support/fixtures';
import { API_ROOT } from '../support/paths';
import { signInToConsole, signInToMemberApp } from '../support/demo';
import { IDS_FILE, MEMBER_STATE, OWNER_STATE, type Ids } from './lib/session';
import { writeData } from './lib/out';
import { ALL_ROUTES, AUDIT_THEMES, SCREENSHOT_VIEWPORTS } from './routes';

/**
 * Signs the demo owner (with two-step sign-in) and the demo member in once and
 * saves both browser states, so the audit walks hundreds of screens without
 * signing in hundreds of times. Then finds a real record for every `:name`
 * placeholder in routes.ts from the seeded data.
 */

test('owner signs in to the console', async ({ page, baseURL }) => {
  await signInToConsole(page);
  // The audit reads console screens for hours and does nothing a person does
  // to keep a session alive. This run's temporary gym gets the longest idle
  // timeout a gym can choose (4 hours); with the default 30 minutes the saved
  // session would end part-way and the rest of the console would be measured
  // as the sign-in screen (lib/session.ts refuses that, route by route).
  const csrf = await page.evaluate(() => sessionStorage.getItem('shark.admin.csrf') ?? '');
  const longer = await page.request.patch('/v1/admin/security/settings', {
    data: { staffIdleTimeoutMinutes: 240 },
    headers: { 'x-csrf-token': csrf, origin: baseURL! },
  });
  expect(longer.status(), await longer.text()).toBe(200);
  mkdirSync(dirname(OWNER_STATE), { recursive: true });
  await page.context().storageState({ path: OWNER_STATE });
});

test('member signs in to the app', async ({ page }) => {
  await signInToMemberApp(page);
  await page.context().storageState({ path: MEMBER_STATE });
});

test('resolve record ids for detail routes', async ({ browser }) => {
  const ids: Ids = {};
  const owner = await browser.newContext({ storageState: OWNER_STATE, baseURL: process.env.SHARK_E2E_BASE_URL });
  const member = await browser.newContext({ storageState: MEMBER_STATE, baseURL: process.env.SHARK_E2E_BASE_URL });
  const get = async <T>(context: typeof owner, path: string): Promise<T> => {
    const response = await context.request.get(`/v1${path}`);
    expect(response.status(), `GET ${path}`).toBe(200);
    return (await response.json()) as T;
  };

  type Items = { items: Array<{ id: string; name?: string; stage?: string; role?: string }> };
  // A lead with a trial booked: the detail screen with the most to show.
  const leads = await get<Items>(owner, '/admin/leads');
  ids.lead = (leads.items.find((l) => l.stage === 'trial_booked') ?? leads.items[0])!.id;
  // Aman, the demo member: the richest Member 360.
  const members = await get<Items>(owner, '/admin/members?q=Aman');
  ids.member = members.items[0]!.id;
  const programs = await get<Items>(owner, '/admin/training/programs');
  ids.program = programs.items[0]!.id;
  const staff = await get<Items>(owner, '/admin/staff');
  ids.staff = (staff.items.find((s) => s.role === 'trainer') ?? staff.items[0])!.id;

  // Today's session when there is one. On a rest day (the seed's programme
  // rests on some weekdays, in the gym's time zone) the plan lists no lifts,
  // so the exercise is then taken from the member's current week below.
  const plan = JSON.stringify(await get<unknown>(member, '/member/training/plan'));
  const todaysExercise = /"(exr_[a-z0-9_]+)"/.exec(plan)?.[1];
  const engagement = JSON.stringify(await get<unknown>(member, '/member/engagement'));
  ids.challenge = /"(chl_[a-z0-9_]+)"/.exec(engagement)![1]!;
  const messages = await get<Items>(member, '/member/messages');
  ids.conversation = messages.items[0]!.id;

  // The member's latest finished session. There is no list endpoint for it, so
  // it is read from this run's temporary database (never apps/api/data).
  type Database = { prepare: (sql: string) => { get: (...p: unknown[]) => unknown }; close: () => void };
  const open = createRequire(resolve(API_ROOT, 'package.json'))('better-sqlite3') as new (path: string, options: { readonly: boolean }) => Database;
  const db = new open(process.env.SHARK_E2E_DATABASE!, { readonly: true });
  try {
    const row = db
      .prepare(
        `select w.client_id as id from workouts w join members m on m.id = w.member_id join users u on u.id = m.user_id
         where u.email = ? and w.state = 'completed' order by w.finished_at desc limit 1`,
      )
      .get('aman@sharkfitness.in') as { id: string } | undefined;
    ids.workout = row!.id;
    const exercise =
      todaysExercise ??
      (
        db
          .prepare(
            `select pi.exercise_id as id from program_items pi
             join program_days pd on pd.id = pi.program_day_id
             join assignments a on a.program_id = pd.program_id and a.current_week = pd.week and a.state = 'active'
             join members m on m.id = a.member_id join users u on u.id = m.user_id
             where u.email = ? order by pd.day_index, pi.order_index limit 1`,
          )
          .get('aman@sharkfitness.in') as { id: string } | undefined
      )?.id;
    expect(exercise, 'an exercise in the demo member’s current week').toBeTruthy();
    ids.exercise = exercise!;
  } finally {
    db.close();
  }

  writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  // The catalogue and the scope of this run, for report.mjs (which is plain Node and cannot import routes.ts).
  writeData('routes', {
    scope: { viewports: SCREENSHOT_VIEWPORTS.map((v) => v.name), themes: AUDIT_THEMES },
    routes: ALL_ROUTES.map((route) => ({ app: route.app, slug: route.slug, path: route.path, title: route.title, screen: route.screen, key: Boolean(route.key), public: Boolean(route.public) })),
  });
  await owner.close();
  await member.close();
});
