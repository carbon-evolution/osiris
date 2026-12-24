import { describe, expect, it } from 'vitest';
import { hasDay, lastDay } from './temperatureDates';

const now = Date.parse('2026-12-24T05:00:00Z');

describe('temperature dates (#153)', () => {
  it('knows the range of each source', () => {
    expect(hasDay('noaa-coraltemp', '1985-01-01', now)).toBe(true);
    expect(hasDay('noaa-coraltemp', '1984-12-31', now)).toBe(false);
    expect(hasDay('open-meteo', '1940-01-02', now)).toBe(true);
    expect(lastDay('noaa-coraltemp', now)).toBe('2026-12-21');
    expect(hasDay('noaa-coraltemp', '2026-12-21', now)).toBe(true);
    expect(hasDay('noaa-coraltemp', '2026-12-22', now)).toBe(false);
  });
  it.each(['2023-02-30', '2023-13-01', '../../etc', '2023-1-1', '', '0198-01-01'])('refuses %j', (d) => {
    expect(hasDay('noaa-coraltemp', d, now)).toBe(false);
  });
  it('refuses an unknown source', () => {
    expect(hasDay('nope', '2020-01-01', now)).toBe(false);
    expect(hasDay('constructor', '2020-01-01', now)).toBe(false);
  });
});
