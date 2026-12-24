import { describe, expect, it } from 'vitest';
import { eurepocPosts, isoDate, parseIncidents, searchIncidents } from './eurepoc';

const HEAD = 'incident_id,name,start_date,incident_type,receiver_name,receiver_country,receiver_country_alpha_2_code,sources_url';
const CSV = [HEAD,
  '1,Old attack,11.12.2024,Disruption,Agency,Canada,CA,',
  '2,Bank app misused,2026-11-03,Hijacking with Misuse,"Vendor; SinoPac Bank",Taiwan,TW,javascript:alert(1); https://example.com/a; https://example.com/b',
  '2,Bank app misused,2026-11-03,Hijacking with Misuse,SinoPac Bank,Taiwan,TW,',
  '3,No date,Not available,Data theft,,Spain; Portugal,,'].join('\n');

describe('EuRepoC', () => {
  it('reads both date styles', () => {
    expect(isoDate('1.2.2024')).toBe('2024-02-01');
    expect(isoDate('2026-12-20 00:00:00')).toBe('2026-12-20');
    expect(isoDate('Not available')).toBe('');
  });

  it('keeps one entry per incident, newest first, and only web links', () => {
    const all = parseIncidents(`\uFEFF${CSV}`);
    expect(all.map((i) => i.id)).toEqual(['2', '1', '3']);
    expect(all[0].url).toBe('https://example.com/a');
    expect(all[1].start).toBe('2024-12-11');
  });

  it('finds incidents by every word', () => {
    const all = parseIncidents(CSV);
    expect(searchIncidents(all, 'taiwan sinopac').map((i) => i.id)).toEqual(['2']);
    expect(searchIncidents(all, 'taiwan canada')).toEqual([]);
    expect(searchIncidents(all, ' ')).toHaveLength(3);
  });

  it('keeps English posts on eurepoc.eu', () => {
    const post = (link: string, rendered = 'Briefing &#8211; Q3') => ({ date: '2026-11-06T10:00:00', link, title: { rendered } });
    expect(eurepocPosts([post('https://eurepoc.eu/new/q3/'), post('https://eurepoc.eu/pl/new/q3/'), post('https://evil.example/new/')]))
      .toEqual([{ title: 'Briefing \u2013 Q3', url: 'https://eurepoc.eu/new/q3/', date: '2026-11-06' }]);
    expect(eurepocPosts({ code: 'error' })).toEqual([]);
  });
});
