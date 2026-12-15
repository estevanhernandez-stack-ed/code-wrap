import { it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serve, type SaveKind } from '../src/serve.js';
import { exportReport } from '../src/export.js';
import { browserPaths, findBrowser, hiddenBrowser } from '../src/browser.js';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { zipSync } from 'fflate';
import { main } from '../src/cli.js';

const d = mkdtempSync(join(tmpdir(), 'cw-exp-'));
writeFileSync(join(d, 'index.html'), '<!doctype html>');
const report = join(d, 'wrapped.json');
writeFileSync(report, JSON.stringify({ year: 2026, cards: [{ id: 'year' }] }));
const got: [SaveKind, string][] = [];
let s: Awaited<ReturnType<typeof serve>>, plain: typeof s;
beforeAll(async () => {
  s = await serve({ reportPath: report, pageDir: d, ffmpeg: false, save: { token: 'good', handle: async (k, b) => { if (String(b) === 'bad') throw new Error('x'); got.push([k, String(b)]); } } });
  plain = await serve({ reportPath: report, pageDir: d, ffmpeg: false });
});
afterAll(async () => { await s.close(); await plain.close(); });

const post = (base: string, kind: string, h: Record<string, string> = {}, body = 'x', method = 'POST') =>
  fetch(`${base}api/save/${kind}`, { method, body: method === 'GET' ? undefined : body, headers: { origin: base.slice(0, -1), 'x-code-wrap-token': 'good', ...h } }).then((r) => r.status);

it('saves only for the page it opened: our origin, the token, a known kind', async () => {
  expect(await post(s.url, 'cards', { 'x-code-wrap-token': 'guess' })).toBe(403);
  expect(await post(s.url, 'cards', { 'x-code-wrap-token': '' })).toBe(403);
  expect(await post(s.url, 'cards', { origin: 'https://evil.example' })).toBe(403);
  expect(await post(s.url, 'cards', {}, '', 'GET')).toBe(405);
  expect(await post(s.url, '..%2Fcards')).toBe(404);
  expect(await post(s.url, 'exe')).toBe(404);
  expect(got).toEqual([]);
  expect(await post(s.url, 'cards', {}, 'bad')).toBe(400);
  expect(await post(s.url, 'cards')).toBe(200);
  expect(got).toEqual([['cards', 'x']]);
});

it('a normal open has no save route at all', async () => {
  expect(await post(plain.url, 'cards')).toBe(404);
});

it('finds Chrome before Edge, on each system', () => {
  const win = browserPaths('win32', { PROGRAMFILES: 'C:\\PF', 'PROGRAMFILES(X86)': 'C:\\PF86' }, 'C:\\me');
  expect(findBrowser((p) => /chrome\.exe|msedge\.exe/.test(p), win)).toBe('C:\\PF\\Google\\Chrome\\Application\\chrome.exe');
  expect(findBrowser((p) => p.includes('PF86') && p.endsWith('msedge.exe'), win)).toBe('C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe');
  expect(browserPaths('darwin', {}, '/Users/me')[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  expect(findBrowser(() => false, win)).toBeUndefined();
});

const base = { reportPath: report, pageDir: d, year: 2026, theme: 'dark' as const, showNames: false, video: true };
it('a browser that will not start, or closes early, fails with a plain line and writes nothing', async () => {
  const outDir = join(d, 'out');
  await expect(exportReport({ ...base, outDir, browser: join(d, 'no-such-browser') })).rejects.toThrow('Could not start the browser');
  // Node refuses the browser flags and exits at once, as a broken browser would.
  await expect(exportReport({ ...base, outDir, browser: process.execPath })).rejects.toThrow('closed before the export finished');
  expect(existsSync(outDir)).toBe(false);
});

/** A browser played by the test: it gets the page address and does what `act` says. */
const played = (act: (post: (kind: string, body?: Uint8Array | string) => Promise<number>, url: URL) => void) => {
  const state = { closed: 0 };
  const launch: typeof hiddenBrowser = (_bin, url) => {
    const u = new URL(url), token = new URLSearchParams(u.hash.slice(1)).get('auto')!;
    act((kind, body = '') => fetch(`${u.origin}/api/save/${kind}`, { method: 'POST', body: body as BodyInit, headers: { origin: u.origin, 'x-code-wrap-token': token } }).then((r) => r.status), u);
    return { child: new EventEmitter() as ChildProcess, close: async () => { state.closed++; } };
  };
  return { launch, state };
};
const card = () => { const b = Buffer.alloc(24); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12); b.writeUInt32BE(1080, 16); b.writeUInt32BE(1920, 20); return new Uint8Array(b); };

it('a page that never loads, or stops answering, ends the run and closes the browser', async () => {
  const never = played(() => {});
  await expect(exportReport({ ...base, outDir: join(d, 'o1'), browser: 'b', launch: never.launch, startMs: 50 })).rejects.toThrow('did not load');
  const stuck = played((post) => { void post('step-cards'); });
  await expect(exportReport({ ...base, outDir: join(d, 'o2'), browser: 'b', launch: stuck.launch, startMs: 5000, quietMs: 50 })).rejects.toThrow('stopped answering');
  expect([never.state.closed, stuck.state.closed]).toEqual([1, 1]);
});

it('when only the video fails, the cards stay and the message says so', async () => {
  const outDir = join(d, 'o3');
  const b = played(async (post) => { await post('cards', zipSync({ '01-year.png': card() })); await post('error'); });
  await expect(exportReport({ ...base, outDir, browser: 'b', launch: b.launch })).rejects.toThrow(/The cards were saved to .*the video was not made/);
  expect(existsSync(join(outDir, 'cards', '01-year.png'))).toBe(true);
});

it('a done with a file missing is not a success, and a bad zip is not saved', async () => {
  const statuses: number[] = [];
  const b = played(async (post) => { statuses.push(await post('cards', zipSync({ '../../evil.png': card() }))); await post('done'); });
  await expect(exportReport({ ...base, outDir: join(d, 'o4'), browser: 'b', launch: b.launch })).rejects.toThrow('ended early');
  expect(statuses).toEqual([400]);
  expect(existsSync(join(d, 'o4'))).toBe(false);
});

it('says what is wrong with the input before it starts anything', async () => {
  const run = async (...a: string[]) => { const said: string[] = []; return [await main(['export', ...a], (x) => said.push(x)), said.join('\n')] as const; };
  const bad = join(d, 'bad.json'), empty = join(d, 'empty.json');
  writeFileSync(bad, '{"events":[]}');
  writeFileSync(empty, '{"year":2026,"cards":[]}');
  expect(await run()).toEqual([2, 'export needs a report file']);
  expect((await run(join(d, 'none.json')))[1]).toContain('No report at');
  expect((await run(bad))[1]).toContain('is not a report');
  expect(await run(empty)).toEqual([1, 'No cards yet: the report has no data for this year.']);
  expect(await run(report, '--theme', 'blue')).toEqual([2, '--theme must be dark or light']);
  expect(await run(report, '--browser', join(d, 'nope'))).toEqual([2, `No browser at ${join(d, 'nope')}.`]);
});
