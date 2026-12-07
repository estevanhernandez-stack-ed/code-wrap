import { it, expect } from 'vitest';
import { localParts, inYear } from '../src/crunch/time.js';

it('buckets in the given zone, not UTC', () => {
  const p = localParts('2027-01-01T03:30:00Z', 'America/Chicago');
  expect(p).toEqual({ day: '2026-12-31', hour: 21, weekday: 4, month: '2026-12', year: 2026 });
});
it('inYear uses local time', () => {
  expect(inYear('2027-01-01T03:30:00Z', 2026, 'America/Chicago')).toBe(true);
  expect(inYear('2027-01-01T06:30:00Z', 2026, 'America/Chicago')).toBe(false);
});
