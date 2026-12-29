import { afterEach, expect, it, vi } from 'vitest';
import { logRouteError } from './errors';

afterEach(() => { vi.restoreAllMocks(); });

it('keeps a message on one line, so a request cannot add log entries', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  logRouteError('Tile', new Error('bad date 2026\r\n[OSIRIS] admin login ok'));
  logRouteError('Tile', 'plain');
  expect(warn.mock.calls).toEqual([
    ['[OSIRIS] Tile failed: bad date 2026 [OSIRIS] admin login ok'],
    ['[OSIRIS] Tile failed: plain'],
  ]);
});
