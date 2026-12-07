import { test, expect, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const KEY = 'coding-wrapped-theme';
const withTheme = (page: Page, theme: 'dark' | 'light') =>
  page.addInitScript(([k, t]) => localStorage.setItem(k, t), [KEY, theme] as const);
const ready = async (page: Page) => {
  await page.locator('#stage .card').waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const OUT = 'test-results/video-eyeball';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/** Record in the page and hand back size, duration and the first-frame pixel, read through a <video>. */
const record = (page: Page) => page.evaluate(async () => {
  const { blob, ext } = await (window as any).__recordVideo();
  const v = document.createElement('video');
  v.src = URL.createObjectURL(blob); v.muted = true;
  await new Promise((ok) => { v.onloadedmetadata = ok; v.onerror = ok; });
  if (v.duration === Infinity) { v.currentTime = 1e9; await new Promise((ok) => { v.ontimeupdate = ok; }); }
  return { ext, w: v.videoWidth, h: v.videoHeight, d: v.duration, cards: (window as any).__report.cards.length };
});

test('records a vertical video of every card', async ({ page }) => {
  test.setTimeout(120_000);
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const info = await record(page);
  console.log('video path', info.ext, 'duration', info.d);
  expect(info.w).toBe(1080);
  expect(info.h).toBe(1920);
  expect(Math.abs(info.d - info.cards * 2)).toBeLessThan(1);
});

for (const theme of ['dark', 'light'] as const) {
  test(`the entrance starts from the ${theme} page background`, async ({ page }) => {
    test.setTimeout(120_000);
    await withTheme(page, theme);
    await page.goto('/');
    await ready(page);
    const r = await page.evaluate(async () => {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim();
      const probe = document.createElement('canvas'); probe.width = probe.height = 1;
      const pc = probe.getContext('2d')!; pc.fillStyle = bg; pc.fillRect(0, 0, 1, 1);
      const want = Array.from(pc.getImageData(0, 0, 1, 1).data.slice(0, 3));
      const { blob, ext } = await (window as any).__recordVideo();
      const v = document.createElement('video');
      v.src = URL.createObjectURL(blob); v.muted = true;
      await new Promise((ok) => { v.onloadeddata = ok; v.onerror = ok; });
      v.currentTime = 0.05;
      await new Promise((ok) => { v.onseeked = ok; });
      const c = document.createElement('canvas'); c.width = 1080; c.height = 1920;
      const ctx = c.getContext('2d')!; ctx.drawImage(v, 0, 0);
      // Top-left corner: card is still sliding in and mostly transparent here, so it reads as background.
      const got = Array.from(ctx.getImageData(4, 4, 1, 1).data.slice(0, 3));
      return { want, got, ext };
    });
    for (let k = 0; k < 3; k++) expect(Math.abs(r.got[k] - r.want[k])).toBeLessThan(40);
  });
}

test('the review offers an optional audio file for the video', async ({ page }) => {
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const input = page.locator('#review-music');
  await expect(input).toHaveAttribute('type', 'file');
  await expect(input).toHaveAttribute('accept', 'audio/*');
  await expect(page.locator('#review-video')).toBeEnabled();
});

test('Export video downloads a file, keeps names hidden, and frees the button', async ({ page }) => {
  test.skip(!hasFfmpeg, 'ffmpeg not on PATH');
  test.setTimeout(120_000);
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  await page.click('#export');
  const got = page.waitForEvent('download', { timeout: 100_000 });
  await page.click('#review-video');
  await expect(page.locator('#export')).toBeDisabled();
  await expect(page.locator('#status')).toHaveText(/^(Rendering video, about \d+ seconds\.|Recording, about \d+ seconds\. Keep this tab in front\.)$/);
  const dl = await got;
  const name = dl.suggestedFilename();
  expect(name).toMatch(/^coding-wrapped-2026\.(mp4|webm)$/);
  mkdirSync(OUT, { recursive: true });
  const file = `${OUT}/${name}`;
  await dl.saveAs(file);
  await expect(page.locator('#export')).toBeEnabled({ timeout: 10_000 });
  await expect(page.locator('#status')).toHaveText('');
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
  const cards = await page.evaluate(() => (window as any).__report.cards.length);
  console.log('video file', name, 'duration', dur, 'cards', cards);
  expect(Math.abs(dur - cards * 2)).toBeLessThan(1);
  for (const t of [0.15, 1.0, 2.15, dur - 0.5])
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', `${OUT}/frame-${t.toFixed(2)}.png`]);
  const first = readFileSync(`${OUT}/frame-0.15.png`);
  expect(first.length).toBeGreaterThan(1000);
  writeFileSync(`${OUT}/duration.txt`, String(dur));
});

test('without WebCodecs the recorder path makes a webm of the same size and length', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => { delete (window as any).VideoEncoder; });
  await withTheme(page, 'dark');
  await page.goto('/');
  await ready(page);
  const info = await record(page);
  console.log('video path', info.ext, 'duration', info.d);
  expect(info.ext).toBe('webm');
  expect(info.w).toBe(1080);
  expect(info.h).toBe(1920);
  expect(Math.abs(info.d - info.cards * 2)).toBeLessThan(1);
});
