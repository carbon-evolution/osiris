import { describe, expect, it } from 'vitest';
import { distanceKm, highest, meanBy, memberRange, monthlyNormal } from './climateReport';

const time = ['2020-01-01', '2020-01-02', '2020-02-01', '2021-01-01'];

describe('climate report numbers (#153)', () => {
  it('averages by month or year, ignores gaps and drops thin periods', () => {
    expect(meanBy(time, [10, 20, null, 5], 7, 1)).toEqual([['2020-01', 15], ['2021-01', 5]]);
    expect(meanBy(time, [10, 20, 0, 5], 4, 2)).toEqual([['2020', 10]]);
    expect(meanBy(time, undefined, 4, 1)).toEqual([]);
  });
  it('gives a normal year only when every month has data', () => {
    const days = Array.from({ length: 12 }, (_, i) => `2000-${String(i + 1).padStart(2, '0')}-15`);
    expect(monthlyNormal([...days, '2021-01-15'], [...days.map((_, i) => i), 99], 1991, 2020)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(monthlyNormal(time, [1, 1, 1, 1], 1991, 2020)).toEqual([]);
  });
  it('takes low, middle and high over all ensemble members only', () => {
    expect(memberRange({ time: ['d1', 'd2'], t: [3, null], t_member01: [1, null], t_member02: [9, null], other: [99, 99] }, 't'))
      .toEqual([{ day: 'd1', low: 1, mid: 3, high: 9, members: 3 }]);
  });
  it('finds the highest value and distances', () => {
    expect(highest(['a', 'b', 'c'], [-3, null, -1])).toEqual(['c', -1]);
    expect(highest(['a'], [null])).toBeNull();
    expect(distanceKm(25.05, 121.53, 22.63, 120.3)).toBeCloseTo(296, -1);
  });
});
