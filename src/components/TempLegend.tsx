'use client';

import { motion } from 'framer-motion';
import TempDate from './TempDate';
import type { TempLayer } from '@/lib/temperatureLayers';
import { LAND_RAMP, rampGradient, SEA_RAMP, type Ramp } from '@/lib/temperatureRamps';

/**
 * OSIRIS — temperature colorbar legend.
 *
 * One bar per active scale: sea (−2…33 °C, same colour family as land, #119) and land (UDEL-style, −40…50 °C:
 * Open-Meteo daily mean air temperature and/or NASA MODIS daytime ground temperature). Stops come from src/lib/temperatureRamps.ts,
 * the same module the server renders with, so the legend always matches the map (#113).
 * A one-line hint points to the existing right-click point readout.
 */

function Bar({ label, ramp, ticks }: { label: string; ramp: Ramp; ticks: number[] }) {
  const min = ramp[0][0];
  const span = ramp[ramp.length - 1][0] - min;
  return (
    <div className="mb-1">
      <div className="hud-label mb-1">{label}</div>
      <div
        className="w-full rounded-sm"
        style={{ height: 10, background: rampGradient(ramp), boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.12)' }}
      />
      <div className="relative mt-1 h-3">
        {ticks.map((t) => (
          <span
            key={t}
            className="absolute text-[8px] font-mono text-[var(--text-muted)] -translate-x-1/2"
            style={{ left: `${((t - min) / span) * 100}%` }}
          >
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function TempLegend({ layers, date, onDate, drawn }: { layers: readonly TempLayer[]; date: string; onDate: (date: string) => void; drawn: Record<string, 'ready' | 'failed'> }) {
  const sea = layers.some((l) => l.domain === 'ocean');
  const land = layers.some((l) => l.source === 'open-meteo');
  const landSurface = layers.some((l) => l.source === 'nasa-modis-lst');
  if (!sea && !land && !landSurface) return null;
  const landLabel = land && landSurface ? 'LAND (AIR / GROUND) · °C' : landSurface ? 'LAND SURFACE (DAYTIME) · °C' : date ? 'LAND AIR · DAILY MEAN · °C' : "LAND AIR · TODAY'S MEAN · °C";
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 10 }}
      transition={{ duration: 0.3 }}
      className="glass-panel px-3 py-2 pointer-events-auto select-none"
      style={{ width: 220 }}
    >
      {sea && <Bar label="SEA SURFACE · °C" ramp={SEA_RAMP} ticks={[0, 10, 20, 30]} />}
      {(land || landSurface) && <Bar label={landLabel} ramp={LAND_RAMP} ticks={[-40, -20, 0, 20, 40]} />}
      <div className="mt-1 text-[8px] font-mono tracking-wide text-[var(--text-muted)]">
        Right-click the map for a point reading
      </div>
      <TempDate key={layers.map((l) => l.source).join()} layers={layers} date={date} onDate={onDate} drawn={drawn} />
    </motion.div>
  );
}
