import { describe, it, expect } from 'vitest';
import { buildCsp, makeNonce, API_CSP } from './csp';

const directive = (csp: string, name: string) =>
  csp.split('; ').find((d) => d.startsWith(name + ' ')) ?? '';

describe('buildCsp', () => {
  it('allows scripts only by nonce, never inline (issue #93)', () => {
    const csp = buildCsp('abc123', false);
    const script = directive(csp, 'script-src');
    expect(script).toContain("'nonce-abc123'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(directive(csp, 'script-src-attr')).toBe("script-src-attr 'none'");
    expect(directive(csp, 'object-src')).toBe("object-src 'none'");
  });

  it("adds 'unsafe-eval' and websockets only in development", () => {
    const csp = buildCsp('n', true);
    expect(directive(csp, 'script-src')).toContain("'unsafe-eval'");
    expect(directive(csp, 'connect-src')).toContain('wss:');
  });
});

describe('makeNonce', () => {
  it('returns 128 random bits, different every call', () => {
    const a = makeNonce();
    expect(atob(a)).toHaveLength(16);
    expect(makeNonce()).not.toBe(a);
  });
});

it('API responses may not run or frame anything', () => {
  expect(API_CSP).toContain("default-src 'none'");
  expect(API_CSP).toContain("frame-ancestors 'none'");
});
