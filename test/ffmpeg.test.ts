import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderVideo } from '../src/video-ffmpeg.js';
import { hasFfmpeg, card, silentMp3, probe } from './helpers/media.js';

const KEY = 'test-key-not-real-0000';
const VOICE = 'voice-test-id';
let home = '';
beforeEach(() => {
  // A temp home: the voice cache lives under it, never under the real ~/.coding-wrapped.
  home = mkdtempSync(join(tmpdir(), 'cw-ff-home-'));
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('LOCALAPPDATA', join(home, 'local'));
});
afterEach(() => { vi.unstubAllEnvs(); });

const cacheFile = (text: string) => join(home, '.coding-wrapped', 'voice', createHash('sha256').update(VOICE + text).digest('hex') + '.mp3');
const noNetwork = vi.fn(async () => { throw new Error('network is off in tests'); });

it.skipIf(!hasFfmpeg)('renders a silent vertical mp4 at 2 s per card', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-ff-'));
  const png = card(d);
  const out = await renderVideo({ pngs: [png, png, png], narration: ['a', 'b', 'c'], workDir: d, fetchFn: noNetwork });
  const j = probe(out);
  expect(j.streams.find((s) => s.codec_type === 'video')).toMatchObject({ width: 1080, height: 1920 });
  expect(j.streams.some((s) => s.codec_type === 'audio')).toBe(true);
  expect(Math.abs(Number(j.format.duration) - 6)).toBeLessThan(0.3);
  expect(noNetwork).not.toHaveBeenCalled();
});

it.skipIf(!hasFfmpeg)('a cached narration file sets the segment to max(2.0, audio + 0.35) and needs no network', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-ff-'));
  mkdirSync(join(home, '.coding-wrapped', 'voice'), { recursive: true });
  writeFileSync(cacheFile('A long line.'), silentMp3(d, 3));      // 3.35 s
  writeFileSync(cacheFile('Short.'), silentMp3(d, 1, 'b.mp3'));   // floors at 2.0 s
  const png = card(d);
  const fetchFn = vi.fn(noNetwork);
  const out = await renderVideo({ pngs: [png, png, png], narration: ['A long line.', 'Short.', ''], workDir: d,
    voice: { key: KEY, voiceId: VOICE }, fetchFn });
  expect(fetchFn).not.toHaveBeenCalled();
  const dur = Number(probe(out).format.duration);
  expect(Math.abs(dur - (3.35 + 2 + 2))).toBeLessThan(0.3);
});

it.skipIf(!hasFfmpeg)('a cache miss calls ElevenLabs once with the key header and writes the cache', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-ff-'));
  const mp3 = silentMp3(d, 2.5);
  const fetchFn = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => new Response(new Uint8Array(mp3), { status: 200 }));
  const png = card(d);
  const out = await renderVideo({ pngs: [png], narration: ['Hello there.'], workDir: d, voice: { key: KEY, voiceId: VOICE }, fetchFn });
  expect(fetchFn).toHaveBeenCalledTimes(1);
  const [url, init] = fetchFn.mock.calls[0];
  expect(String(url)).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}`);
  expect(init?.method).toBe('POST');
  expect((init?.headers as Record<string, string>)['xi-api-key']).toBe(KEY);
  expect(JSON.parse(String(init?.body))).toEqual({ text: 'Hello there.', model_id: 'eleven_multilingual_v2' });
  expect(existsSync(cacheFile('Hello there.'))).toBe(true);
  expect(Math.abs(Number(probe(out).format.duration) - 2.85)).toBeLessThan(0.3);
  await renderVideo({ pngs: [png], narration: ['Hello there.'], workDir: join(d, 'again'), voice: { key: KEY, voiceId: VOICE }, fetchFn });
  expect(fetchFn).toHaveBeenCalledTimes(1);   // second render is cache-first
});

it.skipIf(!hasFfmpeg)('a configured key that fails is an error with the status only, never the body or the key', async () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-ff-'));
  const fetchFn = vi.fn(async () => new Response(`{"detail":"BODY-SECRET-MARKER ${KEY}"}`, { status: 401 }));
  const png = card(d);
  const err = await renderVideo({ pngs: [png], narration: ['Hello.'], workDir: d, voice: { key: KEY, voiceId: VOICE }, fetchFn }).catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain('narration failed: HTTP 401');
  expect((err as Error).message).not.toContain('BODY-SECRET-MARKER');
  expect((err as Error).message).not.toContain(KEY);
  expect(existsSync(join(home, '.coding-wrapped', 'voice')) ? readdirSync(join(home, '.coding-wrapped', 'voice')) : []).toEqual([]);
  // A thrown fetch (network down) is also an error, still without the key.
  const down = await renderVideo({ pngs: [png], narration: ['Hello.'], workDir: d, voice: { key: KEY, voiceId: VOICE },
    fetchFn: async () => { throw new Error(`socket hang up ${KEY}`); } }).catch((e: Error) => e);
  expect((down as Error).message).toBe('narration failed: network error');
});
