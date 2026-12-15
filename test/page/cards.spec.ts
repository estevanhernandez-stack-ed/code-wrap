import { test, expect, type Page } from '@playwright/test';
import { tinyPng } from '../helpers/png.js';

const KEY = 'code-wrap-theme';
const withTheme = (page: Page, theme: 'dark' | 'light') =>
  page.addInitScript(([k, t]) => localStorage.setItem(k, t), [KEY, theme] as const);
const ready = async (page: Page) => {
  await page.locator('#stage .card').waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const shot = (i: number, id: string, prefix = '') => `${prefix}card-${String(i + 1).padStart(2, '0')}-${id}.png`;

test('every card renders and matches its snapshot (dark)', async ({ page }) => {
  test.setTimeout(120_000);
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const count = await page.evaluate(() => (window as any).__report.cards.length);
  expect(count).toBeGreaterThanOrEqual(12);
  await expect(page.locator('#next')).toBeEnabled();
  for (let i = 0; i < count; i++) {
    const card = page.locator('#stage .card');
    const id = await card.getAttribute('data-card');
    await expect(page.locator('#pos')).toHaveText(`${i + 1} / ${count}`);
    await expect(card.locator('.sig')).toContainText(`${String(i + 1).padStart(2, '0')} / ${String(count).padStart(2, '0')}`);
    if (id === 'share') {
      await expect(card.locator('.way-in')).toContainText('npx @626labs/code-wrap');
    }
    await expect(card).toHaveScreenshot(shot(i, id!), { maxDiffPixelRatio: 0.01 });
    if (i < count - 1) await page.click('#next');
  }
});

test('cards 1 and 13 match their light snapshots', async ({ page }) => {
  await withTheme(page, 'light');
  await page.goto('/');
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const ids: string[] = await page.evaluate(() => (window as any).__report.cards.map((c: any) => c.id));
  for (const want of ['year', 'archetype']) {
    const i = ids.indexOf(want);
    expect(i).toBeGreaterThanOrEqual(0);
    while ((await page.locator('#stage .card').getAttribute('data-card')) !== want) await page.click('#next');
    await expect(page.locator('#stage .card')).toHaveScreenshot(shot(i, want, 'light-'), { maxDiffPixelRatio: 0.01 });
  }
});

test('cards the fixture lacks (memory, decisions) render from their data', async ({ page }) => {
  // The fixture has no Sanduhr vault and no decisions export, so those cards are absent; feed invented ones.
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const at = r.cards.findIndex((c: any) => c.id === 'projects');
    r.cards.splice(at, 0, { id: 'memory', act: 'how', narration: '', data: { tokens: 412_000_000, since: '2026-01-04', biggestDay: { day: '2026-01-19', tokens: 9_400_000 } } });
    const at2 = r.cards.findIndex((c: any) => c.id === 'archetype');
    r.cards.splice(at2, 0, { id: 'decisions', act: 'what', narration: '', data: { count: 87, picks: [
      { at: '2026-03-02', title: 'Ship the diagnostic first, the rewrite can wait' },
      { at: '2026-06-11', title: 'Keep the server on loopback only' },
      { at: '2026-09-23', title: 'Cut the cloud sync from v1' }] } });
    await route.fulfill({ json: r });
  });
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  for (const id of ['memory', 'decisions']) {
    while ((await page.locator('#stage .card').getAttribute('data-card')) !== id) await page.click('#next');
    const card = page.locator('#stage .card');
    await expect(card.locator('.hero')).toBeVisible();
    await expect(card).toHaveScreenshot(`extra-${id}.png`, { maxDiffPixelRatio: 0.01 });
  }
});

