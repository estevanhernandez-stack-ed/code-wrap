import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readJsonl } from '../src/readers/jsonl.js';

it('yields objects, skips and counts malformed lines and non-objects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-'));
  const f = join(dir, 'a.jsonl');
  writeFileSync(f, '{"a":1}\n\nnot json\n[1,2]\r\n{"b":2}\n{"trunc');
  const counter = { bad: 0 };
  const rows = [];
  for await (const r of readJsonl(f, counter)) rows.push(r);
  expect(rows).toEqual([{ a: 1 }, { b: 2 }]);
  expect(counter.bad).toBe(3);
});
