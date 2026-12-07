import { test, expect, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const KEY = 'coding-wrapped-theme';
const withTheme = (page: Page, theme: 'dark' | 'light') =>
  page.addInitScript(([k, t]) => localStorage.setItem(k, t), [KEY, theme] as const);
const ready = async (page: Page) => {
  await page.locator('#stage .card').waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const OUT = 'test-results/narrated-eyeball';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

test('the narrated button shows only when caps report ffmpeg', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await expect(page.locator('#review-narrated')).toBeVisible();
  await expect(page.locator('#review-narrated')).toHaveText('Narrated video (ffmpeg)');
  await page.click('#review-cancel');

  await page.route('**/api/caps', (route) => route.fulfill({ json: { ffmpeg: false } }));
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await expect(page.locator('#review-narrated')).toBeHidden();
  await expect(page.locator('#review-video')).toBeVisible();
});

test('narrated export posts the reviewed zip and downloads an mp4 of the right length', async ({ page }) => {
  test.skip(!hasFfmpeg, 'ffmpeg not on PATH');
  test.setTimeout(180_000);
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const ids: string[] = await page.evaluate(() => (window as any).__report.cards.map((c: any) => c.id));
  const posted = page.waitForRequest((r) => r.url().endsWith('/api/video'));
  await page.click('#export');
  const got = page.waitForEvent('download', { timeout: 150_000 });
  await page.click('#review-narrated');
  await expect(page.locator('#status')).toHaveText('Rendering narrated video.');
  await expect(page.locator('#export')).toBeDisabled();
  const req = await posted;
  expect(req.method()).toBe('POST');
  const sent = await req.allHeaders();   // Origin is added by the network stack, so only allHeaders sees it
  expect(sent['content-type']).toBe('application/zip');
  expect(sent['origin']).toBe('http://127.0.0.1:4789');
  // The zip's entries are checked by the server (NN-<cardId>.png, 1080x1920, ids from the report); a 200 and the duration prove them.
  const dl = await got;
  expect(dl.suggestedFilename()).toBe('coding-wrapped-2026-narrated.mp4');
  mkdirSync(OUT, { recursive: true });
  const file = `${OUT}/narrated.mp4`;
  await dl.saveAs(file);
  await expect(page.locator('#export')).toBeEnabled({ timeout: 10_000 });
  await expect(page.locator('#status')).toHaveText('');
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]).toString());
  const dur = Number(info.format.duration);
  console.log('narrated video duration', dur, 'cards', ids.length, JSON.stringify(info.streams));
  expect(info.streams.find((s: any) => s.codec_type === 'video')).toMatchObject({ width: 1080, height: 1920 });
  expect(Math.abs(dur - ids.length * 2)).toBeLessThan(1);   // silent: no key in the test server's env
  for (const t of [0.15, 3.0])
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', `${OUT}/frame-${t.toFixed(2)}.png`]);
});

test('a server failure shows its plain message and frees Export', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/api/video', (route) => route.fulfill({ status: 500, contentType: 'text/plain', body: 'narration failed: HTTP 401' }));
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await page.click('#review-narrated');
  await expect(page.locator('#status')).toHaveText('narration failed: HTTP 401', { timeout: 60_000 });
  await expect(page.locator('#export')).toBeDisabled();
  await expect(page.locator('#export')).toBeEnabled({ timeout: 10_000 });
  await expect(page.locator('#status')).toHaveText('');
});

test('an unrecognized server reply gets the generic line', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.route('**/api/video', (route) => route.fulfill({ status: 403, contentType: 'text/plain', body: 'forbidden' }));
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  await page.click('#review-narrated');
  await expect(page.locator('#status')).toHaveText('Video export failed.', { timeout: 60_000 });
  await expect(page.locator('#export')).toBeEnabled({ timeout: 10_000 });
});
