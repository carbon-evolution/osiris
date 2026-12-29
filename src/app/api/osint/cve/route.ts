import { withQueryCache } from '@/lib/feeds/serve';
import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/ssrf-guard';
import { storedCve, type StoredCve } from '@/lib/storedIntel';

// Only the fields read from a MITRE CVE 5.0 record.
interface CvssMetric {
  baseScore?: number;
  vectorString?: string;
  baseSeverity?: string;
}

interface MitreCveRecord {
  cveMetadata?: { cveId?: string; datePublished?: string; dateUpdated?: string };
  containers?: {
    cna?: {
      descriptions?: { lang?: string; value?: string }[];
      metrics?: {
        cvssV3_1?: CvssMetric;
        cvssV3_0?: CvssMetric;
        cvssV31?: CvssMetric;
        cvssV2_0?: CvssMetric;
        cvssV2?: CvssMetric;
      }[];
      problemTypes?: { descriptions?: { cweId?: string; description?: string }[] }[];
      references?: { url?: string }[];
      affected?: { vendor?: string; product?: string; versions?: { version?: string }[] }[];
    };
  };
}

/**
 * How likely it is to be exploited: EPSS score (0-1) and the date CISA listed it as
 * exploited. Read from the local store; without one, EPSS comes from FIRST's API and
 * the CISA date is left out.
 */
async function exploitation(cve: string, stored: StoredCve) {
  let { epss, epss_percentile } = stored;
  if (epss === undefined) {
    try {
      const res = await fetch(`https://api.first.org/data/v1/epss?cve=${encodeURIComponent(cve)}`, { signal: AbortSignal.timeout(5000) });
      const row = res.ok ? (await res.json()).data?.[0] : undefined;
      if (row && Number.isFinite(Number(row.epss))) { epss = Number(row.epss); epss_percentile = Number(row.percentile); }
    } catch { /* the score is an extra */ }
  }
  return {
    ...(epss !== undefined ? { epss, epss_percentile } : {}),
    ...(stored.kev_added ? { kev_added: stored.kev_added } : {}),
  };
}

const severityOf = (cvss: number | null) => (cvss === null ? null : cvss >= 9 ? 'CRITICAL' : cvss >= 7 ? 'HIGH' : cvss >= 4 ? 'MEDIUM' : 'LOW');

/** The NVD record the workers stored, used when MITRE and CIRCL can't be reached. */
function fromStore(cve: string, nvd: NonNullable<StoredCve['nvd']>, risk: object) {
  return {
    id: cve.toUpperCase(),
    description: nvd.description || 'No description available.',
    cvss: nvd.cvss,
    severity: severityOf(nvd.cvss),
    references: [],
    published: nvd.published || null,
    source: 'nvd (stored)',
    ...risk,
  };
}

// CVE Intelligence — vulnerability details from MITRE, then CIRCL, then the local store (free, no key)
async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cve = searchParams.get('cve');
  if (!cve) return NextResponse.json({ error: 'Missing cve parameter' }, { status: 400 });

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp, 30, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  // Validate CVE format (CVE-YYYY-NNNNN)
  if (!/^CVE-\d{4}-\d{4,}$/i.test(cve)) {
    return NextResponse.json({ error: 'Invalid CVE format. Expected: CVE-YYYY-NNNNN' }, { status: 400 });
  }

  const stored = await storedCve(cve);
  const risk = exploitation(cve.toUpperCase(), stored);

  try {
    const res = await fetch(`https://cveawg.mitre.org/api/cve/${encodeURIComponent(cve.toUpperCase())}`, {
      signal: AbortSignal.timeout(8000),
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      // Fallback to CIRCL
      try {
        const circlRes = await fetch(`https://cve.circl.lu/api/cve/${encodeURIComponent(cve.toUpperCase())}`, {
          signal: AbortSignal.timeout(8000),
          headers: { 'Accept': 'application/json' },
        });
        if (circlRes.ok) {
          const data = await circlRes.json();
          return NextResponse.json({
            id: data.id || cve.toUpperCase(),
            description: data.summary || 'No description available.',
            cvss: data.cvss ?? null,
            cvss_vector: data.cvss_vector || null,
            references: (data.references || []).slice(0, 5),
            published: data.Published || null,
            modified: data.Modified || null,
            cwe: data.cwe || null,
            source: 'circl',
            ...await risk,
          });
        }
      } catch { /* fall through */ }

      if (stored.nvd) return NextResponse.json(fromStore(cve, stored.nvd, await risk));

      return NextResponse.json({
        id: cve.toUpperCase(),
        description: 'CVE details could not be retrieved at this time.',
        cvss: null,
        references: [],
        source: 'unavailable',
        ...await risk,
      });
    }

    const data: MitreCveRecord = await res.json();

    // Parse the CVE 5.0 JSON format from MITRE
    const cna = data.containers?.cna;
    const description = cna?.descriptions?.find((d) => d.lang === 'en')?.value
      || cna?.descriptions?.[0]?.value
      || 'No description available.';

    // Extract CVSS from metrics
    let cvss: number | null = null;
    let cvss_vector: string | null = null;
    let severity: string | null = null;

    const metrics = cna?.metrics;
    if (metrics) {
      for (const m of metrics) {
        const v31 = m.cvssV3_1 || m.cvssV3_0 || m.cvssV31;
        if (v31) {
          cvss = v31.baseScore ?? null;
          cvss_vector = v31.vectorString ?? null;
          severity = v31.baseSeverity ?? null;
          break;
        }
        const v2 = m.cvssV2_0 || m.cvssV2;
        if (v2) {
          cvss = v2.baseScore ?? null;
          cvss_vector = v2.vectorString ?? null;
          break;
        }
      }
    }

    // Extract CWE
    const problemTypes = cna?.problemTypes;
    let cwe: string | null = null;
    if (problemTypes?.[0]?.descriptions?.[0]) {
      cwe = problemTypes[0].descriptions[0].cweId || problemTypes[0].descriptions[0].description || null;
    }

    // Extract references
    const references = (cna?.references || []).slice(0, 5).map((r) => r.url);

    // Extract affected products
    const affected = (cna?.affected || []).slice(0, 5).map((a) => ({
      vendor: a.vendor || 'Unknown',
      product: a.product || 'Unknown',
      versions: (a.versions || []).slice(0, 3).map((v) => v.version).filter(Boolean),
    }));

    return NextResponse.json({
      id: data.cveMetadata?.cveId || cve.toUpperCase(),
      description,
      cvss,
      cvss_vector,
      severity: severity || severityOf(cvss),
      cwe,
      affected,
      references,
      published: data.cveMetadata?.datePublished || null,
      modified: data.cveMetadata?.dateUpdated || null,
      source: 'mitre',
      ...await risk,
    });
  } catch {
    if (stored.nvd) return NextResponse.json(fromStore(cve, stored.nvd, await risk));
    return NextResponse.json({ error: 'CVE lookup failed' }, { status: 500 });
  }
}

export const GET = withQueryCache('osint/cve', 86400000, ['cve'], _GET);