test('first visit asks dark or light; the pick sticks across a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const pre = page.locator('#preroll');
  await expect(pre).toBeVisible();
  await expect(pre.getByRole('heading', { name: 'Dark mode or light mode?' })).toBeVisible();
  await expect(pre.getByRole('button', { name: 'Dark', exact: true })).toBeFocused();
  await expect(page.locator('#stage .card')).toHaveCount(0);
  await pre.getByRole('button', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(pre).toBeHidden();
  await expect(page.locator('#stage .card')).toBeVisible();
  const count = await page.evaluate(() => (window as any).__report.cards.length);
  await expect(page.locator('#pos')).toHaveText(`1 / ${count}`);
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe('light');

  await page.reload();
  await expect(page.locator('#stage .card')).toBeVisible();
  await expect(pre).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.getByRole('button', { name: 'Theme: switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe('dark');
});

test('the work project name is nowhere in the page', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const report = await page.evaluate(() => JSON.stringify((window as any).__report));
  expect(report).not.toContain('acme-internal');
  const count = await page.evaluate(() => (window as any).__report.cards.length);
  for (let i = 0; i < count; i++) {
    expect(await page.locator('#stage').innerHTML()).not.toContain('acme-internal');
    if (i < count - 1) await page.click('#next');
  }
});

// Project icons: one projects card with a real icon, monograms and the work glyph. The report is rewritten in the
// route so the snapshot depends on invented data alone. The work row also has an icon entry, to prove it is ignored.
const REAL = `data:image/png;base64,${tinyPng(64, [23, 212, 250]).toString('base64')}`;
const WORK_ICON = `data:image/png;base64,${tinyPng(64, [250, 20, 20]).toString('base64')}`;
const withIcons = (page: Page) => page.route('**/wrapped.json', async (route) => {
  const r = await (await route.fetch()).json();
  const card = r.cards.find((c: any) => c.id === 'projects');
  const row = (id: string, name: string, tag: string, hours: number) => ({ project: { id, name, tag }, hours });
  card.data.top = [row('aaa', 'lantern', 'personal', 120), row('bbb', 'Harbor Notes', 'personal', 90),
    row('ccc', 'a work project', 'work', 60), row('ddd', 'quill', 'personal', 41), row('eee', 'Tidepool', 'personal', 12)];
  r.projectIcons = { aaa: REAL, ccc: WORK_ICON };
  await route.fulfill({ json: r });
});
const gotoProjects = async (page: Page, theme: 'dark' | 'light') => {
  await withTheme(page, theme);
  await withIcons(page);
  await page.goto('/');
  await ready(page);
  while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'projects') await page.click('#next');
  return page.locator('#stage .card');
};

for (const theme of ['dark', 'light'] as const) {
  test(`projects card with a real icon, monograms and the work glyph (${theme})`, async ({ page }) => {
    const card = await gotoProjects(page, theme);
    const rows = card.locator('.top li');
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0).locator('img.pmark')).toHaveAttribute('src', REAL);
    await expect(rows.nth(0).locator('img.pmark')).toHaveAttribute('alt', '');
    await expect(rows.nth(1).locator('.pmark.mono')).toHaveText('H');
    await expect(rows.nth(3).locator('.pmark.mono')).toHaveText('Q');
    await expect(rows.nth(2).locator('.pmark.work')).toHaveCount(1);
    // Same slot size on every row, so the names line up.
    const boxes = await rows.locator('.pmark').evaluateAll((els) => els.map((e) => [e.getBoundingClientRect().width, e.getBoundingClientRect().height]));
    expect(new Set(boxes.map((b) => b.join('x'))).size).toBe(1);
    const lefts = await rows.locator('.pname').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(lefts).size).toBe(1);
    await expect(card).toHaveScreenshot(`projects-icons-${theme}.png`, { maxDiffPixelRatio: 0.01 });
  });
}

test('a work project never shows an icon, even when the report has one for its id', async ({ page }) => {
  const card = await gotoProjects(page, 'dark');
  const work = card.locator('.top li', { hasText: 'a work project' });
  await expect(work.locator('img')).toHaveCount(0);
  await expect(work.locator('.pmark.work')).toHaveCount(1);
  expect(await work.innerHTML()).not.toContain('data:image');
});

test('the real fixture page has no data:image src next to the work project', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const count = await page.evaluate(() => (window as any).__report.cards.length);
  for (let i = 0; i < count; i++) {
    const html = await page.locator('#stage').innerHTML();
    if (html.includes('a work project')) expect(html).not.toMatch(/src="data:image/);
    if (i < count - 1) await page.click('#next');
  }
});

test('a report without projectIcons (older file) still renders monograms', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    delete r.projectIcons;
    await route.fulfill({ json: r });
  });
  await page.goto('/');
  await ready(page);
  while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'projects') await page.click('#next');
  await expect(page.locator('#stage .top li .pmark').first()).toBeVisible();
  await expect(page.locator('#stage .top img')).toHaveCount(0);
});

test('masked rows show the adjective letter of the stand-in name, not a column of Ps', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const card = r.cards.find((c: any) => c.id === 'projects');
    ['Project Amber Falcon', 'Project Teal Heron'].forEach((name, i) => { card.data.top[i].project.name = name; });
    await route.fulfill({ json: r });
  });
  await page.goto('/');
  await ready(page);
  while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'projects') await page.click('#next');
  await expect(page.locator('#stage .top li .pmark').nth(0)).toHaveText('A');
  await expect(page.locator('#stage .top li .pmark').nth(1)).toHaveText('T');
});

