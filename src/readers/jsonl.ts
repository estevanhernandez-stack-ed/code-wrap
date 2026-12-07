import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export async function* readJsonl(path: string, counter: { bad: number }): AsyncGenerator<Record<string, unknown>> {
  const rl = createInterface({ input: createReadStream(path, { flags: 'r' }), crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { counter.bad++; continue; }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) { counter.bad++; continue; }
    yield v as Record<string, unknown>;
  }
}

export const str = (o: unknown, k: string): string | undefined =>
  o && typeof o === 'object' && typeof (o as Record<string, unknown>)[k] === 'string'
    ? (o as Record<string, string>)[k] : undefined;
export const num = (o: unknown, k: string): number => {
  const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
};
export const obj = (o: unknown, k: string): Record<string, unknown> | undefined => {
  const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
};
export const validIso = (s: string | undefined): string | undefined =>
  s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : undefined;
