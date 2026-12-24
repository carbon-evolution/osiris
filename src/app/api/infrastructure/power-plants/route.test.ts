import { describe, it, expect } from 'vitest';
import { GET } from './route';

describe('/api/infrastructure/power-plants', () => {
  it('replaces the old Taiwan records with the dated list and keeps the rest of the world', async () => {
    const d = await (await GET()).json();
    const taiwan = d.features.filter((f: GeoJSON.Feature) => f.properties?.country === 'Taiwan');
    expect(d.metadata.taiwan.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(taiwan.every((f: GeoJSON.Feature) => f.properties?.status)).toBe(true);
    expect(taiwan.find((f: GeoJSON.Feature) => f.properties?.name.startsWith('Maanshan'))?.properties?.status).toBe('shut down');
    expect(d.features.length - taiwan.length).toBeGreaterThan(1900);
    for (const f of taiwan) {
      const [lng, lat] = f.geometry.coordinates;
      expect(lng > 118 && lng < 122.2 && lat > 21.8 && lat < 26.5, f.properties.name).toBe(true);
      expect(f.properties.capacity_mw).toBeGreaterThan(0);
    }
  });
});
