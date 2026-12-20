import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const clients: EventEmitter[] = [];
vi.mock('ioredis', () => ({
  default: class extends EventEmitter {
    constructor() { super(); clients.push(this); }
  },
}));

afterEach(() => vi.restoreAllMocks());

describe('getRedis() while Redis is unreachable', () => {
  it('logs each outage once, without connection details', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getRedis } = await import('./redis');
    getRedis();
    const [client] = clients;
    // An AggregateError (localhost over IPv4 and IPv6) has an empty message, only a code.
    const refused = Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' });
    client.emit('error', refused);
    client.emit('error', refused);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('ECONNREFUSED');

    client.emit('ready');
    client.emit('error', new Error('connect failed for redis://user:hunter2@db'));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1][0])).not.toContain('hunter2');
  });
});
