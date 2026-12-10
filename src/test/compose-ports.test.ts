import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Guards docs/ASSURANCE.md gap 9 (issue #97): every port a compose file
// publishes must be bound to loopback by default, so nothing is reachable from
// the network unless the operator opts in (OSIRIS_BIND / OSIRIS_PROXY_BIND).

const root = path.resolve(__dirname, '../..');
const FILES = ['docker-compose.yml', 'backend/docker-compose.data.yml'];

/** Port mappings per service, from `ports:` blocks and inline `ports: [...]` lists. */
function publishedPorts(yaml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let service: string | null = null;
  let inServices = false;
  let portsIndent = -1;
  for (const line of yaml.split('\n')) {
    if (/^\S/.test(line)) {
      inServices = line.startsWith('services:');
      service = null;
      portsIndent = -1;
      continue;
    }
    if (!inServices) continue;
    const svc = line.match(/^ {2}([\w-]+):\s*$/);
    if (svc) {
      service = svc[1];
      portsIndent = -1;
      continue;
    }
    if (!service) continue;
    const inline = line.match(/^(\s*)ports:\s*\[(.*)\]\s*$/);
    if (inline) {
      const items = [...inline[2].matchAll(/"([^"]+)"/g)].map(m => m[1]);
      out.set(service, [...(out.get(service) ?? []), ...items]);
      continue;
    }
    const block = line.match(/^(\s*)ports:\s*$/);
    if (block) {
      portsIndent = block[1].length;
      continue;
    }
    if (portsIndent >= 0) {
      const item = line.match(/^(\s*)-\s*"?([^"#]+?)"?\s*$/);
      if (item && item[1].length > portsIndent) {
        out.set(service, [...(out.get(service) ?? []), item[2]]);
      } else if (line.trim() && !line.trim().startsWith('#')) {
        portsIndent = -1;
      }
    }
  }
  return out;
}

/** Host-address part of a "host:published:container" mapping, with ${VAR:-default} resolved to its default. */
function hostAddress(mapping: string): string | null {
  const resolved = mapping.replace(/\$\{[A-Z_]+:-([^}]*)\}/g, '$1');
  const parts = resolved.split(':');
  return parts.length === 3 ? parts[0] : null;
}

describe.each(FILES)('%s', (file) => {
  const ports = publishedPorts(readFileSync(path.join(root, file), 'utf8'));

  it('publishes at least one port (parser sanity check)', () => {
    expect([...ports.values()].flat().length).toBeGreaterThan(0);
  });

  it('binds every published port to 127.0.0.1 by default', () => {
    for (const [service, mappings] of ports) {
      for (const m of mappings) {
        expect({ service, mapping: m, host: hostAddress(m) }).toEqual({ service, mapping: m, host: '127.0.0.1' });
      }
    }
  });
});

describe('docker-compose.yml', () => {
  const yaml = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');

  it('gives the intel sidecar no host port (the app uses the compose network)', () => {
    expect(publishedPorts(yaml).has('osiris-intel')).toBe(false);
  });

  it('pins every image by digest', () => {
    const images = [...yaml.matchAll(/^\s*image:\s*(\S+)/gm)].map(m => m[1]);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('parser recognises an unbound mapping as such', () => {
    expect(hostAddress('3000:3000')).toBeNull();
    expect(hostAddress('${OSIRIS_BIND:-0.0.0.0}:${OSIRIS_PORT:-3000}:3000')).toBe('0.0.0.0');
  });
});
