import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { DashboardConfig } from '../../../../packages/dashboards/src/schema';
import { installApiMocks } from './infoPopupHelpers';

const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const COPY_ID = '55555555-5555-4555-8555-555555555555';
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
  const state = {
    saved: myPage('First layout'), reads: 0, puts: [] as string[], posts: 0, deleted: false, hold: null as Promise<void> | null,
  };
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
      if (request.method() === 'PUT') state.puts.push(path);
      // Gone by its id and by its page name, until a new copy is made.
      const bySlug = path.includes('/by-slug/') && state.saved.id === PAGE_ID;
      if (state.deleted && request.method() !== 'POST' && (path.includes(PAGE_ID) || bySlug)) {
        await route.fulfill({
          status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }),
        });
        return;
      }
      if (request.method() === 'POST') {
        state.posts += 1;
        const body = request.postDataJSON() as { name: string; config: DashboardConfig };
        state.saved = { ...body.config, id: COPY_ID, name: body.name, ownerId: OWNER_ID };
      } else if (request.method() === 'PUT') {
        const body = request.postDataJSON() as { name: string; config: DashboardConfig };
        state.saved = { ...state.saved, name: body.name, widgets: body.config.widgets };
      } else {
        state.reads += 1;
        if (state.hold) await state.hold;
      }
      const list = path === '/v1/dashboards' && request.method() === 'GET';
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

test('a layout with a gap follows the newer one until the user moves a card', async ({ context }) => {
  const { state, open } = dashboardServer();
  const withGap = (title: string) => {
    const page = myPage(title);
    const [top] = page.widgets;
    // The editor closes the empty rows between the two cards as it opens.
    page.widgets.push({ ...top!, id: '66666666-6666-4666-8666-666666666666', title: 'Lower card', layout: { x: 0, y: 6, w: 4, h: 2 } });
    return page;
  };
  state.saved = withGap('First layout');
  const page = await open(context, { withoutMessages: true });
  await page.goto(PATH);
  await expect(card(page, 'First layout')).toBeVisible();

  state.saved = withGap('Second layout');
  let release = () => {};
  state.hold = new Promise((resolve) => { release = resolve; });
  await page.goto(`${PATH}?edit=1`);
  const lower = page.locator('[data-widget-id="66666666-6666-4666-8666-666666666666"]');
  await expect(lower).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);
  release();
  await expect(card(page, 'Second layout')).toBeVisible();
  await expect(page.getByText('The saved layout changed while you were editing.')).toHaveCount(0);
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);

  const grip = await lower.getByRole('button', { name: 'Drag to move' }).boundingBox();
  await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip!.x + 260, grip!.y + grip!.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
});

test('edits to a dashboard deleted elsewhere stay open and save as a new copy', async ({ context }) => {
  const { state, open } = dashboardServer();
  const page = await open(context);
  await page.goto(`${PATH}?dashboardId=${PAGE_ID}`);
  await expect(card(page, 'First layout')).toBeVisible();
  await page.getByRole('button', { name: 'Edit dashboard' }).click();
  await retitle(page, 'My edit');

  state.deleted = true;
  const other = await open(context);
  await other.goto('/');
  await other.evaluate(() => new BroadcastChannel('riviamigo-dashboards').postMessage({ userId: 'e2e-user' }));
  await expect(page.getByText('This dashboard was deleted while you were editing.')).toBeVisible({ timeout: 15_000 });
  await expect(card(page, 'My edit')).toBeVisible();
  await page.getByRole('button', { name: 'Save dashboard changes' }).click();
  await expect(page).toHaveURL(new RegExp(`dashboardId=${COPY_ID}`));
  await expect(card(page, 'My edit')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit dashboard' })).toBeVisible();
  expect(state.posts).toBe(1);
  expect(state.puts).toEqual([`/v1/dashboards/${PAGE_ID}`]);
});

test('an edit link waits for the page\'s own dashboard instead of editing the bundled default', async ({ context }) => {
  const { state, open } = dashboardServer();
  state.saved = { ...myPage('My battery card'), slug: 'battery', name: 'Battery' };
  let release = () => {};
  state.hold = new Promise((resolve) => { release = resolve; });
  const page = await open(context);
  await page.goto('/d/battery?edit=1');
  await expect(page.locator('[data-widget-id]').first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole('button', { name: 'Edit widget settings' })).toHaveCount(0);
  release();
  await expect(card(page, 'My battery card')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit widget settings' })).toHaveCount(1);
});
