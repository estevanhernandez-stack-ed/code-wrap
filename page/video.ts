import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { WrappedReport } from '../src/crunch/types.js';
import type { NameMap, ProjectIcons } from './cards.js';
import { cardPng, videoOrder } from './export.js';

const W = 1080, H = 1920, FPS = 30, PER = 3.0, ENTER = 0.3;   // PER: seconds a card holds (3.0 since 2026-12-08; 2.0 read too fast)
const ease = (x: number) => 1 - (1 - x) ** 3;

export type VideoPath = 'webcodecs' | 'recorder';
export interface VideoOptions {
  icons?: ProjectIcons;
  /** Called once the path is chosen, before any frame is made, so the page can word its status line. */
  onPath?: (p: VideoPath) => void;
}

/** The page background of the current theme, read once from <html>. Entrances fade up from it. */
function pageBackground(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim();
  return v || '#000';
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function drawFrame(ctx: Ctx, img: ImageBitmap, t: number, bg: string) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  // Sample one frame ahead so no frame is pure background: a cut never flashes the page color.
  const p = Math.min(1, (t + 1 / FPS) / ENTER);
  ctx.globalAlpha = ease(p);
  ctx.drawImage(img, 0, (1 - ease(p)) * H * 0.08, W, H);
  ctx.globalAlpha = 1;
}

async function bitmaps(r: WrappedReport, names: NameMap, icons: ProjectIcons, into: ImageBitmap[]) {
  // Test seam, same gate as __lastExportTheme: what the frame source is handed.
  if (location.hostname === '127.0.0.1')
    (window as unknown as { __lastVideoArgs?: unknown }).__lastVideoArgs = { names, icons, report: r };
  for (const [i, c] of r.cards.entries())
    into.push(await createImageBitmap(await cardPng(c, names, r, { index: i, total: r.cards.length }, icons)));
}

async function webcodecs(imgs: ImageBitmap[], bg: string): Promise<Blob> {
  const config: VideoEncoderConfig = { codec: 'avc1.640028', width: W, height: H, bitrate: 8_000_000, framerate: FPS };
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
  let failed: unknown = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failed = e; } });
  try {
    enc.configure(config);
    const canvas = new OffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    const perCard = Math.round(PER * FPS);
    let frame = 0;
    for (const img of imgs) for (let f = 0; f < perCard; f++, frame++) {
      if (failed) throw failed;
      drawFrame(ctx, img, f / FPS, bg);
      const vf = new VideoFrame(canvas, { timestamp: Math.round((frame * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(vf, { keyFrame: f === 0 });
      vf.close();
      if (enc.encodeQueueSize > 30) await new Promise((ok) => setTimeout(ok, 0));
    }
    await enc.flush();
    if (failed) throw failed;
    muxer.finalize();
    return new Blob([muxer.target.buffer], { type: 'video/mp4' });
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
}

async function recorder(imgs: ImageBitmap[], bg: string, music?: File): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const stream = canvas.captureStream(FPS);
  let audio: HTMLAudioElement | undefined;
  let audioUrl: string | undefined;
  let ac: AudioContext | undefined;
  try {
    if (music) {
      audioUrl = URL.createObjectURL(music);
      audio = new Audio(audioUrl);
      ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      // Only the recording destination hears it; nothing goes to the speakers.
      ac.createMediaElementSource(audio).connect(dest);
      dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    }
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) throw new Error('no recorder format');
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise<void>((ok) => { rec.onstop = () => ok(); });
    drawFrame(ctx, imgs[0], 0, bg);   // a first frame before the clock starts
    rec.start(250);
    await audio?.play();
    const t0 = performance.now();
    const total = imgs.length * PER * 1000;
    await new Promise<void>((ok) => {
      const tick = () => {
        const t = performance.now() - t0;
        if (t >= total) return ok();
        const i = Math.min(imgs.length - 1, Math.floor(t / (PER * 1000)));
        drawFrame(ctx, imgs[i], (t - i * PER * 1000) / 1000, bg);
        requestAnimationFrame(tick);
      };
      tick();
    });
    rec.stop();
    audio?.pause();
    await done;
    return new Blob(chunks, { type: 'video/webm' });
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    audio?.pause();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    if (ac && ac.state !== 'closed') void ac.close();
  }
}

async function canEncodeMp4(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;
  try {
    return !!(await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: W, height: H, bitrate: 8_000_000, framerate: FPS })).supported;
  } catch { return false; }
}

export async function recordVideo(r: WrappedReport, names: NameMap, music?: File, opts: VideoOptions = {}) {
  const bg = pageBackground();
  // Music forces MediaRecorder, so v1 needs no AAC encoder.
  const path: VideoPath = !music && (await canEncodeMp4()) ? 'webcodecs' : 'recorder';
  opts.onPath?.(path);
  const imgs: ImageBitmap[] = [];
  try {
    await bitmaps(videoOrder(r), names, opts.icons ?? {}, imgs);
    if (path === 'webcodecs') return { blob: await webcodecs(imgs, bg), ext: 'mp4' as const };
    return { blob: await recorder(imgs, bg, music), ext: 'webm' as const };
  } finally {
    imgs.forEach((b) => b.close());
  }
}

/** Seconds a recording of this report takes. */
export const videoSeconds = (r: Pick<WrappedReport, 'cards'>) => Math.ceil(r.cards.length * PER);

// Test hook, same gate as the export hooks: identity names, no icons, never part of the product path.
if (location.hostname === '127.0.0.1') {
  const w = window as unknown as { __report: WrappedReport; __recordVideo: () => Promise<{ blob: Blob; ext: string }> };
  w.__recordVideo = () => recordVideo(w.__report, (s: string) => s);
}
