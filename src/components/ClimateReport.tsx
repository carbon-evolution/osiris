'use client';

import { useState, type ReactNode } from 'react';
import type { ClimateHistory, ClimateNow, Point } from '@/lib/climateReport';

/**
 * OSIRIS — climate and water report for the right-clicked point (#153). Loaded on
 * demand: a new place uses a few hundred of Open-Meteo's free daily calls.
 */

const W = 420, H = 90, L = 34, B = 14, T = 6;

/** Line chart with the lowest and highest value on the y axis and the first and last label below. */
function Chart({ points, color, unit, name, band }: { points: Point[]; color: string; unit: string; name: string; band?: { low: number; high: number }[] }) {
  if (points.length < 2) return null;
  const ys = [...points.map(([, v]) => v), ...(band ?? []).flatMap((b) => [b.low, b.high])];
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const x = (i: number) => L + (i / (points.length - 1)) * (W - L - 4);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const line = (v: number[]) => v.map((p, i) => `${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(' ');
  const text = { fontSize: 10, fill: 'var(--text-primary)', fontFamily: 'monospace' };
  const [first, last] = [points[0], points[points.length - 1]];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${name}: ${first[1]} ${unit} in ${first[0]}, ${last[1]} ${unit} in ${last[0]}, lowest ${lo}, highest ${hi}`}>
      <line x1={L} x2={W - 4} y1={H - B} y2={H - B} stroke="var(--text-muted)" strokeWidth={0.5} />
      {band && <polygon points={`${line(band.map((b) => b.high))} ${line(band.map((b) => b.low)).split(' ').reverse().join(' ')}`} fill={color} opacity={0.25} />}
      <polyline points={line(points.map(([, v]) => v))} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
      <text x={L - 4} y={y(hi) + 7} textAnchor="end" style={text}>{hi}</text>
      <text x={L - 4} y={y(lo)} textAnchor="end" style={text}>{lo}</text>
      <text x={L} y={H - 3} style={text}>{first[0]}</text>
      <text x={W - 4} y={H - 3} textAnchor="end" style={text}>{last[0]}</text>
    </svg>
  );
}

function Section({ title, summary, children }: { title: string; summary: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-mono font-bold text-[var(--text-primary)]">{title}</div>
      <div className="text-[11px] text-[var(--text-primary)] leading-relaxed">{summary}</div>
      {children}
    </div>
  );
}

