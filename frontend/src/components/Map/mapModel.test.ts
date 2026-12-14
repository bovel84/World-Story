import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import { RegionFeatureIndex, diffRegionFeatures, parseRegionGeometry, objectIconFor, objectIsVisible, objectMinZoom, objectQualifiesAtZoom, DEFAULT_MAP_FILTERS, buildMapSearchIndex, searchMap, fixedCityCoordinate, resolveMapObjectCoordinate, regionLabelVisible, REGION_LABEL_BUDGET, INFRASTRUCTURE_OBJECT_TYPES } from './mapModel';

const geometry = { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 0]]] };
const region = (id: string, overrides: Partial<Region> = {}): Region => ({
  id, name: `Territorio ${id}`, color: '#445566', owner: 'ITA', population: 100,
  gdp: 20, militaryPower: 3, objects: [], borders: [], metadata: {}, status: 'active' as Region['status'],
  geojson: JSON.stringify({ type: 'Feature', geometry, properties: { id: 'untrusted-import-id' } }),
  ...overrides,
});

describe('Incremental game map', () => {
  it('uses canonical IDs, caches unchanged geometry, and ignores statistics/assets in the geographic diff', () => {
    const index = new RegionFeatureIndex();
    const a = region('a');
    const before = index.build([a]);
    const after = index.build([{ ...a, gdp: 900, objects: [{ id: 'army', type: 'army', name: 'Unità', lat: 1, lng: 2 }] }]);
    expect(after.get('a')?.id).toBe('a');
    expect(after.get('a')).toBe(before.get('a'));
    expect(diffRegionFeatures(before, after)).toBeNull();
  });

  it('patches occupation even when ratification keeps the controller, color and geometry', () => {
    const index = new RegionFeatureIndex();
    const before = index.build([region('a', { occupation: { sovereignId: 'AUT', sovereignColor: '#112233' } })]);
    const after = index.build([region('a', { occupation: null })]);
    expect(before.get('a')?.properties).toMatchObject({ sovereignId: 'AUT', occupied: true, sovereignColor: '#112233' });
    expect(after.get('a')?.properties).toMatchObject({ sovereignId: 'ITA', occupied: false, sovereignColor: '#445566' });
    expect(diffRegionFeatures(before, after)?.update).toHaveLength(1);
    expect(before.get('a')?.geometry).toBe(after.get('a')?.geometry);
  });

  it('patches ownership/color without re-uploading borders', () => {
    const index = new RegionFeatureIndex();
    const before = index.build([region('a')], 'ITA');
    const next = index.build([region('a', { owner: 'FRA', color: '#aa1122' })], 'ITA');
    const diff = diffRegionFeatures(before, next)!;
    expect(diff.add).toEqual([]);
    expect(diff.update).toHaveLength(1);
    expect(diff.update![0].newGeometry).toBeUndefined();
    expect(diff.update![0].addOrUpdateProperties).toEqual(expect.arrayContaining([
      { key: 'owner', value: 'FRA' }, { key: 'isPlayer', value: false }, { key: 'color', value: '#aa1122' },
    ]));
  });

  it('handles region creation, deletion, reordering and replacement geometry independently', () => {
    const index = new RegionFeatureIndex();
    const a = region('a'), b = region('b');
    const before = index.build([a, b]);
    expect(diffRegionFeatures(before, index.build([b, a]))).toBeNull();
    const newGeometry = { ...geometry, coordinates: [[[1, 1], [6, 1], [6, 6], [1, 1]]] };
    const next = index.build([region('a', { geojson: JSON.stringify({ type: 'Feature', geometry: newGeometry }) }), region('c')]);
    const diff = diffRegionFeatures(before, next)!;
    expect(diff.remove).toEqual(['b']);
    expect(diff.add?.map(feature => feature.id)).toEqual(['c']);
    expect(diff.update?.[0].newGeometry).toEqual(newGeometry);
  });

  it.each([undefined, '{broken', 'null', '{}', JSON.stringify({ geometry: { type: 'Point', coordinates: [0, 0] } }),
    JSON.stringify({ geometry: { type: 'Polygon', coordinates: [] } }),
    JSON.stringify({ geometry: { type: 'Polygon', coordinates: [[[0, 100], [0, 0], [1, 0], [0, 100]]] } }),
    JSON.stringify({ geometry: { type: 'Polygon', coordinates: [[['bad', 0], [0, 0], [1, 0], ['bad', 0]]] } }),
  ])('skips malformed geometry without losing healthy regions: %s', bad => {
    expect(parseRegionGeometry(bad)).toBeNull();
    expect([...new RegionFeatureIndex().build([region('bad', { geojson: bad }), region('ok')]).keys()]).toEqual(['ok']);
  });

  it('accepts multipolygons and evicts an invalidated/deleted feature', () => {
    const multi = JSON.stringify({ geometry: { type: 'MultiPolygon', coordinates: [geometry.coordinates] } });
    expect(parseRegionGeometry(multi)?.type).toBe('MultiPolygon');
    const index = new RegionFeatureIndex();
    const before = index.build([region('a')]);
    expect(diffRegionFeatures(before, index.build([region('a', { geojson: '{}' })]))?.remove).toEqual(['a']);
    index.build([]);
    expect(index.build([region('a')]).get('a')).not.toBe(before.get('a'));
  });

  it('filters future/unknown facilities as well as existing military/port/city types', () => {
    expect(objectIsVisible('army', { ...DEFAULT_MAP_FILTERS, showUnits: false })).toBe(false);
    expect(objectIsVisible('naval_base', { ...DEFAULT_MAP_FILTERS, showPorts: false })).toBe(false);
    expect(objectIsVisible('capital', { ...DEFAULT_MAP_FILTERS, showCities: false })).toBe(false);
    expect(objectIsVisible('future_facility', { ...DEFAULT_MAP_FILTERS, showIndustry: false })).toBe(false);
    expect(objectIsVisible('port', { ...DEFAULT_MAP_FILTERS, showCities: false })).toBe(true);
    // Le opere consegnate dal motore usano gli id reali del catalogo.
    for (const code of ['ft_road', 'ft_university', 'ft_power', 'ft_mine', 'ft_foundry', 'ft_hospital']) {
      expect(INFRASTRUCTURE_OBJECT_TYPES).toContain(code);
      expect(objectIsVisible(code, { ...DEFAULT_MAP_FILTERS, showIndustry: false })).toBe(false);
      expect(objectIsVisible(code, DEFAULT_MAP_FILTERS)).toBe(true);
    }
  });

  it('finds military formations and construction sites, including new live objects', () => {
    const entries = buildMapSearchIndex([region('uige', { objects: [
      { id: 'unit', type: 'mobilization', name: 'Eroi', lat: -7, lng: 15 },
      { id: 'site', type: 'construction_site', name: 'Nuovo porto', lat: -8, lng: 13 },
    ] })]);
    expect(searchMap(entries, 'eroi')[0]).toMatchObject({ regionId: 'uige', point: [15, -7] });
    expect(searchMap(entries, 'eroi')[0].context).toContain('In formazione');
    expect(searchMap(entries, 'nuovo porto')[0].context).toContain('Cantiere');
  });

  it('searches cities, territories and polity names ignoring case/accents; caps results', () => {
    const index = buildMapSearchIndex([region('a', { name: 'Île du Nord', polityName: 'Repubblica Alfa', objects: [
      { id: 'city', type: 'city', name: 'Città Nuova', lat: 3, lng: 2 },
    ] }), region('bad', { geojson: '{}' })]);
    expect(searchMap(index, 'ILE')[0].regionId).toBe('a');
    expect(searchMap(index, ' Citta ')[0].point).toEqual([2, 3]);
    expect(searchMap(index, 'alfa')).toHaveLength(2);
    expect(searchMap(index, 'alfa', 1)).toHaveLength(1);
    expect(searchMap(index, '  ')).toEqual([]);
    expect(searchMap(index, 'missing')).toEqual([]);
  });

  it('entra per gradi con lo zoom: il mondo resta pulito, il dettaglio arriva avvicinandosi', () => {
    // Gerarchia di comparsa: capitali → unità → porti → opere/industria.
    expect(objectMinZoom('capital')).toBeLessThan(objectMinZoom('army'));
    expect(objectMinZoom('army')).toBeLessThan(objectMinZoom('port'));
    expect(objectMinZoom('port')).toBeLessThan(objectMinZoom('factory'));
    // A vista mondo (zoom 1) nessun oggetto è visibile.
    expect(objectQualifiesAtZoom('capital', 1)).toBe(false);
    expect(objectQualifiesAtZoom('army', 1)).toBe(false);
    expect(objectQualifiesAtZoom('factory', 1)).toBe(false);
    // Le metropoli entrano prima delle cittadine minori.
    expect(objectQualifiesAtZoom('city', 2.7, 3)).toBe(true);
    expect(objectQualifiesAtZoom('city', 2.7, 1)).toBe(false);
    expect(objectQualifiesAtZoom('city', 3.2, 1)).toBe(true);
    // Tipi sconosciuti/futuri ricadono sulla soglia dell'industria.
    expect(objectMinZoom('future_facility')).toBe(objectMinZoom('factory'));
    // Viewport mobile: il bias di zoom mostra prima unità e opere, così le
    // icone dei cambiamenti non spariscono su uno schermo stretto.
    expect(objectQualifiesAtZoom('army', 1.4)).toBe(false);
    expect(objectQualifiesAtZoom('army', 1.4, 0, 0.9)).toBe(true);
    expect(objectQualifiesAtZoom('factory', 1.8, 0, 0.9)).toBe(true);
    expect(objectQualifiesAtZoom('factory', 1.8)).toBe(false);
  });

  it('icona personalizzata per cantieri e mobilitazioni in preparazione', () => {
    expect(objectIconFor({ type: 'construction_site', metadata: { plannedType: 'factory' } }).label).toBe('⚙');
    expect(objectIconFor({ type: 'construction_site', metadata: { plannedType: 'naval_base' } }).label).toBe('⚓');
    expect(objectIconFor({ type: 'construction_site', metadata: { plannedType: 'exchange' } }).label).toBe('⇄');
    expect(objectIconFor({ type: 'mobilization', metadata: { plannedType: 'fleet' } }).label).toBe('≋');
    expect(objectIconFor({ type: 'mobilization', metadata: { plannedType: 'battalion' } }).label).toBe('Ⅰ');
    // Fallback: cantiere/leva senza tipo noto mantengono il glifo generico.
    expect(objectIconFor({ type: 'construction_site', metadata: {} }).label).toBe('⋯');
    expect(objectIconFor({ type: 'mobilization' }).label).toBe('↟');
    // Unità e opere operative restano invariate.
    expect(objectIconFor({ type: 'fleet' }).label).toBe('≋');
    expect(objectIconFor({ type: 'airbase' }).label).toBe('✈');
    expect(objectIconFor({ type: 'missile' }).label).toBe('➤');
  });

  it('ogni opera ha un glifo riconoscibile; lo sconosciuto è neutro, non una città', () => {
    const city = objectIconFor({ type: 'city' });
    const neutral = objectIconFor({ type: 'kind_inesistente' });
    // Il ripiego non riusa il puntino bianco delle città: sarebbe una bugia
    // visiva e sparirebbe sulla carta chiara.
    expect(neutral.label).not.toBe(city.label);
    expect(neutral.color).not.toBe(city.color);
    expect(neutral.label).toBe('◇');
    // Anche i tipi legacy non diventano città per omissione.
    for (const type of ['exchange', 'clearing', 'grouping']) {
      expect(objectIconFor({ type }).label, type).not.toBe(city.label);
    }
    // Il sinonimo legacy del cantiere conserva lo stato in preparazione.
    expect(objectIconFor({ type: 'construction' }).label).toBe('⋯');
    // Le famiglie richieste dalla scheda restano distinte fra loro: porto e
    // base navale condividono l'ancora (stessa famiglia), le altre no.
    const labels = ['factory', 'port', 'power_plant', 'university', 'infrastructure']
      .map(type => objectIconFor({ type }).label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(objectIconFor({ type: 'naval_base' }).label).toBe(objectIconFor({ type: 'port' }).label);
  });
});

describe('MAP P1 — integrità geografica, ricerca e gerarchia visiva', () => {
  it('P1.2: accetta solo Polygon con LinearRing chiusi e almeno quattro posizioni', () => {
    const closed = { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]]] };
    const minimum = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1], [0, 0]]] };
    const open = { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 5]]] };
    const tooShort = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 0]]] };

    expect(parseRegionGeometry(JSON.stringify({ geometry: closed }))?.type).toBe('Polygon');
    expect(parseRegionGeometry(JSON.stringify({ geometry: minimum }))?.type).toBe('Polygon');
    expect(parseRegionGeometry(JSON.stringify({ geometry: open }))).toBeNull();
    expect(parseRegionGeometry(JSON.stringify({ geometry: tooShort }))).toBeNull();
  });

  it('P1.2: rifiuta hole aperti e MultiPolygon con anche un solo ring aperto', () => {
    const closedRing = [[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]];
    const openRing = [[1, 1], [2, 1], [2, 2], [1, 2]];
    const polygonWithOpenHole = { type: 'Polygon', coordinates: [closedRing, openRing] };
    const multiWithOpenRing = {
      type: 'MultiPolygon',
      coordinates: [[closedRing], [openRing]],
    };

    expect(parseRegionGeometry(JSON.stringify({ geometry: polygonWithOpenHole }))).toBeNull();
    expect(parseRegionGeometry(JSON.stringify({ geometry: multiWithOpenRing }))).toBeNull();
  });

  it('rifiuta coordinate fuori WGS84 senza ripararle', () => {
    expect(parseRegionGeometry(JSON.stringify({ geometry: {
      type: 'Polygon', coordinates: [[[5000, 0], [0, 0], [1, 0], [5000, 0]]],
    } }))).toBeNull();
    expect(parseRegionGeometry(JSON.stringify({ geometry: {
      type: 'Polygon', coordinates: [[[0, -100], [0, 0], [1, 0], [0, -100]]],
    } }))).toBeNull();
  });

  it('P1.2: una regione con ring aperto non impedisce l\'indicizzazione delle regioni sane', () => {
    const index = new RegionFeatureIndex();
    const features = index.build([
      region('broken', { geojson: JSON.stringify({ geometry: {
        type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 5]]],
      } }) }),
      region('ok'),
    ]);
    expect([...features.keys()]).toEqual(['ok']);
  });

  it('il punto canonico di capitali e città viene dal registro, senza coordinate inventate', () => {
    expect(fixedCityCoordinate('capital', 'ITA', 'Rome')).toEqual([12.48, 41.9]);
    expect(fixedCityCoordinate('city', 'ITA', 'Roma')).toEqual([12.5, 41.9]);
    // Accenti e maiuscole non cambiano il match; il resto è null.
    expect(fixedCityCoordinate('city', 'USA', 'New York')).toEqual([-74.01, 40.71]);
    expect(fixedCityCoordinate('city', 'ITA', 'Città Inventata')).toBeNull();
    expect(fixedCityCoordinate('factory', 'ITA', 'Roma')).toBeNull();
  });

  it('la ricerca include capitali e città anche senza lat/lng nel salvataggio', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', owner: 'ITA', objects: [
        { id: 'cap', type: 'capital', name: 'Rome' },
        { id: 'city', type: 'city', name: 'Roma' },
        { id: 'mystery', type: 'city', name: 'Città Sconosciuta' },
      ],
    })]);
    expect(searchMap(index, 'rome')[0]).toMatchObject({ regionId: 'ita', point: [12.48, 41.9] });
    expect(searchMap(index, 'roma')[0]).toMatchObject({ regionId: 'ita', point: [12.5, 41.9] });
    // Un oggetto non nel registro non ottiene un punto arbitrario.
    expect(searchMap(index, 'sconosciuta')).toEqual([]);
  });

  it('P1.1: le coordinate canoniche di una città vincono sullo snapshot stale', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', objects: [{ id: 'roma', type: 'city', name: 'Roma', lng: 13.10, lat: 42.20 }],
    })]);
    expect(searchMap(index, 'roma')[0]?.point).toEqual([12.5, 41.9]);
  });

  it('P1.1: le coordinate canoniche della capitale vincono sullo snapshot stale', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', objects: [{ id: 'rome', type: 'capital', name: 'Rome', lng: 13.10, lat: 42.20 }],
    })]);
    expect(searchMap(index, 'rome')[0]?.point).toEqual([12.48, 41.9]);
  });

  it('P1.1: un oggetto sconosciuto usa coordinate persistite valide', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', objects: [{ id: 'borgo', type: 'city', name: 'Borgo Nuovo', lng: 12, lat: 44 }],
    })]);
    expect(searchMap(index, 'borgo')[0]?.point).toEqual([12, 44]);
  });

  it('P1.1: longitudini persistite invalide non diventano destinazioni di ricerca', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', objects: [{ id: 'lng-bad', type: 'factory', name: 'Fuori Longitudine', lng: 500, lat: 40 }],
    })]);
    expect(searchMap(index, 'fuori longitudine')).toEqual([]);
  });

  it('P1.1: latitudini persistite invalide non diventano destinazioni di ricerca', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', objects: [{ id: 'lat-bad', type: 'factory', name: 'Fuori Latitudine', lng: 10, lat: 100 }],
    })]);
    expect(searchMap(index, 'fuori latitudine')).toEqual([]);
  });

  it('P1.1: il resolver condiviso applica canonical → raw valido → null', () => {
    expect(resolveMapObjectCoordinate({
      type: 'city', country: 'ITA', name: 'Roma', lng: 13.10, lat: 42.20,
    })).toEqual([12.5, 41.9]);
    expect(resolveMapObjectCoordinate({
      type: 'factory', country: 'ITA', name: 'Fabbrica', lng: 12, lat: 44,
    })).toEqual([12, 44]);
    expect(resolveMapObjectCoordinate({
      type: 'factory', country: 'ITA', name: 'Fabbrica', lng: 181, lat: 44,
    })).toBeNull();
  });

  it('mostra i nomi localizzati ma conserva ricerca, click e coordinate canoniche', () => {
    const index = buildMapSearchIndex([region('ita', {
      flag: 'ITA', owner: 'ITA', objects: [
        { id: 'cap', type: 'capital', name: 'Rome' },
        { id: 'city', type: 'city', name: 'Florence', lng: 11.26, lat: 43.77 },
      ],
    })]);
    // L'etichetta è italiana, l'identità e il punto restano quelli del registro.
    expect(searchMap(index, 'florence')[0]).toMatchObject({
      id: 'ita:city', regionId: 'ita', name: 'Firenze', point: [11.26, 43.77],
    });
    expect(searchMap(index, 'firenze')[0]).toMatchObject({ id: 'ita:city', point: [11.26, 43.77] });
    expect(searchMap(index, 'rome')[0]).toMatchObject({ id: 'ita:cap', name: 'Roma', point: [12.48, 41.9] });
    // Le chiavi del registro non sono cambiate: l'alias non riscrive il dataset.
    expect(fixedCityCoordinate('city', 'ITA', 'Florence')).toBeNull();
    expect(fixedCityCoordinate('city', 'ITA', 'Firenze')).toEqual([11.26, 43.77]);
  });

  it('non italianizza una città omonima di un altro paese', () => {
    const index = buildMapSearchIndex([region('usa', {
      flag: 'USA', owner: 'USA', objects: [{ id: 'rome', type: 'city', name: 'Rome', lng: -85.16, lat: 34.26 }],
    })]);
    expect(searchMap(index, 'rome')[0]).toMatchObject({ id: 'usa:rome', name: 'Rome', point: [-85.16, 34.26] });
  });

  it('normalizza accenti e maiuscole nella ricerca', () => {
    const index = buildMapSearchIndex([region('n', { name: 'Île du Nord', polityName: 'Repubblica Alfa' })]);
    expect(searchMap(index, 'ile')[0].regionId).toBe('n');
    expect(searchMap(index, 'ALFA')[0].regionId).toBe('n');
  });

  it('le province parlano solo da selezionate; le nazioni seguono zoom e budget', () => {
    // Provincia: mai visibile se non selezionata, a qualunque zoom.
    expect(regionLabelVisible({ isProvince: true, selected: false, hovered: false, zoom: 6, area: 50, shown: 0 }).visible).toBe(false);
    expect(regionLabelVisible({ isProvince: true, selected: true, hovered: false, zoom: 2, area: 0.01, shown: 0 }).visible).toBe(true);
    // Regione nazionale: piccola a zoom mondo non parla, a zoom locale sì.
    expect(regionLabelVisible({ isProvince: false, selected: false, hovered: false, zoom: 1.5, area: 20, shown: 0 }).visible).toBe(false);
    expect(regionLabelVisible({ isProvince: false, selected: false, hovered: false, zoom: 2.5, area: 20, shown: 0 }).visible).toBe(true);
    // Budget rispettato; hover e selezione non lo consumano.
    expect(regionLabelVisible({ isProvince: false, selected: false, hovered: false, zoom: 3.5, area: 1, shown: REGION_LABEL_BUDGET }).visible).toBe(false);
    expect(regionLabelVisible({ isProvince: false, selected: false, hovered: false, zoom: 3.5, area: 1, shown: REGION_LABEL_BUDGET - 1 }).visible).toBe(true);
    expect(regionLabelVisible({ isProvince: false, selected: false, hovered: true, zoom: 1, area: 0.1, shown: REGION_LABEL_BUDGET }).visible).toBe(true);
  });
});
