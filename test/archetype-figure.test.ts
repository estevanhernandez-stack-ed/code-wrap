import { it, expect } from 'vitest';
import { archetypeFigure } from '../page/cards.js';

const zeros = Array(24).fill(0) as number[];

it('a non-night archetype with an all-zero hourly shows no peak figure', () => {
  expect(archetypeFigure({ name: 'Weekend Warrior', hourly: zeros, nightShare: 0 })).toBeNull();
  expect(archetypeFigure({ name: 'Weekend Warrior', nightShare: 0 })).toBeNull();
});

it('an archetype shows the number that earned it', () => {
  const h = zeros.slice(); h[14] = 30;
  expect(archetypeFigure({ name: 'Release Machine', hourly: h, nightShare: 0, figure: { fig: '5', after: 'releases a month' } }))
    .toEqual({ fig: '5', after: 'releases a month', night: false });
});

it('a report from before 0.2.0 has no figure, so it keeps the peak hour', () => {
  const h = zeros.slice(); h[14] = 30;
  expect(archetypeFigure({ name: 'Weekend Warrior', hourly: h, nightShare: 0 })).toEqual({ fig: '2 PM', after: 'peak hour', night: false });
});

it('the night archetype keeps its share figure', () => {
  expect(archetypeFigure({ name: 'Night Shift Architect', hourly: zeros, nightShare: 0.42 })).toEqual({ fig: '42%', after: '9 PM to 4 AM', night: true });
});
