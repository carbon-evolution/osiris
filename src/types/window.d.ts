import type { OsirisIntelEntity } from '@/lib/dashboard/types';

/**
 * Globals the map puts on window so its popup buttons (data-osiris-* attributes,
 * handled by a delegated click listener in OsirisMap) can reach React state and
 * map methods.
 */
declare global {
  interface Window {
    /** page.tsx: open the entity graph (or camera) for a popup's entity. */
    openOsirisIntel?: (entity: OsirisIntelEntity) => void;
    /** OsirisMap: draw / hide the historical track of an aircraft. */
    showFlightTrack?: (icao24: string) => Promise<void>;
    hideFlightTrack?: () => void;
    /** OsirisMap: demo-mode globe spin interval. */
    _globeSpinTimer?: ReturnType<typeof setInterval>;
  }
}

export {};
