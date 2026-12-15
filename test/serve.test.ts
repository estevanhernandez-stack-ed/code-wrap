import { it, expect, afterAll, vi } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { serve } from '../src/serve.js';
import { collectOpts } from '../src/cli.js';

const d = mkdtempSync(join(tmpdir(), 'cw-srv-'));
mkdirSync(join(d, 'page'));
writeFileSync(join(d, 'page', 'index.html'), '<!doctype html><title>t</title>');
writeFileSync(join(d, 'secret.txt'), 'nope');
writeFileSync(join(d, 'wrapped.json'), '{"version":1}');
const s = await serve({ reportPath: join(d, 'wrapped.json'), pageDir: join(d, 'page'), ffmpeg: false });
afterAll(() => s.close());
const port = Number(new URL(s.url).port);

const get = (path: string, host: string) => new Promise<number>((ok, bad) => {
  const r = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
  r.on('error', bad); r.end();
});

it('binds loopback and serves page, report and caps', async () => {
  expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  expect((await fetch(s.url)).status).toBe(200);
  expect(await (await fetch(s.url + 'wrapped.json')).json()).toEqual({ version: 1 });
  expect(await (await fetch(s.url + 'api/caps')).json()).toEqual({ ffmpeg: false, voice: false });
});

it('never serves a file outside the page folder', async () => {
  expect((await fetch(s.url + '..%2Fsecret.txt')).status).toBe(404);
  expect((await fetch(s.url + '%2e%2e/secret.txt')).status).toBe(404);
});

it('never serves a raw dot-dot path sent unnormalized', async () => {
  // fetch normalizes '/../'; http.request sends the path as written.
  expect(await get('/../secret.txt', `127.0.0.1:${port}`)).toBe(404);
  expect(await get('/..%5csecret.txt', `127.0.0.1:${port}`)).toBe(404);
});

it('returns 404 for an unknown path', async () => {
  expect((await fetch(s.url + 'nope.html')).status).toBe(404);
});

it('rejects a foreign Host header (DNS rebinding)', async () => {
  expect(await get('/wrapped.json', `evil.example:${port}`)).toBe(403);
  expect(await get('/wrapped.json', `127.0.0.1:${port + 1}`)).toBe(403);
  expect(await get('/wrapped.json', 'localhost')).toBe(403);
  expect(await get('/wrapped.json', `localhost:${port}`)).toBe(200);
  expect(await get('/wrapped.json', `127.0.0.1:${port}`)).toBe(200);
});

it('builds collect options from the flags', () => {
  // A temp home: the options read ~/.code-wrap/config.json, never the real one.
  const home = mkdtempSync(join(tmpdir(), 'cw-home-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
  const o = collectOpts({ host: 'x', 'keep-names': true, 'work-surface': true, year: '2025', root: ['/r'], 'config-dir': ['/c'] });
  expect(o.host).toBe('x');
  expect(o.keepNames).toBe(true);
  expect(o.cfg.defaultTag).toBe('work');
  expect(o.year).toBe(2025);
  expect(o.extraRoots).toEqual(['/r']);
  expect(o.extraConfigDirs).toEqual(['/c']);
  expect(typeof o.namesPath).toBe('string');
  const p = collectOpts({});
  expect(p.host).toBeUndefined();
  expect(p.keepNames).toBe(false);
  expect(p.namesPath.startsWith(home)).toBe(true);
  vi.unstubAllEnvs();
});
