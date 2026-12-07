import { it, expect, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serve } from '../src/serve.js';
import { send } from './helpers/post.js';

const d = mkdtempSync(join(tmpdir(), 'cw-sv-'));
mkdirSync(join(d, 'page'));
writeFileSync(join(d, 'page', 'index.html'), '<!doctype html><title>t</title>');
writeFileSync(join(d, 'wrapped.json'), '{"version":1}');

let calls: Buffer[] = [];
const s = await serve({ reportPath: join(d, 'wrapped.json'), pageDir: join(d, 'page'), ffmpeg: true,
  video: async (_req, res, body) => { calls.push(body); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('handled'); } });
afterAll(() => s.close());
const port = Number(new URL(s.url).port);
const good = { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/zip' };
beforeEach(() => { calls = []; });

it('passes a same-origin zip POST to the handler with the body', async () => {
  const a = await send(s.url, { headers: good, body: Buffer.from('zipbytes') });
  expect(a.status).toBe(200);
  expect(calls.map(String)).toEqual(['zipbytes']);
  const b = await send(s.url, { headers: { ...good, origin: `http://localhost:${port}` }, body: Buffer.from('x') });
  expect(b.status).toBe(200);
});

it('returns 403 for a wrong or missing Origin and never reaches the handler', async () => {
  const bad = ['http://evil.example', `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port}/`, 'null'];
  for (const origin of bad) {
    const r = await send(s.url, { headers: { ...good, origin }, body: Buffer.from('x') });
    expect(r.status, origin).toBe(403);
  }
  const { origin: _o, ...noOrigin } = good;
  expect((await send(s.url, { headers: noOrigin, body: Buffer.from('x') })).status).toBe(403);
  expect(calls).toHaveLength(0);
});

it('returns 415 unless the content type is application/zip', async () => {
  for (const ct of ['text/plain', 'multipart/form-data; boundary=x', 'application/x-www-form-urlencoded', 'application/octet-stream']) {
    const r = await send(s.url, { headers: { ...good, 'content-type': ct }, body: Buffer.from('x') });
    expect(r.status, ct).toBe(415);
  }
  const { 'content-type': _c, ...noType } = good;
  expect((await send(s.url, { headers: noType, body: Buffer.from('x') })).status).toBe(415);
  expect(calls).toHaveLength(0);
});

it('answers OPTIONS with 405 and no CORS headers', async () => {
  const r = await send(s.url, { method: 'OPTIONS', headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST',
    'access-control-request-headers': 'content-type' } });
  expect(r.status).toBe(405);
  expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
  expect(calls).toHaveLength(0);
});

it('returns 413 past 64 MB, from the declared length or from the bytes actually sent', async () => {
  const cap = 64 * 1024 * 1024;
  const declared = await send(s.url, { headers: good, contentLength: cap + 1, body: Buffer.alloc(1024) });
  expect(declared.status).toBe(413);
  const chunk = Buffer.alloc(1024 * 1024);
  const streamed = await send(s.url, { headers: good, body: Array.from({ length: 65 }, () => chunk) }).catch((e: NodeJS.ErrnoException) => e);
  // The server stops reading and may close the socket before the reply lands; either way the handler never ran.
  if (streamed instanceof Error) expect(['ECONNRESET', 'EPIPE']).toContain(streamed.code);
  else expect(streamed.status).toBe(413);
  expect(calls).toHaveLength(0);
});

it('keeps the Host check in front of the video route', async () => {
  const r = await send(s.url, { headers: { ...good, host: 'evil.example' }, body: Buffer.from('x') });
  expect(r.status).toBe(403);
  expect(calls).toHaveLength(0);
});
