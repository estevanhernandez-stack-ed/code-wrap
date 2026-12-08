import { describe, it, expect } from 'vitest';
import { sourcesLine } from '../page/cards.js';

describe('sourcesLine', () => {
  it('uses friendly names and short UTC dates', () => {
    const line = sourcesLine({ sources: [
      { name: 'claude:.claude', status: 'read', since: '2026-01-02', events: 3 },
      { name: 'codex', status: 'read', since: '2026-03-01', events: 1 },
      { name: 'sanduhr', status: 'not-found', events: 0 },
      { name: 'git', status: 'read', since: '2026-01-01', events: 2 },
    ] });
    expect(line).toBe('Claude Code since Jan 2 · Codex since Mar 1 · git since Jan 1');   // not found is left off
  });

  it('merges several Claude Code folders into one item with the earliest date', () => {
    const line = sourcesLine({ sources: [
      { name: 'claude:.claude', status: 'read', since: '2026-02-10', events: 1 },
      { name: 'claude:config-dir-1', status: 'read', since: '2026-01-05', events: 1 },
    ] });
    expect(line).toBe('Claude Code since Jan 5');
  });

  it('falls back to the id for a source it does not know', () => {
    expect(sourcesLine({ sources: [{ name: 'mystery', status: 'read', since: '2026-12-31', events: 1 }] })).toBe('mystery since Dec 31');
  });
});
