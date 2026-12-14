'use client';

import { motion } from 'framer-motion';
import { LAND_RAMP, rampGradient, SEA_RAMP, type Ramp } from '@/lib/temperatureRamps';

/**
 * OSIRIS — temperature colorbar legend.
 *
 * One bar per active scale: sea (NOAA ERDDAP BlueWhiteRed, −2…40 °C, current SST) and
 * land (−40…45 °C, today's daily mean). Stops come from src/lib/temperatureRamps.ts,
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

export default function TempLegend({ sea, land }: { sea: boolean; land: boolean }) {
  if (!sea && !land) return null;
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 10 }}
      transition={{ duration: 0.3 }}
      className="glass-panel px-3 py-2 pointer-events-auto select-none"
      style={{ width: 220 }}
    >
      {sea && <Bar label="SEA TEMPERATURE · °C" ramp={SEA_RAMP} ticks={[0, 10, 20, 30, 40]} />}
      {land && <Bar label="LAND · TODAY'S MEAN · °C" ramp={LAND_RAMP} ticks={[-40, -20, 0, 20, 40]} />}
      <div className="mt-1 text-[8px] font-mono tracking-wide text-[var(--text-muted)]">
        Right-click the map for a point reading
      </div>
    </motion.div>
  );
}
