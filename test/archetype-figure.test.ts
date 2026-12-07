import { it, expect } from 'vitest';
import { archetypeFigure } from '../page/cards.js';

const zeros = Array(24).fill(0) as number[];

it('a non-night archetype with an all-zero hourly shows no peak figure', () => {
  expect(archetypeFigure({ name: 'Weekend Warrior', hourly: zeros, nightShare: 0 })).toBeNull();
  expect(archetypeFigure({ name: 'Weekend Warrior', nightShare: 0 })).toBeNull();
});

it('a non-night archetype with hours shows its peak hour', () => {
  const h = zeros.slice(); h[14] = 30;
  expect(archetypeFigure({ name: 'Weekend Warrior', hourly: h, nightShare: 0 })).toEqual({ fig: '2 PM', after: 'peak hour', night: false });
});

it('the night archetype keeps its share figure', () => {
  expect(archetypeFigure({ name: 'Night Shift Architect', hourly: zeros, nightShare: 0.42 })).toEqual({ fig: '42%', after: '9 PM to 4 AM', night: true });
});
