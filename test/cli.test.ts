import { describe, it, expect } from 'vitest';
import { main } from '../src/cli.js';

describe('cli', () => {
  it('prints usage and returns 2 on an unknown command', async () => {
    const out: string[] = [];
    const code = await main(['bogus'], (s) => out.push(s));
    expect(code).toBe(2);
    expect(out.join('\n')).toContain('Usage: coding-wrapped');
  });
  it('returns 0 for --help', async () => {
    expect(await main(['--help'], () => {})).toBe(0);
  });
  it('open returns 2 with a message when the report file does not exist', async () => {
    const out: string[] = [];
    expect(await main(['open', 'no-such-dir/wrapped-2026.json', '--no-browser'], (s) => out.push(s))).toBe(2);
    expect(out.join(' ')).toContain('No report at no-such-dir/wrapped-2026.json');
    expect(await main(['open'], (s) => out.push(s))).toBe(2);
  });
});
