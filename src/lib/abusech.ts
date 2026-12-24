/** Helpers for the abuse.ch APIs (ThreatFox, MalwareBazaar, URLhaus). Free key: https://auth.abuse.ch */

/** One abuse.ch Auth-Key works for every service, so URLHAUS_KEY is the shared fallback. */
export function abuseChKey(specific: 'THREATFOX_AUTH_KEY' | 'MALWAREBAZAAR_AUTH_KEY' | 'URLHAUS_AUTH_KEY'): string | undefined {
  return process.env[specific] || process.env.URLHAUS_KEY || undefined;
}

/** ThreatFox IOC fields OSIRIS reads. */
export interface ThreatFoxIoc {
  ioc?: string;
  ioc_type?: string;
  malware?: string;
  malware_printable?: string;
  first_seen?: string;
  threat_type?: string;
}

/** IPv4 addresses from ThreatFox "ip:port" indicators, one per address, at most `limit`. */
export function threatFoxIps(iocs: ThreatFoxIoc[], limit: number): { ip: string; port: number; ioc: ThreatFoxIoc }[] {
  const byIp = new Map<string, { ip: string; port: number; ioc: ThreatFoxIoc }>();
  for (const ioc of iocs) {
    if (byIp.size >= limit) break;
    const m = ioc.ioc_type === 'ip:port' ? /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(ioc.ioc ?? '') : null;
    if (m && !byIp.has(m[1])) byIp.set(m[1], { ip: m[1], port: Number(m[2]), ioc });
  }
  return [...byIp.values()];
}
