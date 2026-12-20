import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { register } from './instrumentation';

describe('server start-up (#139)', () => {
  const before = net.getDefaultAutoSelectFamilyAttemptTimeout();
  afterEach(() => {
    net.setDefaultAutoSelectFamilyAttemptTimeout(before);
    vi.unstubAllEnvs();
  });

  it('gives distant hosts time to connect', async () => {
    net.setDefaultAutoSelectFamilyAttemptTimeout(250); // Node's default
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await register();
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBeGreaterThanOrEqual(2000);
  });
});
