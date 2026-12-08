import { test, expect, type Page, type Download } from '@playwright/test';
import { unzipSync } from 'fflate';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tinyPng } from '../helpers/png.js';

const KEY = 'coding-wrapped-theme';
const withTheme = (page: Page, theme: 'dark' | 'light') =>
  page.addInitScript(([k, t]) => localStorage.setItem(k, t), [KEY, theme] as const);
const ready = async (page: Page) => {
  await page.locator('#stage .card').waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const preview = (page: Page, id: string) => page.evaluate((i) => (window as any).__exportPreview(i) as string, id);
const dims = (png: Uint8Array) => {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  return [v.getUint32(16), v.getUint32(20)];
};
const bytes = async (dl: Download) => new Uint8Array(readFileSync((await dl.path())!));
const EYEBALL = 'test-results/export-eyeball';

const REAL = `data:image/png;base64,${tinyPng(64, [23, 212, 250]).toString('base64')}`;
const withExtras = (page: Page) => page.route('**/wrapped.json', async (route) => {
  const r = await (await route.fetch()).json();
  const card = r.cards.find((c: any) => c.id === 'projects');
  const row = (id: string, name: string, tag: string, hours: number) => ({ project: { id, name, tag }, hours });
  card.data.top = [row('aaa', 'lantern', 'personal', 120), row('bbb', 'Harbor Notes', 'personal', 90),
    row('ccc', 'a work project', 'work', 60), row('ddd', 'Project Amber Falcon', 'personal', 41)];
  r.names = ['lantern', 'Harbor Notes', 'Project Amber Falcon'];
  r.standIns = ['Project Amber Falcon'];
  r.projectIcons = { aaa: REAL };
  const at = r.cards.findIndex((c: any) => c.id === 'archetype');
  r.cards.splice(at, 0, { id: 'decisions', act: 'what', narration: '', data: { count: 87, picks: [
    { at: '2026-03-02', title: 'Original pick shown on screen' }] } });
  r.decisionTitles = ['Keep the server on loopback only', 'Mind the <b>markup</b> & "quotes"'];
  await route.fulfill({ json: r });
});

test('exports hide project names unless revealed', async ({ page }) => {
  await withTheme(page, 'dark');   // skip the first-visit theme question
  await page.goto('/');
  await page.click('#export');
  await expect(page.locator('#review')).toBeVisible();
  const boxes = page.locator('#review-names input[type=checkbox]');
  expect(await boxes.count()).toBeGreaterThan(0);
  for (const b of await boxes.all()) await expect(b).not.toBeChecked();
  const html = await page.evaluate(() => (window as any).__exportPreview('projects'));
  expect(html).toContain('Project A');
  expect(html).not.toContain('lighthouse');
  await page.locator('#review-names input[type=checkbox]').first().check();
  const revealed = await page.evaluate(() => (window as any).__exportPreview('projects'));
  expect(revealed).not.toContain('Project A');
});

test('Show all names reveals every listed name in one tick, unticks back to hidden, and starts off each time', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const all = page.locator('#review-all');
  await expect(all).toBeVisible();
  await expect(all).not.toBeChecked();
  const names = page.locator('#review-names input[type=checkbox]');
  await all.check();
  for (const b of await names.all()) await expect(b).toBeChecked();
  expect(await preview(page, 'projects')).not.toMatch(/Project [A-Z]/);
  await names.first().uncheck();
  await expect(all).not.toBeChecked();      // no longer every name
  await names.first().check();
  await expect(all).toBeChecked();
  await all.uncheck();
  for (const b of await names.all()) await expect(b).not.toBeChecked();
  expect(await preview(page, 'projects')).toContain('Project A');
  await page.click('#review-cancel');
  await page.click('#export');
  await expect(all).not.toBeChecked();
});

