import { it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync } from 'fflate';
import { serve } from '../src/serve.js';
import { videoHandler } from '../src/video-ffmpeg.js';
import { send } from './helpers/post.js';
import { tinyPng } from './helpers/png.js';
import { hasFfmpeg, card, silentMp3, probe } from './helpers/media.js';

const KEY = 'test-key-not-real-0000';
const d = mkdtempSync(join(tmpdir(), 'cw-vh-'));
const reportPath = join(d, 'wrapped.json');
writeFileSync(reportPath, JSON.stringify({ version: 1, cards: [
  { id: 'year', narration: 'Alpha line.' }, { id: 'clock', narration: '' }, { id: 'share', narration: 'Omega line.' }] }));
mkdirSync(join(d, 'page'));

let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cw-vh-home-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
});
afterEach(() => { vi.unstubAllEnvs(); });

let env: NodeJS.ProcessEnv = {};
let fetchFn: typeof fetch = async () => { throw new Error('network is off in tests'); };
const server = await serve({ reportPath, pageDir: join(d, 'page'), ffmpeg: true,
  video: videoHandler(reportPath, { env: new Proxy({}, { get: (_t, k) => env[k as string] }) as NodeJS.ProcessEnv,
    fetchFn: ((...a: Parameters<typeof fetch>) => fetchFn(...a)) as typeof fetch }) });
afterAll(() => server.close());
const port = Number(new URL(server.url).port);
const post = (files: Record<string, Uint8Array>) => send(server.url, { headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/zip' },
  body: Buffer.from(zipSync(files, { level: 0 })) });
const zipOf = (names: string[], png: Buffer) => Object.fromEntries(names.map((n) => [n, new Uint8Array(png)]));
const text = (r: { body: Buffer }) => r.body.toString('utf8');
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('cw-video-'));

const good = tinyPng(8);
const wrongSize = (() => { const b = Buffer.from(tinyPng(8)); b.writeUInt32BE(1080, 16); b.writeUInt32BE(1081, 20); return b; })();

it('returns 400 for anything that is not a zip of NN-<cardId>.png entries', async () => {
  expect((await send(server.url, { headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/zip' }, body: Buffer.from('not a zip') })).status).toBe(400);
  expect((await post({})).status).toBe(400);
  for (const name of ['year.png', '1-year.png', '01-year.jpg', '../01-year.png', '01-Year.png', 'sub/01-year.png', '01-year.png.exe', '01-.png'])
    expect((await post({ [name]: new Uint8Array(good) })).status, name).toBe(400);
});

it('returns 400 for an entry that is not a 1080x1920 PNG', async () => {
  expect((await post({ '01-year.png': new Uint8Array(Buffer.from('plain text, not a png')) })).status).toBe(400);
  expect((await post({ '01-year.png': new Uint8Array(tinyPng(8)) })).status).toBe(400);              // 8x8
  expect((await post({ '01-year.png': new Uint8Array(wrongSize) })).status).toBe(400);               // 1080x1081
  expect((await post({ '01-year.png': new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4)])) })).status).toBe(400);
});

it('returns 400 for a card id the report does not have, and for too many entries', async () => {
  const png = Buffer.from(tinyPng(8)); png.writeUInt32BE(1080, 16); png.writeUInt32BE(1920, 20);
  const r = await post({ '01-nonesuch.png': new Uint8Array(png) });
  expect(r.status).toBe(400);
  const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`${String(i).padStart(2, '0')}-year.png`, new Uint8Array(png)]));
  expect((await post(many)).status).toBe(400);
  expect(leftovers()).toEqual([]);
});

it.skipIf(!hasFfmpeg)('renders a silent mp4, 2 s per card, and removes its work dir', async () => {
  const before = leftovers();
  const png = card(d);
  env = {};
  const r = await post(zipOf(['01-year.png', '02-clock.png'], png));
  expect(r.status).toBe(200);
  expect(r.headers['content-type']).toBe('video/mp4');
  const f = join(d, 'out.mp4');
  writeFileSync(f, r.body);
  expect(Math.abs(Number(probe(f).format.duration) - 4)).toBeLessThan(0.3);
  expect(leftovers()).toEqual(before);
});

it.skipIf(!hasFfmpeg)('maps narration by card id, not by position, and sends only the narration line', async () => {
  const png = card(d);
  const mp3 = silentMp3(d, 1);
  const seen: { text: string; url: string; key: string }[] = [];
  fetchFn = (async (u: string | URL | Request, i?: RequestInit) => {
    seen.push({ text: JSON.parse(String(i?.body)).text, url: String(u), key: (i?.headers as Record<string, string>)['xi-api-key'] });
    expect(Object.keys(JSON.parse(String(i?.body))).sort()).toEqual(['model_id', 'text']);
    return new Response(new Uint8Array(mp3), { status: 200 });
  }) as typeof fetch;
  env = { ELEVENLABS_API_KEY: KEY, ELEVENLABS_VOICE_ID: 'voice-x' };
  // Zip order is share, clock, year; the report order is year, clock, share.
  const r = await post(zipOf(['01-share.png', '02-clock.png', '03-year.png'], png));
  expect(r.status).toBe(200);
  expect(seen.map((s) => s.text)).toEqual(['Omega line.', 'Alpha line.']);   // clock is empty: silent, no call
  expect(seen.every((s) => s.url === 'https://api.elevenlabs.io/v1/text-to-speech/voice-x' && s.key === KEY)).toBe(true);
});

it.skipIf(!hasFfmpeg)('a failing key returns the plain status message, not the body or key, and cleans up', async () => {
  const before = leftovers();
  const png = card(d);
  fetchFn = (async () => new Response(`BODY-SECRET-MARKER ${KEY}`, { status: 401 })) as typeof fetch;
  env = { ELEVENLABS_API_KEY: KEY, ELEVENLABS_VOICE_ID: 'voice-y' };
  const r = await post(zipOf(['01-year.png'], png));
  expect(r.status).toBe(500);
  expect(text(r)).toBe('narration failed: HTTP 401');
  expect(leftovers()).toEqual(before);
});

it.skipIf(!hasFfmpeg)('a key without a voice id is an error, not a silent fallback', async () => {
  env = { ELEVENLABS_API_KEY: KEY };
  const r = await post(zipOf(['01-year.png'], card(d)));
  expect(r.status).toBe(500);
  expect(text(r)).toBe('narration failed: voice id not set');
  expect(text(r)).not.toContain(KEY);
});