// Scope label on the year card of a split report. The report is rewritten in the route, so the snapshot
// depends on invented data alone. An all-scope (or older, scope-less) report shows no label.
const withScope = (page: Page, scope: string | null) => page.route('**/wrapped.json', async (route) => {
  const r = await (await route.fetch()).json();
  if (scope === null) delete r.scope; else r.scope = scope;
  await route.fulfill({ json: r });
});

for (const theme of ['dark', 'light'] as const) {
  test(`the year card of a work report carries the Work label (${theme})`, async ({ page }) => {
    await withTheme(page, theme);
    await withScope(page, 'work');
    await page.goto('/');
    await ready(page);
    const card = page.locator('#stage .card');
    await expect(card).toHaveAttribute('data-card', 'year');
    await expect(card.locator('.masthead .scope')).toHaveText('Work');
    await expect(card).toHaveScreenshot(`scope-work-${theme}.png`, { maxDiffPixelRatio: 0.01 });
    await page.click('#next');
    await expect(page.locator('#stage .card .scope')).toHaveCount(0);   // only the year card is labelled
  });
}

test('personal scope says Personal; all and older scope-less reports show no label', async ({ page }) => {
  await withTheme(page, 'dark');
  await withScope(page, 'personal');
  await page.goto('/');
  await ready(page);
  await expect(page.locator('#stage .card .scope')).toHaveText('Personal');
  await page.unroute('**/wrapped.json');
  await withScope(page, 'all');
  await page.reload();
  await ready(page);
  await expect(page.locator('#stage .card .scope')).toHaveCount(0);
  await page.unroute('**/wrapped.json');
  await withScope(page, null);
  await page.reload();
  await ready(page);
  await expect(page.locator('#stage .card .scope')).toHaveCount(0);
});

test('a git-only year leads with lines, commits and days, and the export dialog lists only the sources it read', async ({ page }) => {
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const year = r.cards.find((c: any) => c.id === 'year');
    const share = r.cards.find((c: any) => c.id === 'share');
    Object.assign(year.data, { hours: 0, tokens: 0, prompts: 0, commits: 412, activeDays: 133 });
    Object.assign(share.data, { hours: 0, tokens: 0, commits: 412, activeDays: 133, topAgent: null });
    r.cards = [year, share];
    r.sources = [{ name: 'claude', status: 'not-found', events: 0 }, { name: 'git', status: 'read', since: '2026-01-03', events: 412 }];
    await route.fulfill({ json: r });
  });
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const yearCard = page.locator('#stage .card');
  await expect(yearCard).toContainText('412');
  await expect(yearCard).toContainText('commits');
  await expect(yearCard).toContainText('days with code');
  await expect(yearCard).not.toContainText('hours an agent was running');
  await page.click('#next');
  const shareCard = page.locator('#stage .card');
  await expect(shareCard).toContainText('days with code');
  await expect(shareCard).not.toContainText('tokens');
  await page.click('#export');
  await expect(page.locator('#review-sources')).toHaveText('Read for this report: git since Jan 3.');
});

test('Hide names swaps every project name on screen for an alias, and the pick survives a reload', async ({ page }) => {
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const p = r.cards.find((c: any) => c.id === 'projects');
    p.data.top[0].project.name = 'acme-secret-app';
    r.names = ['acme-secret-app'];
    r.standIns = [];
    r.cards = [p];
    await route.fulfill({ json: r });
  });
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const card = page.locator('#stage .card');
  await expect(card).toContainText('acme-secret-app');
  await page.click('#names');
  await expect(card).not.toContainText('acme-secret-app');
  await expect(page.locator('#names')).toHaveText('Show names');
  await page.reload();
  await ready(page);
  await expect(card).not.toContainText('acme-secret-app');
  await page.click('#names');
  await expect(card).toContainText('acme-secret-app');
});

test('the ships card shows only what happened', async ({ page }) => {
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const s = r.cards.find((c: any) => c.id === 'ships');
    s.data = { commits: 1, prs: 0, tags: 1 };
    r.cards = [s];
    await route.fulfill({ json: r });
  });
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await expect(page.locator('#stage .card .unit')).toHaveText('commit');
  await expect(page.locator('#stage .card .ledger li')).toHaveText(['1release tagged']);
});
