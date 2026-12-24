'use client';

import { motion } from 'framer-motion';
import { datasetByKey, MAP_DATASETS } from '@/lib/airQuality';

/**
 * OSIRIS — air quality legend, shown while the layer is on. The menu picks which
 * dataset colours the city dots; the bands come from src/lib/airQuality.ts, the
 * same module the map colours with.
 */
export default function AirLegend({ active, metric, onMetric }: { active: boolean; metric: string; onMetric: (key: string) => void }) {
  const d = datasetByKey(metric);
  if (!active || !d?.bands) return null;
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="glass-panel px-3 py-2 pointer-events-auto select-none"
      style={{ width: 220 }}
    >
      <label className="hud-label mb-1 block" htmlFor="air-metric">AIR QUALITY · COLOUR BY</label>
      <select
        id="air-metric"
        value={metric}
        onChange={(e) => onMetric(e.target.value)}
        className="w-full mb-2 px-1.5 py-1 rounded border border-[var(--border-primary)] bg-[var(--bg-panel-solid)] text-[11px] font-mono text-[var(--text-primary)] cursor-pointer"
      >
        {MAP_DATASETS.map((m) => <option key={m.key} value={m.key}>{m.label}{m.unit && ` (${m.unit})`}</option>)}
      </select>
      {d.bands.map(([max, level, color], i, all) => (
        <div key={level} className="flex items-center gap-1.5 text-[10px] font-mono text-[var(--text-primary)] leading-4">
          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0 border border-[#06080F]" style={{ backgroundColor: color }} />
          <span className="flex-1">{level}</span>
          <span className="tabular-nums">{max === Infinity ? `over ${Math.round(all[i - 1][0])}` : `to ${d.key === 'uv_index' ? Math.floor(max) : max}`}</span>
        </div>
      ))}
      <div className="mt-1 text-[9px] font-mono text-[var(--text-secondary)] leading-3">
        Scale: {d.scale}. Model values: Open-Meteo / Copernicus CAMS.
      </div>
    </motion.div>
  );
}
