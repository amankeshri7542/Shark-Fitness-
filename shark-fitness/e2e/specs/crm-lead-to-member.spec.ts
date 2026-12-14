import { expect, test } from '../support/fixtures';
import { STAFF, signInToConsoleAs } from '../support/demo';

/**
 * S06, CRM in the console (docs/phases/S06/PHASE-NOTES.md): a lead from
 * capture to member, the renewal desk's lists and a campaign rehearsal.
 *
 * As the branch manager (lead.manage, lead.assign, broadcast.send; the demo
 * gym holds every module, CRM and messaging included), who signs in without a
 * two-step code, so no spec waits on a 30-second TOTP window. Every lead and
 * campaign is made here with a name, phone and code of its own, so a rerun or
 * a retry never meets one from an earlier attempt, and nothing depends on the
 * time of day: the renewal lists may be empty or not, and either is a pass.
 */

/** Unique per attempt: time plus randomness, so parallel projects and retries never collide. */
function unique(): { tag: string; phone: string } {
  const random = Math.floor(Math.random() * 1_000_000);
  const tag = `${Date.now().toString(36)}${random.toString(36)}`;
  const phone = `9${String(Date.now()).slice(-6)}${String(random % 1000).padStart(3, '0')}`;
  return { tag, phone };
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('a lead moves along the board by keyboard, converts to a member, and the member shows where it came from @admin', async ({ page }) => {
  const { tag, phone } = unique();
  const name = `E2E Lead ${tag}`;
  await signInToConsoleAs(page, STAFF.manager, '/admin/leads');
  await expect(page.getByRole('heading', { level: 1, name: 'Leads' })).toBeVisible();

  // Capture the lead.
  await page.getByRole('button', { name: 'New lead' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'New lead' });
  await sheet.getByLabel('Name', { exact: true }).fill(name);
  await sheet.getByLabel('Phone', { exact: true }).fill(`+91 ${phone}`);
  await sheet.getByLabel('Source', { exact: true }).selectOption('call');
  await sheet.getByRole('button', { name: 'Create lead' }).click();
  await expect(sheet).toHaveCount(0);

  // Find it on the board (the search keeps other runs' leads out of the way).
  await page.getByLabel('Search', { exact: true }).fill(name);
  const card = (stage: RegExp) =>
    page.getByRole('region', { name: stage }).getByRole('link', { name: new RegExp(escape(name)) });
  await expect(card(/^new · \d+$/i)).toBeVisible();

  // Move it with the keyboard "Move to…" menu: new → contacted (Enter opens on the first stage).
  const moveButton = page.getByRole('button', { name: `Move ${name} to another stage` });
  const menu = page.getByRole('menu', { name: `Stages ${name} can move to` });
  await expect(moveButton).toBeEnabled();
  await moveButton.focus();
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitem', { name: 'Contacted', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(page.getByText(`${name} moved to Contacted.`)).toBeVisible();
  await expect(card(/^contacted · \d+$/i)).toBeVisible();

  // contacted → qualified: Arrow Down opens the menu, arrows move, Enter picks.
  await expect(moveButton).toBeEnabled();
  await moveButton.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Qualified', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Nurture', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Qualified', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText(`${name} moved to Qualified.`)).toBeVisible();
  await expect(card(/^qualified · \d+$/i)).toBeVisible();

  // Open the lead and convert it.
  await card(/^qualified · \d+$/i).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const leadId = /\/admin\/leads\/([^/?#]+)/.exec(page.url())?.[1];
  expect(leadId).toBeTruthy();
  await page.getByRole('button', { name: 'Convert to member' }).click();
  const profile = page.getByRole('link', { name: new RegExp(`^Open ${escape(name)}.s profile$`) });
  await expect(profile).toBeVisible();

  // The member exists, and their profile says which lead they came from.
  await profile.click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const memberId = /\/admin\/members\/([^/?#]+)/.exec(page.url())?.[1];
  expect(memberId).toBeTruthy();
  const cameFrom = page.getByRole('region', { name: 'Came from' });
  await expect(cameFrom.getByText(/^A Call lead, captured /)).toBeVisible();
  await expect(cameFrom.getByRole('link', { name: 'Open the lead' })).toBeVisible();

  const member = await page.request.get(`/v1/admin/members/${memberId}`);
  expect(member.status()).toBe(200);
  const body = (await member.json()) as { member: { name: string; origin?: { leadId: string; source: string } | null } };
  expect(body.member.name).toBe(name);
  expect(body.member.origin).toMatchObject({ leadId, source: 'call' });
});

test('the renewal desk opens its 7, 15 and 30 day lists @admin', async ({ page }) => {
  await signInToConsoleAs(page, STAFF.manager, '/admin/renewals');
  await expect(page.getByRole('heading', { level: 1, name: 'Renewals' })).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Renewal lists' });

  for (const days of [7, 15, 30]) {
    const tab = tabs.getByRole('tab', { name: `${days} days`, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    // Whatever today holds: a list of memberships ending, or the empty state for this window.
    await expect(
      page
        .getByRole('table', { name: 'Renewals' })
        .or(page.getByText(`No membership ends in the next ${days} days.`, { exact: true })),
    ).toBeVisible();
    await expect(page.getByText('Could not load the renewal desk. Nothing has changed.')).toHaveCount(0);
  }
});

test('a campaign dry run on the SAMPLE template shows who it would reach and sends nothing @admin', async ({ page }) => {
  const { tag } = unique();
  const name = `E2E rehearsal ${tag}`;
  const code = `e2e-${tag}`;
  await signInToConsoleAs(page, STAFF.manager, '/admin/marketing?tab=campaigns');
  const campaigns = page.getByRole('region', { name: 'Campaigns' });
  const create = campaigns.getByRole('button', { name: 'New campaign' }).first();
  await expect(create).toBeEnabled();
  await create.click();

  const editor = page.getByRole('dialog', { name: 'New campaign' });
  await editor.getByLabel('Name (staff only)', { exact: true }).fill(name);
  await editor.getByLabel('Campaign code', { exact: true }).fill(code);
  await editor.getByRole('radio', { name: 'Leads' }).check();
  await editor.getByLabel('Channel', { exact: true }).selectOption('sms');
  // The seeded SAMPLE SMS template, whatever version it is on.
  const template = editor.getByLabel('Template', { exact: true });
  const sample = await template.locator('option', { hasText: 'sample.trial.offer' }).first().getAttribute('value');
  expect(sample).toBeTruthy();
  await template.selectOption(sample!);
  await editor.getByLabel('Title', { exact: true }).fill('Your free trial');
  await editor.getByRole('button', { name: 'Save draft' }).click();
  await expect(editor).toHaveCount(0);

  // Saving opens the campaign. Rehearse it.
  const drawer = page.getByRole('dialog', { name });
  // The state chip reads "·Draft" (its glyph is hidden from assistive tech).
  const draftChip = drawer.getByText(/^\W*Draft$/);
  await expect(draftChip).toBeVisible();
  await drawer.getByRole('button', { name: 'Dry run' }).click();
  await expect(drawer.getByText(/^Rehearsed: \d+ would get it now\. Nothing was sent\.$/)).toBeVisible();
  await expect(drawer.getByRole('region', { name: 'Who it reaches' }).getByText(/^\d+ of \d+ will get it by /)).toBeVisible();
  await expect(draftChip).toBeVisible();

  // Nothing went: still a draft with no delivery results, and SMS here is the log driver, which reaches nobody.
  const list = (await (await page.request.get('/v1/admin/campaigns')).json()) as {
    items: Array<{ id: string; code: string; state: string; lastDryRunAt: string | null; sentAt: string | null }>;
    channels: Array<{ channel: string; driver: string; delivers: boolean }>;
  };
  const row = list.items.find((item) => item.code === code);
  expect(row).toMatchObject({ state: 'draft', sentAt: null });
  expect(row?.lastDryRunAt).toBeTruthy();
  expect(list.channels.find((c) => c.channel === 'sms')).toMatchObject({ driver: 'log', delivers: false });
  const detail = (await (await page.request.get(`/v1/admin/campaigns/${row!.id}`)).json()) as { campaign: { state: string }; report: unknown };
  expect(detail).toMatchObject({ campaign: { state: 'draft' }, report: null });
});
