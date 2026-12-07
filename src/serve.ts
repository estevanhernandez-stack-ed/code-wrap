import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8' };

export type VideoHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export async function serve(o: { reportPath: string; pageDir: string; port?: number; ffmpeg: boolean; video?: VideoHandler }) {
  const root = resolve(o.pageDir);
  let allowed: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      // Reject any Host that is not the bound loopback origin: blocks DNS rebinding.
      if (!allowed.includes(req.headers.host ?? '')) return send(res, 403, 'forbidden', '.txt');
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/wrapped.json') return send(res, 200, await readFile(o.reportPath), '.json');
      if (url.pathname === '/api/caps') return send(res, 200, JSON.stringify({ ffmpeg: o.ffmpeg }), '.json');
      if (url.pathname === '/api/video' && req.method === 'POST' && o.video) return await o.video(req, res);
      const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = resolve(root, '.' + rel);
      if (file !== root && !file.startsWith(root + sep)) return send(res, 404, 'not found', '.txt');
      return send(res, 200, await readFile(file), extname(file));
    } catch { if (!res.headersSent) send(res, 404, 'not found', '.txt'); else res.end(); }
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(o.port ?? 0, '127.0.0.1', ok); });
  const addr = server.address() as { port: number };
  allowed = [`127.0.0.1:${addr.port}`, `localhost:${addr.port}`];
  return { url: `http://127.0.0.1:${addr.port}/`, close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections?.(); }) };
}

function send(res: ServerResponse, code: number, body: string | Buffer, ext: string) {
  res.writeHead(code, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}