const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
const avg = (p: Point[]) => p.reduce((a, [, v]) => a + v, 0) / p.length;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function load<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export default function ClimateReport({ lat, lng }: { lat: number; lng: number }) {
  // undefined = not asked or still loading, null = failed
  const [asked, setAsked] = useState(false);
  const [now, setNow] = useState<ClimateNow | null | undefined>();
  const [past, setPast] = useState<ClimateHistory | null | undefined>();

  const start = () => {
    const q = `lat=${lat.toFixed(1)}&lng=${lng.toFixed(1)}`;
    setAsked(true); setNow(undefined); setPast(undefined);
    void load<ClimateNow>(`/api/climate?${q}`).then(setNow);
    void load<ClimateHistory>(`/api/climate/history?${q}`).then(setPast);
  };

  if (!asked) {
    return (
      <button onClick={start} className="w-full py-2 rounded border border-[var(--border-primary)] text-[11px] font-mono text-[var(--text-primary)] hover:bg-[var(--hover-accent)]">
        Load climate and water report
      </button>
    );
  }

  const y = past?.yearly;
  const rise = y && y.length >= 60 ? avg(y.slice(-10)) - avg(y.filter(([k]) => k >= '1951' && k <= '1980')) : null;
  const changes = past?.projection.map((p) => p.change) ?? [];
  const e = now?.ensemble;
  const sea = now?.sea;
  const seaNow: [string, number | undefined, string][] = sea ? [
    ['water', sea.now.temperature, '°C'], ['waves', sea.now.waveHeight, 'm'], ['wave period', sea.now.wavePeriod, 's'],
    ['swell', sea.now.swellHeight, 'm'], ['current', sea.now.currentSpeed, 'km/h'],
  ] : [];

  return (
    <div className="space-y-3 pt-3 border-t border-[var(--border-primary)]">
      {past === undefined && <p className="text-[11px] text-[var(--text-primary)]">Loading temperature since 1940…</p>}
      {past === null && <p className="text-[11px] text-[var(--text-primary)]">Temperature history did not load. Open-Meteo’s free hourly limit may be used up; try again later.</p>}
      {y && y.length > 1 && (
        <Section title="Air temperature, yearly mean (°C)" summary={rise === null ? null : <>Last 10 years against 1951–1980: <b>{signed(rise)} °C</b></>}>
          <Chart points={y} color="#C62828" unit="°C" name="Yearly mean air temperature" />
        </Section>
      )}
      {past && past.monthlyNormal.length === 12 && (
        <Section title="Normal year, 1991–2020 (°C)" summary={null}>
          <Chart points={past.monthlyNormal.map((v, i) => [MONTHS[i], v])} color="#C62828" unit="°C" name="Normal monthly temperature" />
        </Section>
      )}
      {changes.length > 0 && (
        <Section title="Climate projection" summary={<>2041–2050 against 2011–2020: <b>{signed(Math.min(...changes))} to {signed(Math.max(...changes))} °C</b> in {changes.length} climate models</>} />
      )}

      {now === undefined && <p className="text-[11px] text-[var(--text-primary)]">Loading outlook, sea, air, sun and river…</p>}
      {now === null && <p className="text-[11px] text-[var(--text-primary)]">Outlook, sea, air, sun and river did not load. Open-Meteo’s free hourly limit may be used up; try again later.</p>}
      {now && typeof now.elevation === 'number' && <Section title="Height above sea level" summary={`${Math.round(now.elevation)} m`} />}
      {e && e.length > 1 && (
        <Section title="Next 14 days, daily mean (°C)" summary={`Band: full range of ${e[0].members} forecasts. Line: the middle one.`}>
          <Chart points={e.map((d) => [d.day, d.mid])} band={e} color="#E65100" unit="°C" name="Forecast temperature" />
        </Section>
      )}
      {now?.seasonal && now.seasonal.length > 0 && (
        <Section title="Next months, against normal" summary={now.seasonal.map((m) => `${MONTHS[Number(m.month.slice(5)) - 1]} ${m.mean.toFixed(1)} °C (${signed(m.anomaly)})`).join(' · ')} />
      )}
      {sea && (
        <Section title={`Sea${sea.distanceKm > 5 ? `, ${sea.distanceKm} km away` : ''}`} summary={seaNow.filter(([, v]) => v !== undefined).map(([k, v, u]) => `${k} ${v} ${u}`).join(' · ')}>
          <Chart points={sea.monthlyTemperature} color="#0277BD" unit="°C" name="Monthly sea temperature" />
        </Section>
      )}
      {now?.river && (
        <Section title="River flow in this area (m³/s)" summary={<>Now {now.river.now}, average {now.river.mean}. Highest in the last 10 years: {now.river.highest[1]} on {now.river.highest[0]}. Highest forecast in the next 30 days: <b>{now.river.forecastHigh[1]}</b> on {now.river.forecastHigh[0]}.</>}>
          <Chart points={now.river.monthly} color="#1565C0" unit="m³/s" name="Monthly river flow" />
        </Section>
      )}
      {now?.pm25 && now.pm25.length > 1 && (
        <Section title="PM2.5, monthly mean (µg/m³)" summary={null}><Chart points={now.pm25} color="#6A1B9A" unit="µg/m³" name="Monthly PM2.5" /></Section>
      )}
      {now?.solar && now.solar.length > 1 && (
        <Section title="Solar energy, monthly mean (kWh/m² a day)" summary={null}><Chart points={now.solar} color="#B26A00" unit="kWh/m²" name="Monthly solar energy" /></Section>
      )}
      {now && now.failed.length > 0 && <p className="text-[11px] text-[var(--text-primary)]">Did not load: {now.failed.join(', ')}.</p>}
      <p className="text-[10px] text-[var(--text-secondary)]">
        Model values for an area of roughly 5 to 45 km, not station readings. Source:{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" className="underline">Open-Meteo</a> (ERA5, ECMWF, CMIP6, Copernicus CAMS and GloFAS), CC BY 4.0.
      </p>
    </div>
  );
}
