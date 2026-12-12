import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import { MapView } from './MapView';
import { StaticGeoMap } from './StaticGeoMap';

/**
 * La data del gioco non è un dettaglio del solo renderer WebGL: il ripiego
 * statico e il legacy SVG devono applicare la stessa regola. Una
 * `completedDate` futura rispetto al gioco non prova che l'opera sia finita.
 */
const region = (objects: Region['objects']): Region => ({
  id: 'ITA1', name: 'Toscana', owner: 'ITA', flag: 'ITA', polityName: 'Italia',
  color: '#609f87', population: 1_000_000, gdp: 300, militaryPower: 30,
  objects, borders: [], status: 'active', metadata: {},
  svgPath: 'M0 0L100 0L100 100L0 100Z',
  geojson: JSON.stringify({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [
    [[10, 40], [11, 40], [11, 41], [10, 41], [10, 40]],
  ] } }),
} as Region);

const road = (completedDate: string) => ({
  id: 'road-1', type: 'ft_road', name: 'Strada provinciale', lat: 43, lng: 11,
  metadata: { status: 'operational', completedDate },
});

describe('opere — data futura e data del gioco su tutti i renderer', () => {
  it('il ripiego statico non anticipa un completamento futuro', () => {
    const regions = [region([road('2026-12-01')] as Region['objects'])];
    const before = renderToStaticMarkup(<StaticGeoMap regions={regions}
      playerPolityId="ITA" currentDate="2026-06-01" />);
    expect(before).toContain('Strada provinciale');
    expect(before).toContain('Opera esistente e operativa');
    expect(before).not.toContain('Completata il');

    const after = renderToStaticMarkup(<StaticGeoMap regions={regions}
      playerPolityId="ITA" currentDate="2027-01-01" />);
    expect(after).toContain('Completata il 1 dic 2026');
  });

  it('il legacy SVG applica la stessa regola nel titolo accessibile', () => {
    const regions = [region([road('2026-12-01')] as Region['objects'])];
    const before = renderToStaticMarkup(<MapView regions={regions} currentDate="2026-06-01" />);
    expect(before).toContain('Strada provinciale — Toscana · Opera esistente e operativa');
    expect(before).not.toContain('Completata il');

    const after = renderToStaticMarkup(<MapView regions={regions} currentDate="2027-01-01" />);
    expect(after).toContain('Completata il 1 dic 2026');
  });
});
