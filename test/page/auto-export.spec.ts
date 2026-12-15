import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findBrowser } from '../../src/browser.js';

const REPORT = 'test/fixtures/report/wrapped-2026.json';
const run = (...a: string[]) => new Promise<{ code: number; out: string }>((ok) =>
  execFile(process.execPath, ['dist/cli.js', 'export', ...a], { encoding: 'utf8' }, (e, out, err) => ok({ code: e ? Number(e.code) : 0, out: out + err })));
const size = (f: string) => { const b = readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

test('code-wrap export writes every card, and replaces an earlier set without touching other files', async () => {
  // Playwright's own Chromium cannot start with its sandbox on from where it is installed, so this uses the real thing.
  test.skip(!findBrowser(), 'no Chrome or Edge here');
  test.setTimeout(120_000);
  const out = mkdtempSync(join(tmpdir(), 'cw-auto-'));
  mkdirSync(join(out, 'cards'));
  writeFileSync(join(out, 'cards', '15-share.png'), 'old');
  writeFileSync(join(out, 'cards', 'mine.txt'), 'keep');
  const ids: string[] = JSON.parse(readFileSync(REPORT, 'utf8')).cards.map((c: { id: string }) => c.id);
  const r = await run(REPORT, '--no-video', '--out', out);
  expect(r.out).toContain(`Wrote ${ids.length} cards`);
  expect(r.out).toContain('Project names are hidden');
  expect(r.code).toBe(0);
  expect(readdirSync(join(out, 'cards')).sort()).toEqual([...ids.map((id, i) => `${String(i + 1).padStart(2, '0')}-${id}.png`), 'mine.txt'].sort());
  expect(size(join(out, 'cards', '01-year.png'))).toEqual([1080, 1920]);
  expect(existsSync(join(out, 'code-wrap-2026.mp4'))).toBe(false);
});

test('code-wrap export makes an mp4 with the installed Chrome or Edge', async () => {
  const browser = findBrowser();
  test.skip(!browser, 'no Chrome or Edge here');
  test.setTimeout(180_000);
  const out = mkdtempSync(join(tmpdir(), 'cw-auto-'));
  const r = await run(REPORT, '--out', out);
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(join(out, 'code-wrap-2026.mp4')).subarray(4, 8).toString()).toBe('ftyp');
});

test('the automatic export hides names unless asked, and picks no decision title', async ({ page }) => {
  const posts: string[] = [];
  let html = '';
  await page.route('**/wrapped.json', async (route) => {
    const r = await (await route.fetch()).json();
    const p = r.cards.find((c: any) => c.id === 'projects');
    p.data.top[0].project.name = 'acme-secret-app';
    r.names = ['acme-secret-app']; r.standIns = [];
    r.cards = [p, { id: 'decisions', act: 'what', narration: '', data: { count: 1, picks: [{ title: 'secret plan' }] } }];
    r.decisionTitles = ['secret plan'];
    await route.fulfill({ json: r });
  });
  await page.route('**/api/save/**', async (route) => { posts.push(route.request().url().split('/').pop()!); await route.fulfill({ body: 'ok' }); });
  // Keep every card the export renders off-screen.
  await page.addInitScript(() => {
    (window as any).__seen = '';
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) (window as any).__seen += (n as Element).outerHTML ?? ''; })
      .observe(document, { childList: true, subtree: true });
  });
  for (const names of ['0', '1']) {
    posts.length = 0;
    await page.goto('about:blank');
    await page.goto(`/#auto=t&theme=light&names=${names}&video=0`);
    await expect.poll(() => posts.at(-1), { timeout: 30_000 }).toBe('done');
    expect(posts).toEqual(['step-cards', 'cards', 'done']);
    html = await page.evaluate(() => (window as any).__seen);
    expect(html.includes('acme-secret-app')).toBe(names === '1');
    expect(html).not.toContain('secret plan');
    expect(html).toContain('data-card="projects"');
  }
});
