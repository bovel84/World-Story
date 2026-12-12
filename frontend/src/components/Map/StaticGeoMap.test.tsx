import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import { StaticGeoMap } from './StaticGeoMap';

const square = (west: number, south: number): string => JSON.stringify({
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [[[west, south], [west + 1, south], [west + 1, south + 1], [west, south + 1], [west, south]]],
  },
});

const region = (index: number): Region => ({
  id: `r${index}`,
  name: `Provincia ${index}`,
  owner: 'ITA',
  color: '#315f87',
  population: 100,
  gdp: 10,
  militaryPower: 1,
  objects: [],
  borders: [],
  metadata: {},
  geojson: square(index % 10, 40 + Math.floor(index / 10)),
} as Region);

describe('etichette della mappa statica', () => {
  it('con più di 24 province mostra comunque il nome della regione selezionata', () => {
    const regions = Array.from({ length: 30 }, (_, index) => region(index));
    const html = renderToStaticMarkup(<StaticGeoMap regions={regions} selectedRegionId="r7" />);
    const labels = html.match(/data-static-region-label=/g) ?? [];
    expect(labels).toHaveLength(1);
    expect(html).toContain('data-static-region-label="r7"');
  });

  it('sotto la soglia mantiene le etichette ordinarie e nessun doppione', () => {
    const regions = Array.from({ length: 3 }, (_, index) => region(index));
    const html = renderToStaticMarkup(<StaticGeoMap regions={regions} />);
    expect(html.match(/data-static-region-label=/g)).toHaveLength(3);
  });

  it('un focus ampio non aggira il tetto: una sola etichetta, tutte le province evidenziate', () => {
    const regions = Array.from({ length: 30 }, (_, index) => region(index));
    const html = renderToStaticMarkup(<StaticGeoMap regions={regions}
      focusRegionRequest={{ regionIds: regions.map(item => item.id), requestId: 2 }} />);
    expect(html.match(/data-static-region-label=/g) ?? []).toHaveLength(1);
    expect(html).toContain('data-static-region-label="r0"');
    expect(html.match(/<path[^>]+stroke="#ffffff"/g) ?? []).toHaveLength(30);
  });

  it('con una selezione reale il focus ampio non aggiunge altre etichette', () => {
    const regions = Array.from({ length: 30 }, (_, index) => region(index));
    const html = renderToStaticMarkup(<StaticGeoMap regions={regions} selectedRegionId="r12"
      focusRegionRequest={{ regionIds: regions.map(item => item.id), requestId: 3 }} />);
    expect(html.match(/data-static-region-label=/g) ?? []).toHaveLength(1);
    expect(html).toContain('data-static-region-label="r12"');
    expect(html.match(/<path[^>]+stroke="#ffffff"/g) ?? []).toHaveLength(30);
  });
});
