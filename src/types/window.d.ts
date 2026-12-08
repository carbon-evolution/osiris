import type { OsirisIntelEntity } from '@/lib/dashboard/types';

/**
 * Globals the map puts on window so the HTML of its popups (inline onclick
 * handlers) can reach React state and map methods.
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
