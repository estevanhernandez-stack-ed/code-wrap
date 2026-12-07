import { request } from 'node:http';

export interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }

/** A raw POST (or other method) so the test sets Origin and Content-Type exactly. */
export const send = (url: string, o: { method?: string; path?: string; headers?: Record<string, string>; body?: Buffer | Buffer[]; contentLength?: number }) =>
  new Promise<Reply>((ok, bad) => {
    const u = new URL(url);
    const headers: Record<string, string> = { host: u.host, ...(o.headers ?? {}) };
    if (o.contentLength !== undefined) headers['content-length'] = String(o.contentLength);
    const r = request({ host: u.hostname, port: u.port, path: o.path ?? '/api/video', method: o.method ?? 'POST', headers, agent: false }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
    });
    r.on('error', bad);
    const chunks = o.body === undefined ? [] : Array.isArray(o.body) ? o.body : [o.body];
    for (const c of chunks) r.write(c);
    r.end();
  });
