import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8' };

/** The largest upload the video route accepts: a zip of up to ~15 card PNGs, stored uncompressed. */
export const MAX_UPLOAD = 64 * 1024 * 1024;

/** Called after the route's checks pass, with the whole request body already read (and capped). */
export type VideoHandler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<void>;

/** `code-wrap export` only: the page posts its files here. One kind a request, named in the path. */
export const SAVE_KINDS = ['step-cards', 'step-video', 'cards', 'mp4', 'webm', 'done', 'error'] as const;
export type SaveKind = (typeof SAVE_KINDS)[number];
export interface SaveSink { token: string; handle: (kind: SaveKind, body: Buffer) => Promise<void> }
/** The largest file the save route accepts: a two-minute video at 8 Mbit/s fits twice. */
export const MAX_SAVE = 256 * 1024 * 1024;

export async function serve(o: { reportPath: string; pageDir: string; port?: number; ffmpeg: boolean; voice?: boolean; video?: VideoHandler; save?: SaveSink }) {
  const root = resolve(o.pageDir);
  let allowed: string[] = [];
  let allowedOrigins: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      // Reject any Host that is not the bound loopback origin: blocks DNS rebinding.
      if (!allowed.includes(req.headers.host ?? '')) return send(res, 403, 'forbidden', '.txt');
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/wrapped.json') return send(res, 200, await readFile(o.reportPath), '.json');
      if (url.pathname === '/api/caps') return send(res, 200, JSON.stringify({ ffmpeg: o.ffmpeg, voice: o.voice === true }), '.json');
      if (url.pathname === '/api/video' && o.video) return await videoRoute(req, res, o.video, allowedOrigins);
      if (url.pathname.startsWith('/api/save/') && o.save) return await saveRoute(req, res, url.pathname.slice('/api/save/'.length), o.save, allowedOrigins);
      const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = resolve(root, '.' + rel);
      if (file !== root && !file.startsWith(root + sep)) return send(res, 404, 'not found', '.txt');
      return send(res, 200, await readFile(file), extname(file));
    } catch { if (!res.headersSent) send(res, 404, 'not found', '.txt'); else res.end(); }
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(o.port ?? 0, '127.0.0.1', ok); });
  const addr = server.address() as { port: number };
  allowed = [`127.0.0.1:${addr.port}`, `localhost:${addr.port}`];
  allowedOrigins = [`http://127.0.0.1:${addr.port}`, `http://localhost:${addr.port}`];
  return { url: `http://127.0.0.1:${addr.port}/`, close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections?.(); }) };
}

function send(res: ServerResponse, code: number, body: string | Buffer, ext: string) {
  res.writeHead(code, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}

/** Reply, close the connection, and drain a little of any unread body so the client can read the reply. */
function reject(req: IncomingMessage, res: ServerResponse, code: number, msg: string, extra: Record<string, string> = {}) {
  res.writeHead(code, { 'content-type': TYPES['.txt'], 'cache-control': 'no-store', connection: 'close', ...extra });
  res.end(msg);
  let n = 0;
  req.on('data', (c: Buffer) => { n += c.length; if (n > 1024 * 1024) req.destroy(); });
  req.resume();
}

/** Cross-site protection for the one route that does work for the caller. The Host check stops DNS rebinding;
 *  these stop another website posting to this port: the Origin must be ours, the type must be application/zip
 *  (a page on another site cannot send it without a preflight, and no preflight is ever answered), and the
 *  body is capped. A handler sees only requests that pass all of it. */
async function videoRoute(req: IncomingMessage, res: ServerResponse, handler: VideoHandler, origins: string[]) {
  if (req.method !== 'POST') return reject(req, res, 405, 'method not allowed', { allow: 'POST' });
  if (!origins.includes(String(req.headers.origin ?? ''))) return reject(req, res, 403, 'forbidden');
  if (String(req.headers['content-type'] ?? '').trim().toLowerCase() !== 'application/zip') return reject(req, res, 415, 'unsupported media type');
  if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return reject(req, res, 413, 'payload too large');
  const body = await readBody(req, MAX_UPLOAD);
  if (!body) return reject(req, res, 413, 'payload too large');
  return handler(req, res, body);
}

/** The whole body, or null when it passes the cap. */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  // Plain events, not for-await: leaving an async iterator early destroys the socket before the 413 can be read.
  return new Promise<Buffer | null>((ok) => {
    const parts: Buffer[] = [];
    let total = 0, over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      total += c.length;
      if (total > max) { over = true; ok(null); } else parts.push(c);
    });
    req.on('end', () => { if (!over) ok(Buffer.concat(parts)); });
    req.on('error', () => ok(null));
  });
}

/** Writes files for the caller, so it asks for more than the video route: our Origin and the one-time token that only
 *  the page this command opened was given. */
async function saveRoute(req: IncomingMessage, res: ServerResponse, kind: string, sink: SaveSink, origins: string[]) {
  if (req.method !== 'POST') return reject(req, res, 405, 'method not allowed', { allow: 'POST' });
  if (!origins.includes(String(req.headers.origin ?? '')) || req.headers['x-code-wrap-token'] !== sink.token) return reject(req, res, 403, 'forbidden');
  const known = SAVE_KINDS.find((k) => k === kind);
  if (!known) return reject(req, res, 404, 'not found');
  if (Number(req.headers['content-length'] ?? 0) > MAX_SAVE) return reject(req, res, 413, 'payload too large');
  const body = await readBody(req, MAX_SAVE);
  if (!body) return reject(req, res, 413, 'payload too large');
  try { await sink.handle(known, body); } catch { return send(res, 400, 'not saved', '.txt'); }
  send(res, 200, 'ok', '.txt');
}
