import { test, expect, type Page } from '@playwright/test';

const KEY = 'coding-wrapped-theme';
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
      await expect(card.locator('.sources')).toContainText('Claude Code since Jan 2');
      await expect(card.locator('.sources')).not.toContainText('claude:');
      await expect(card.locator('.sources')).not.toContainText('2026-');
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
