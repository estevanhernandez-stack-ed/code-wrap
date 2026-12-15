import { dataHome } from './config.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import type { ServerResponse } from 'node:http';
import type { VideoHandler } from './serve.js';

const run = promisify(execFile);
const FPS = 30;
const OPTS = { windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
const ff = (args: string[]) => run('ffmpeg', ['-y', '-loglevel', 'error', ...args], OPTS);
const seconds = async (file: string) =>
  Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], OPTS)).stdout.trim());

/** Narration trouble the user should see. The message carries a status at most: never the key, never a response body. */
export class NarrationError extends Error {}

export interface Voice { key: string; voiceId: string }
export interface RenderOpts {
  pngs: Buffer[]; narration: string[]; workDir: string; voice?: Voice;
  fetchFn?: typeof fetch;     // seam for tests: the real call is the global fetch
  voiceDir?: string;          // seam for tests: defaults to ~/.code-wrap/voice
}

async function voiceFor(text: string, o: { voice: Voice; fetchFn: typeof fetch; voiceDir: string }): Promise<string> {
  mkdirSync(o.voiceDir, { recursive: true });
  const file = join(o.voiceDir, createHash('sha256').update(o.voice.voiceId + text).digest('hex') + '.mp3');
  if (existsSync(file) && statSync(file).size > 0) return file;
  let res: Response;
  try {
    res = await o.fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(o.voice.voiceId)}`, {
      method: 'POST', headers: { 'xi-api-key': o.voice.key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }) });
  } catch { throw new NarrationError('narration failed: network error'); }
  if (!res.ok) throw new NarrationError(`narration failed: HTTP ${res.status}`);
  const audio = Buffer.from(await res.arrayBuffer());
  if (!audio.length) throw new NarrationError('narration failed: empty audio');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, audio);
  renameSync(tmp, file);
  return file;
}

export async function renderVideo(o: RenderOpts): Promise<string> {
  mkdirSync(o.workDir, { recursive: true });
  const fetchFn = o.fetchFn ?? fetch;
  const voiceDir = o.voiceDir ?? join(dataHome(), 'voice');
  const segs: string[] = [];
  for (const [i, png] of o.pngs.entries()) {
    const img = join(o.workDir, `card-${i}.png`);
    writeFileSync(img, png);
    const line = o.narration[i];
    const audio = o.voice && line ? await voiceFor(line, { voice: o.voice, fetchFn, voiceDir }) : undefined;
    const dur = Math.max(3.0, audio ? (await seconds(audio)) + 0.35 : 0);   // 3 s floor, same hold as the browser video
    const seg = join(o.workDir, `seg-${i}.mp4`);
    const filter = `[0:v]scale=1080:1920,boxblur=30:5,eq=brightness=-0.25[bg];[0:v]scale=-2:1766[fg];`
      + `[bg][fg]overlay=x=(W-w)/2:y='(H-h)/2+(H*0.08)*max(0,1-t/0.3)',format=yuv420p[v]`;
    const args = ['-loop', '1', '-framerate', String(FPS), '-t', dur.toFixed(3), '-i', img];
    if (audio) args.push('-i', audio); else args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
    await ff([...args, '-filter_complex', filter, '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
      '-r', String(FPS), '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-af', 'apad', '-t', dur.toFixed(3), seg]);
    segs.push(seg);
  }
  // Names relative to the list file: no drive letters or backslashes for the concat parser to trip on.
  const list = join(o.workDir, 'list.txt');
  writeFileSync(list, segs.map((_s, i) => `file 'seg-${i}.mp4'`).join('\n'));
  const out = join(o.workDir, 'code-wrap.mp4');
  await ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
  return out;
}

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ENTRY = /^(\d{2})-([a-z0-9][a-z0-9-]*)\.png$/;
const MAX_ENTRIES = 40;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

/** A real PNG at the card size: signature, then an IHDR chunk saying 1080x1920. */
export const isCardPng = (b: Uint8Array): boolean => {
  if (b.length < 24 || SIG.some((x, i) => b[i] !== x)) return false;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return v.getUint32(8) === 13 && v.getUint32(12) === 0x49484452 && v.getUint32(16) === 1080 && v.getUint32(20) === 1920;
};

class BadUpload extends Error {}

/** The upload as ordered { cardId, png }. Throws BadUpload for anything but NN-<cardId>.png entries at card size. */
export function readUpload(body: Buffer): { nn: string; cardId: string; png: Buffer }[] {
  let n = 0;
  let files: Record<string, Uint8Array>;
  try {
    // The filter sees each entry's declared size before anything is inflated.
    files = unzipSync(new Uint8Array(body), { filter: (f) => {
      if (++n > MAX_ENTRIES || f.originalSize > MAX_ENTRY_BYTES) throw new BadUpload();
      return true;
    } });
  } catch { throw new BadUpload(); }
  const rows = Object.entries(files).map(([name, bytes]) => {
    const m = ENTRY.exec(name);
    if (!m || !isCardPng(bytes)) throw new BadUpload();
    return { nn: m[1], cardId: m[2], png: Buffer.from(bytes) };
  });
  if (!rows.length || new Set(rows.map((r) => r.nn)).size !== rows.length) throw new BadUpload();
  return rows.sort((a, b) => a.nn.localeCompare(b.nn));
}

export interface VideoDeps { env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch; voiceDir?: string }

export function videoHandler(reportPath: string, deps: VideoDeps = {}): VideoHandler {
  const plain = (res: ServerResponse, code: number, msg: string) => {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(msg);
  };
  return async (_req, res, body) => {
    let rows: { cardId: string; png: Buffer }[];
    try { rows = readUpload(body); } catch { return plain(res, 400, 'bad upload'); }
    let narration: string[];
    try {
      const report = JSON.parse(await readFile(reportPath, 'utf8')) as { cards: { id: string; narration?: string }[] };
      const byId = new Map(report.cards.map((c) => [c.id, c.narration ?? '']));
      if (rows.some((r) => !byId.has(r.cardId))) return plain(res, 400, 'bad upload');
      narration = rows.map((r) => byId.get(r.cardId)!);   // by card id: the page may skip cards, the report order is not the zip order
    } catch { return plain(res, 500, 'video render failed'); }

    const env = deps.env ?? process.env;
    const key = env.ELEVENLABS_API_KEY?.trim(), voiceId = env.ELEVENLABS_VOICE_ID?.trim();
    if (key && !voiceId) return plain(res, 500, 'narration failed: voice id not set');   // a configured key never falls back silently

    let out: Buffer | undefined, failure = 'video render failed';
    const workDir = await mkdtemp(join(tmpdir(), 'cw-video-'));
    try {
      const file = await renderVideo({ pngs: rows.map((r) => r.png), narration, workDir, voice: key && voiceId ? { key, voiceId } : undefined,
        fetchFn: deps.fetchFn, voiceDir: deps.voiceDir });
      out = await readFile(file);
    } catch (e) { if (e instanceof NarrationError) failure = e.message; }
    finally { await rm(workDir, { recursive: true, force: true }); }
    if (!out) return plain(res, 500, failure);
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': out.length, 'cache-control': 'no-store' });
    res.end(out);
  };
}
