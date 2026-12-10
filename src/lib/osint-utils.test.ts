import { describe, it, expect } from 'vitest';
import {
  parseIPv4, isPrivateOrReserved, ipToNumber, numberToIp, calculateSubnetStart,
  classifyDevice, assessRisk, batchFetch,
} from './osint-utils';

describe('parseIPv4 / isPrivateOrReserved (sweep input validation)', () => {
  it('parses dotted quads and rejects out-of-range or malformed input', () => {
    expect(parseIPv4('8.8.4.4')).toEqual([8, 8, 4, 4]);
    for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', 'a.b.c.d', ' 1.2.3.4', '1.2.3.4/24', '']) {
      expect(parseIPv4(bad)).toBeNull();
    }
  });

  it.each([
    '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '100.64.0.1',
    '169.254.169.254', '224.0.0.1', '255.255.255.255', '0.1.2.3',
  ])('%s is private/reserved', (ip) => expect(isPrivateOrReserved(parseIPv4(ip)!)).toBe(true));

  it.each(['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1', '192.169.0.1'])(
    '%s is public', (ip) => expect(isPrivateOrReserved(parseIPv4(ip)!)).toBe(false),
  );
});

describe('ip arithmetic', () => {
  it('round-trips through numbers without sign problems', () => {
    expect(ipToNumber([255, 255, 255, 255])).toBe(0xffffffff);
    expect(ipToNumber([192, 0, 2, 1])).toBe(3221225985);
    expect(numberToIp(3221225985)).toBe('192.0.2.1');
    expect(numberToIp(ipToNumber([203, 0, 113, 77]))).toBe('203.0.113.77');
  });

  it('computes the network address for a CIDR', () => {
    const n = ipToNumber([203, 0, 113, 77]);
    expect(numberToIp(calculateSubnetStart(n, 24))).toBe('203.0.113.0');
    expect(numberToIp(calculateSubnetStart(n, 28))).toBe('203.0.113.64');
    expect(numberToIp(calculateSubnetStart(n, 32))).toBe('203.0.113.77');
  });
});

describe('classifyDevice', () => {
  it.each([
    [[554], [], [], 'Camera/DVR'],
    [[80], ['cpe:/h:hikvision:ds-2cd'], [], 'Camera/DVR'],
    [[9100], [], [], 'Printer'],
    [[1883], [], [], 'IoT Device'],
    [[], [], ['IoT'], 'IoT Device'],
    [[5060], [], [], 'VoIP/SIP'],
    [[443], ['cpe:/o:mikrotik:routeros'], [], 'Router/Switch'],
    [[6379], [], [], 'Database'],
    [[587], [], [], 'Mail Server'],
    [[53], [], [], 'DNS Server'],
    [[21], [], [], 'FTP Server'],
    [[1194], [], [], 'VPN Gateway'],
    [[3389], [], [], 'Windows Workstation'],
    [[22], [], [], 'Linux Server'],
    [[22, 443], [], [], 'Web Server'],
    [[], [], [], 'Unknown Host'],
  ])('ports %j cpes %j tags %j -> %s', (ports, cpes, tags, type) => {
    expect(classifyDevice(ports, cpes, tags).device_type).toBe(type);
  });

  it('tolerates missing arrays from upstream', () => {
    const r = classifyDevice(undefined as unknown as number[], undefined as unknown as string[], undefined as unknown as string[]);
    expect(r.device_type).toBe('Unknown Host');
  });
});

describe('assessRisk', () => {
  it('ranks by known CVEs, then risky services, then exposure', () => {
    expect(assessRisk({ vulns: ['a', 'b', 'c', 'd', 'e', 'f'] })).toBe('CRITICAL');
    expect(assessRisk({ vulns: ['CVE-2024-1'] })).toBe('HIGH');
    expect(assessRisk({ ports: [23] })).toBe('MEDIUM');
    expect(assessRisk({ ports: [1, 2, 3, 4, 5, 6] })).toBe('LOW');
    expect(assessRisk({ ports: [443] })).toBe('INFO');
    expect(assessRisk({})).toBe('INFO');
  });
});

describe('batchFetch', () => {
  it('keeps result order, respects the concurrency cap and reports progress', async () => {
    let active = 0;
    let peak = 0;
    const progress: number[] = [];
    const urls = ['a', 'b', 'c', 'd', 'e'];
    const out = await batchFetch(urls, 2, async (u) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, u === 'a' ? 10 : 1));
      active--;
      return u === 'c' ? null : u.toUpperCase();
    }, (d) => progress.push(d));
    expect(out).toEqual(['A', 'B', null, 'D', 'E']);
    expect(peak).toBe(2);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
  });
});