test('export all downloads a zip with one PNG per card, each 1080x1920', async ({ page }) => {
  test.setTimeout(120_000);
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const ids: string[] = await page.evaluate(() => (window as any).__report.cards.map((c: any) => c.id));
  await page.click('#export');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-all')]);
  expect(dl.suggestedFilename()).toBe('coding-wrapped-2026-cards.zip');
  const files = unzipSync(await bytes(dl));
  expect(Object.keys(files)).toEqual(ids.map((id, i) => `${String(i + 1).padStart(2, '0')}-${id}.png`));
  for (const png of Object.values(files)) expect(dims(png)).toEqual([1080, 1920]);
  await expect(page.locator('#review')).toBeHidden();
  await expect(page.locator('#export')).toBeEnabled();
});

test('the review lists real names only; stand-ins pass through, and an empty list says so', async ({ page }) => {
  await withTheme(page, 'dark');
  await withExtras(page);
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const labels = page.locator('#review ul li');
  await expect(labels).toHaveText(['lantern', 'Harbor Notes']);
  await expect(page.locator('#review-none')).toBeHidden();
  const html = await preview(page, 'projects');
  expect(html).toContain('Project Amber Falcon');
  expect(html).toContain('Project A<');
  expect(html).toContain('Project B<');
  expect(html).not.toContain('lantern');
  expect(html).not.toContain('Harbor Notes');
  expect(html).toContain('a work project');
  await page.click('#review-cancel');
  await expect(page.locator('#review')).toBeHidden();

  await page.unroute('**/wrapped.json');
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    r.names = ['Project Amber Falcon'];
    r.standIns = ['Project Amber Falcon'];
    await route.fulfill({ json: r });
  });
  await page.reload();
  await ready(page);
  await page.click('#export');
  await expect(page.locator('#review-none')).toHaveText('No project names to hide.');
  await expect(page.locator('#review ul li')).toHaveCount(0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-all')]);
  expect(dl.suggestedFilename()).toBe('coding-wrapped-2026-cards.zip');
});

test('a real icon is exported only when its project name is revealed', async ({ page }) => {
  await withTheme(page, 'dark');
  await withExtras(page);
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const hidden = await preview(page, 'projects');
  expect(hidden).not.toContain('data:image');
  expect(hidden).toMatch(/<span class="pmark mono" aria-hidden="true">A<\/span>/);
  await page.locator('#review ul li', { hasText: 'Harbor Notes' }).locator('input').check();
  expect(await preview(page, 'projects')).not.toContain('data:image');
  await page.locator('#review ul li', { hasText: 'lantern' }).locator('input').check();
  const shown = await preview(page, 'projects');
  expect(shown).toContain(`src="${REAL}"`);
  expect(shown).toContain('lantern');
  await page.locator('#review ul li', { hasText: 'lantern' }).locator('input').uncheck();
  expect(await preview(page, 'projects')).not.toContain('data:image');
});

test('the decision pick defaults to None, applies to exports only, and is escaped', async ({ page }) => {
  await withTheme(page, 'dark');
  await withExtras(page);
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const radios = page.locator('#review input[type=radio]');
  await expect(page.locator('#review-decisions legend')).toHaveText('Pick a decision to show');
  await expect(radios).toHaveCount(3);
  await expect(radios.nth(0)).toBeChecked();
  await expect(page.locator('#review-decisions label').nth(0)).toHaveText('None');
  expect(await preview(page, 'decisions')).not.toContain('class="picks"');
  await radios.nth(2).check();
  const html = await preview(page, 'decisions');
  expect(html).toContain('Mind the &lt;b&gt;markup&lt;/b&gt; &amp; "quotes"');
  expect(html).not.toContain('<b>markup</b>');
  expect(html).not.toContain('Original pick shown on screen');
  const kept = await page.evaluate(() => (window as any).__report.cards.find((c: any) => c.id === 'decisions').data.picks.length);
  expect(kept).toBe(1);
  await page.click('#review-cancel');
  while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'decisions') await page.click('#next');
  await expect(page.locator('#stage .card')).toContainText('Original pick shown on screen');
});

