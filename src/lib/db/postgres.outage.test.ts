import { describe, expect, it, vi } from 'vitest';
import { getPool } from './postgres';

describe('getPool()', () => {
  it('survives an idle connection dropping', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = Object.assign(new Error('terminating connection'), { code: '57P01' });
    expect(() => getPool().emit('error', err, {} as never)).not.toThrow();
    expect(warn.mock.calls[0][0]).toContain('57P01');
    warn.mockRestore();
  });
});
