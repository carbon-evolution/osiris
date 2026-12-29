import { NextResponse } from 'next/server';
import { withQueryCache } from '@/lib/feeds/serve';
import { guardRequest } from '@/lib/guard';
import { meanBy, monthlyNormal, round, type ClimateHistory } from '@/lib/climateReport';
import { openMeteo, parsePlace } from '../openMeteo';
import { logRouteError } from '@/lib/errors';

/**
 * OSIRIS — Temperature since 1940 and projected change to 2050 for one place (#153).
 * Open-Meteo archive (ERA5 reanalysis) and climate API (CMIP6 models). Keyless.
 * One new place is charged about 380 of the 10,000 free calls a day, so the answer is
 * kept for 30 days and the panel only asks for it on demand.
 */
const MODELS = ['MRI_AGCM3_2_S', 'EC_Earth3P_HR', 'CMCC_CM2_VHR4'];
const VAR = 'temperature_2m_mean';

async function _GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const place = parsePlace(searchParams.get('lat'), searchParams.get('lng'));
  if (!place) return NextResponse.json({ error: 'lat and lng required, with at most one decimal' }, { status: 400 });
  const blocked = await guardRequest(req, 'climate/history', 6);
  if (blocked) return blocked;

  try {
    const lastYear = new Date().getUTCFullYear() - 1;
    const decade = (from: string, to: string) =>
      openMeteo('climate-api', 'climate', { ...place, start_date: `${from}-01-01`, end_date: `${to}-12-31`, models: MODELS.join(','), daily: VAR }, 79);
    const [past, before, after] = await Promise.all([
      openMeteo('archive-api', 'archive', { ...place, start_date: '1940-01-02', end_date: `${lastYear}-12-31`, daily: VAR, timezone: 'auto' }, 225),
      decade('2011', '2020'),
      decade('2041', '2050'),
    ]);
    const time = past.daily?.time ?? [];
    const decadeMean = (r: typeof before, model: string) => {
      const years = meanBy(r.daily?.time ?? [], r.daily?.[`${VAR}_${model}`], 4, 360, 3);
      return years.length >= 9 ? years.reduce((a, [, v]) => a + v, 0) / years.length : null;
    };
    const body: ClimateHistory = {
      yearly: meanBy(time, past.daily?.[VAR], 4, 360, 2),
      monthlyNormal: monthlyNormal(time, past.daily?.[VAR], 1991, 2020),
      projection: MODELS.flatMap((model) => {
        const a = decadeMean(before, model);
        const b = decadeMean(after, model);
        return a === null || b === null ? [] : [{ model, change: round(b - a) }];
      }),
    };
    if (body.yearly.length === 0) throw new Error('no temperature history returned');
    return NextResponse.json(body);
  } catch (error) {
    logRouteError('Climate history', error);
    return NextResponse.json({ error: 'Climate history unavailable' }, { status: 502 });
  }
}

export const GET = withQueryCache('climate-history', 2592000000, ['lat', 'lng'], _GET);