test('the decision section is omitted without titles', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await page.click('#export');
  await expect(page.locator('#review-decisions')).toBeHidden();
});

test('Export this card downloads the card on screen', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await page.click('#next');
  await page.click('#next');
  const id = await page.locator('#stage .card').getAttribute('data-card');
  await page.click('#export');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-card')]);
  expect(dl.suggestedFilename()).toBe(`coding-wrapped-2026-03-${id}.png`);
  expect(dims(await bytes(dl))).toEqual([1080, 1920]);
  await expect(page.locator('#review')).toBeHidden();
});

for (const theme of ['dark', 'light'] as const) {
  test(`exports render in the current theme (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await withTheme(page, theme);
    await page.goto('/');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'projects') await page.click('#next');
    await page.click('#export');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-card')]);
    // The off-screen card the export rendered resolved its theme from an ancestor [data-theme], not from a default.
    expect(await page.evaluate(() => (window as any).__lastExportTheme)).toBe(theme);
    const png = await bytes(dl);
    expect(dims(png)).toEqual([1080, 1920]);
    mkdirSync(EYEBALL, { recursive: true });
    writeFileSync(`${EYEBALL}/${theme}-projects.png`, png);
    // A non-trivial render: far larger than a blank 1080x1920 fill would compress to.
    expect(png.length).toBeGreaterThan(20_000);
  });
}

test('Export this card exports the card that was on screen when Export was pressed, even after arrows', async ({ page }) => {
  await withTheme(page, 'dark');
  await withExtras(page);
  await page.goto('/');
  await ready(page);
  while ((await page.locator('#stage .card').getAttribute('data-card')) !== 'decisions') await page.click('#next');
  const ids: string[] = await page.evaluate(() => (window as any).__report.cards.map((c: any) => c.id));
  const at = ids.indexOf('decisions');
  await page.click('#export');
  // Arrow keys move the decision radio group; they must not move the player behind the dialog.
  await page.locator('#review input[type=radio]').first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#stage .card')).toHaveAttribute('data-card', 'decisions');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#review-export-card')]);
  expect(dl.suggestedFilename()).toBe(`coding-wrapped-2026-${String(at + 1).padStart(2, '0')}-decisions.png`);
});

test('a real name shaped like a pseudonym is listed and exported as an alias', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const card = r.cards.find((c: any) => c.id === 'projects');
    card.data.top[0].project.name = 'Project Phoenix Rising';
    r.names = ['Project Phoenix Rising', 'Project Amber Falcon'];
    r.standIns = ['Project Amber Falcon'];
    await route.fulfill({ json: r });
  });
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await expect(page.locator('#review ul li')).toHaveText(['Project Phoenix Rising']);
  const html = await preview(page, 'projects');
  expect(html).not.toContain('Phoenix');
  expect(html).toContain('Project A<');
  await page.locator('#review ul li input').check();
  expect(await preview(page, 'projects')).toContain('Project Phoenix Rising');
});

test('a work report with an unmasked work name lists it and hides it by default', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const card = r.cards.find((c: any) => c.id === 'projects');
    card.data.top = [{ project: { id: 'wk1', name: 'Quarry Ledger', tag: 'work' }, hours: 90 },
      { project: { id: 'wk2', name: 'a work project', tag: 'work' }, hours: 40 }];
    r.scope = 'work';
    r.names = ['Quarry Ledger'];
    r.standIns = [];
    await route.fulfill({ json: r });
  });
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await expect(page.locator('#review ul li')).toHaveText(['Quarry Ledger']);
  await expect(page.locator('#review-names input[type=checkbox]')).not.toBeChecked();
  const hidden = await preview(page, 'projects');
  expect(hidden).toContain('Project A<');
  expect(hidden).not.toContain('Quarry Ledger');
  expect(hidden).toContain('a work project');
  await page.locator('#review-names input[type=checkbox]').check();
  expect(await preview(page, 'projects')).toContain('Quarry Ledger');
});
