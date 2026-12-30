import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { DashboardConfig } from '../../../../packages/dashboards/src/schema';
import { installApiMocks } from './infoPopupHelpers';

const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const PATH = '/d/my-page';

function myPage(title: string): DashboardConfig {
  return {
    schemaVersion: 2,
    id: PAGE_ID,
    slug: 'my-page',
    name: 'My page',
    isDefault: false,
    isLocked: false,
    ownerId: OWNER_ID,
    controls: { dateRange: true },
    widgets: [{
      id: '33333333-3333-4333-8333-333333333333',
      componentType: 'sensor',
      definitionId: 'total_miles',
      title,
      layout: { x: 0, y: 0, w: 4, h: 2 },
      options: {},
    }],
  };
}

/** One saved dashboard that every tab of the test reads and writes. */
function dashboardServer() {
  const state = { saved: myPage('First layout'), reads: 0, puts: [] as string[], hold: null as Promise<void> | null };
  async function open(context: BrowserContext, options: { withoutMessages?: boolean } = {}) {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    if (options.withoutMessages) {
      await page.addInitScript(() => { Reflect.deleteProperty(window, 'BroadcastChannel'); });
    }
    await installApiMocks(page, 'dark');
    await page.route(/\/v1\/dashboards(\/|$|\?)/, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'PUT') {
        state.puts.push(path);
        const body = request.postDataJSON() as { name: string; config: DashboardConfig };
        state.saved = { ...state.saved, name: body.name, widgets: body.config.widgets };
      } else {
        state.reads += 1;
        if (state.hold) await state.hold;
      }
      const list = path === '/v1/dashboards';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list ? [state.saved] : state.saved) });
    });
    return page;
  }
  return { state, open };
}

async function retitle(page: Page, title: string) {
  await page.getByRole('button', { name: 'Edit widget settings' }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
}

const card = (page: Page, title: string) => page.locator('[data-widget-id]').getByText(title, { exact: true });

test('a layout saved in one tab reaches the others, open, refreshed, or new', async ({ context }) => {
  const { state, open } = dashboardServer();
  const saving = await open(context);
  const listening = await open(context);
  const older = await open(context, { withoutMessages: true });
  for (const page of [saving, listening, older]) {
    await page.goto(PATH);
    await expect(card(page, 'First layout')).toBeVisible();
  }

  await saving.getByRole('button', { name: 'Edit dashboard' }).click();
  await retitle(saving, 'Second layout');
  await saving.getByRole('button', { name: 'Save dashboard changes' }).click();
  await expect(card(saving, 'Second layout')).toBeVisible();

  await expect(card(listening, 'Second layout')).toBeVisible();
  // A tab that heard nothing writes its older copy as it unloads.
  await expect(card(older, 'First layout')).toBeVisible();
  await older.reload();
  await expect(card(older, 'Second layout')).toBeVisible();

  const fresh = await open(context);
  await fresh.goto(PATH);
  await expect(card(fresh, 'Second layout')).toBeVisible();

  // Every tab settles instead of asking each other to refetch again.
  const reads = state.reads;
  await fresh.waitForTimeout(1_000);
  expect(state.reads).toBe(reads);
});

test('an edit link opened on an old stored copy edits the newer layout, and never drops edits', async ({ context }) => {
  const { state, open } = dashboardServer();
  const page = await open(context, { withoutMessages: true });
  await page.goto(PATH);
  await expect(card(page, 'First layout')).toBeVisible();

  // Saved elsewhere, and slow to arrive.
  state.saved = myPage('Second layout');
  let release = () => {};
  state.hold = new Promise((resolve) => { release = resolve; });
  await page.goto(`${PATH}?edit=1`);
  await expect(card(page, 'First layout')).toBeVisible();
  release();
  await expect(card(page, 'Second layout')).toBeVisible();
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);

  state.saved = myPage('Third layout');
  state.hold = new Promise((resolve) => { release = resolve; });
  await page.reload();
  await retitle(page, 'My edit');
  release();
  await expect(page.getByText('The saved layout changed while you were editing.')).toBeVisible();
  await expect(card(page, 'My edit')).toBeVisible();
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/layout-changed-desktop.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('The saved layout changed while you were editing.')).toBeVisible();
  // The editor slides to the bottom of the screen first.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/layout-changed-phone.png` });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole('button', { name: 'Discard dashboard changes' }).click();
  await expect(card(page, 'Third layout')).toBeVisible();
});

test('Import from YAML opens the file as a draft and saves it to this page', async ({ context }) => {
  const { state, open } = dashboardServer();
  const page = await open(context);
  await page.goto(`${PATH}?dashboardId=${PAGE_ID}`);
  await expect(card(page, 'First layout')).toBeVisible();

  const file = {
    name: 'other.yaml',
    mimeType: 'text/yaml',
    buffer: Buffer.from([
      'schemaVersion: 2',
      'slug: other-page',
      'name: Another page',
      'controls:',
      '  dateRange: true',
      'widgets:',
      '  - id: 44444444-4444-4444-8444-444444444444',
      '    componentType: sensor',
      '    definitionId: total_miles',
      '    title: Imported layout',
      '    layout: { x: 4, y: 0, w: 4, h: 2 }',
      '    options: {}',
    ].join('\n')),
  };
  const input = page.getByLabel('Import from YAML');
  await input.setInputFiles(file);
  await expect(card(page, 'Imported layout')).toBeVisible();
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`dashboardId=${PAGE_ID}`));
  expect(state.puts).toEqual([]);

  await page.getByRole('button', { name: 'Discard dashboard changes' }).click();
  await expect(card(page, 'First layout')).toBeVisible();

  await input.setInputFiles(file);
  await expect(card(page, 'Imported layout')).toBeVisible();
  await page.getByRole('button', { name: 'Save dashboard changes' }).click();
  await expect(input).toBeAttached();
  await expect(card(page, 'Imported layout')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My page' })).toBeVisible();
  expect(state.puts).toEqual([`/v1/dashboards/${PAGE_ID}`]);
});
