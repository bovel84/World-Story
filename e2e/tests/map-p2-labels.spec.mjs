/**
 * Task C P2 — etichette localizzate e collisioni unificate (390 / 1280 px).
 * ======================================================================
 * Fixture reale del frontend (API mockate): la stessa scena contiene città
 * italiane e una città americana omonima, due città sovrapposte e un reparto
 * sopra una di esse. Verifica che:
 *   - «Rome» diventi «Roma» solo con evidenza ITA, mai negli USA;
 *   - nazioni e città usino una sola decisione di collisione basata su rect;
 *   - il pittogramma del reparto protegga il testo senza stringere il tocco;
 *   - il ripiego SVG usi gli stessi alias, senza runtime mappa aggiuntivo.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME } from '../mock-api.mjs';

const polygon = (west, south, east, north) => JSON.stringify({ type: 'Feature', properties: {}, geometry: {
  type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
} });
const territory = (id, name, color, geojson, owner, polityName, objects = [], metadata = {}) => ({
  id, name, polityName, owner, flag: owner, color, geojson, objects,
  population: 1000000, militaryPower: 30, gdp: 300, borders: [], status: 'active', metadata,
});
const city = (id, name, lng, lat, pop) => ({ id, type: 'city', name, lng, lat, pop });
const unit = (id, polityId, regionId, patch = {}) => ({
  id, polityId, armyId: `army-${polityId.toLowerCase()}`, name: id,
  personnel: 8430, equipment: { rifles: 5000 }, monthlyNeeds: { fuel: 1, weapons: 2, food: 3 },
  readiness: 0.62, status: 'operational', regionId, regionName: regionId,
  updatedDate: '1951-02-01', legacyDerived: false, order: 'defend', frontId: null, ...patch,
});

const OBJECTS = [
  city('roma-a', 'Rome', 10, 45, 8),
  // Stesso punto: la collisione deve sceglierne una sola, senza tagliare parole.
  city('roma-b', 'Rome', 10.02, 45.02, 2),
  city('firenze', 'Florence', 11.25, 43.77, 6),
];
const game = {
  ...MOCK_GAME,
  players: [{ id: 'player', regionId: 'ITA1', polityId: 'ITA', name: 'Player' }],
  world: { ...MOCK_GAME.world, regions: {
    ITA1: territory('ITA1', 'Rome', '#609f87', polygon(5, 40, 15, 50), 'ITA', 'Italy', OBJECTS),
    FRA1: territory('FRA1', 'France', '#8ba6c9', polygon(0, 42, 5, 48), 'FRA', 'France'),
    // La città americana si chiama Rome: non è Roma e deve restare «Rome».
    USA1: territory('USA1', 'Washington', '#c08d76', polygon(-80, 35, -70, 45), 'USA', 'United States of America', [
      city('us-rome', 'Rome', -75, 40, 5),
    ]),
    GNB1: territory('GNB1', 'Guinea Bissue', '#b7a06a', polygon(-16, 11, -13, 13), 'GNB', 'Guinea-Bissau'),
  } },
};
const UNITS = [unit('ita-alpha', 'ITA', 'ITA1')];

// Fixture dedicata al ciclo reale nascondi→mostra: una provincia senza
// etichette di paese concorrenti (owner neutrale) e un'area che a zoom mondo
// non supera la soglia di visibilità.
const labelStateGame = {
  ...MOCK_GAME,
  players: [{ id: 'player', regionId: 'ITA1', polityId: 'ITA', name: 'Player' }],
  world: { ...MOCK_GAME.world, regions: {
    ITA1: territory('ITA1', 'Rome', '#609f87', polygon(5, 40, 15, 50), 'ITA', 'Italy', [city('roma-a', 'Rome', 10, 45, 8)]),
    MEDIUM: territory('MEDIUM', 'Toscana', '#8fae90', polygon(20, 43, 21, 44), 'neutral', 'Neutral'),
  } },
};
const labelStateUnits = [unit('ita-alpha', 'ITA', 'ITA1')];

async function installStoreBridge(page) {
  await page.addInitScript(() => {
    const moduleUrl = (pattern) => performance.getEntriesByType('resource')
      .map(entry => entry.name).filter(url => pattern.test(url)).at(-1);
    window.__wsAppModules = async () => {
      if (!window.__wsAppModulesCache) {
        const gameUrl = moduleUrl(/\/src\/stores\/gameStore\.ts(\?|$)/) || '/src/stores/gameStore.ts';
        const uiUrl = moduleUrl(/\/src\/stores\/uiStore\.ts(\?|$)/) || '/src/stores/uiStore.ts';
        const [gameModule, uiModule] = await Promise.all([import(gameUrl), import(uiUrl)]);
        window.__wsAppModulesCache = { useGameStore: gameModule.useGameStore, useUIStore: uiModule.useUIStore };
      }
      return window.__wsAppModulesCache;
    };
  });
}

async function openMap(page, { webgl = true, fixtureGame = game, units = UNITS } = {}) {
  installMockApi(page);
  await installStoreBridge(page);
  if (!webgl) await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return /^webgl|experimental-webgl/.test(type) ? null : getContext.call(this, type, ...args);
    };
  });
  await page.route('**/api/games/*/military/units', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ units }) }));
  await page.route('**/api/games/*/military/fronts', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fronts: [] }) }));
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.evaluate(async fixtureGame => {
    if (!window.__staticFixture) {
      await import('/src/components/Map/MapboxMapView.tsx');
      const mapUrl = performance.getEntriesByType('resource').map(entry => entry.name)
        .find(url => /\/maplibre-gl\.js(?:\?|$)/.test(url));
      if (!mapUrl) throw new Error('MapLibre module not loaded');
      const { default: maplibre } = await import(mapUrl);
      const addSource = maplibre.Map.prototype.addSource;
      maplibre.Map.prototype.addSource = function (id, source) {
        if (id === 'regions') window.__testMap = this;
        return addSource.call(this, id, source);
      };
    }
    const { useGameStore, useUIStore } = await window.__wsAppModules();
    useGameStore.setState({
      currentWorld: fixtureGame.world, currentGame: fixtureGame,
      selectedCountry: 'ITA', selectedRegion: null,
    });
    useUIStore.setState({ currentView: 'game', activeModule: 'none' });
  }, fixtureGame);
  if (webgl) {
    await expect(page.getByRole('searchbox', { name: 'Cerca territorio o città' })).toBeEnabled();
    // Attende l'inquadratura iniziale del territorio del giocatore: i jumpTo
    // dei test non devono essere sovrascritti dal fit del primo mount.
    await expect.poll(() => page.evaluate(() => window.__testMap?.getZoom() ?? 0)).toBeGreaterThan(2.5);
  } else await expect(page.locator('.static-geo-map-canvas')).toBeVisible();
}

const label = (page, id) => page.locator(`.openpax-object-label[data-object-label-id="${id}"]`);
const country = (page, owner) => page.locator(`.openpax-country-label[data-owner="${owner}"]`);

async function box(locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('elemento senza box misurabile');
  return b;
}

async function visibleLabelOpacity(locator) {
  return locator.evaluate(el => getComputedStyle(el).opacity);
}

for (const width of [390, 1280]) {
  test(`MAP LABELS / ${width}px — alias con ISO, collisione unica e Pittogramma protetto`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await openMap(page, { webgl: true });
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();

    // A vista ampia le nazioni inglesi sono localizzate, senza toccare il codice.
    await page.evaluate(() => window.__testMap.jumpTo({ center: [7, 45], zoom: 2.0 }));
    await expect(country(page, 'ITA')).toContainText('Italia');
    await expect(country(page, 'FRA')).toContainText('Francia');
    // L'opacità è quella dipinta dal browser, non lo stile scritto dal codice:
    // qui la regione rappresentativa non è etichettata, quindi il nome del
    // paese è davvero acceso.
    await page.evaluate(() => window.__testMap.jumpTo({ center: [-75, 40], zoom: 1.6 }));
    await expect.poll(() => visibleLabelOpacity(country(page, 'USA'))).toBe('1');

    await page.evaluate(() => window.__testMap.jumpTo({ center: [11, 43], zoom: 5.2 }));
    // La città italiana è localizzata.
    await expect(label(page, 'roma-a')).toContainText('Roma');
    await expect(label(page, 'firenze')).toContainText('Firenze');

    // La città americana si chiama Rome: resta Rome, non diventa Roma.
    await page.evaluate(() => window.__testMap.jumpTo({ center: [-75, 40], zoom: 5.2 }));
    await expect(label(page, 'us-rome')).toContainText('Rome');
    expect(await label(page, 'us-rome').evaluate(el => el.textContent || '')).not.toContain('…');
    await page.evaluate(() => window.__testMap.jumpTo({ center: [11, 43], zoom: 5.2 }));

    // Le due città sullo stesso punto non possono mostrare due testi sovrapposti.
    const aOpacity = await visibleLabelOpacity(label(page, 'roma-a'));
    const bOpacity = await visibleLabelOpacity(label(page, 'roma-b'));
    expect([aOpacity, bOpacity].filter(value => value !== '0').length).toBeLessThanOrEqual(1);

    // Un reparto sullo stesso punto: il testo non copre il pittogramma, ma il
    // bottone di tocco resta 44×44 (nessuna hitbox ridotta).
    const face = await box(page.locator('[data-unit-id="ita-alpha"] .military-counter-visual'));
    const unitButton = await box(page.locator('[data-unit-id="ita-alpha"]'));
    expect(unitButton.width).toBeGreaterThanOrEqual(44);
    expect(unitButton.height).toBeGreaterThanOrEqual(44);
    for (const id of ['roma-a', 'roma-b']) {
      const node = label(page, id);
      if (await visibleLabelOpacity(node) === '0') continue;
      const r = await box(node);
      const overlaps = r.x < face.x + face.width && r.x + r.width > face.x
        && r.y < face.y + face.height && r.y + r.height > face.y;
      expect(overlaps, `${id} copre il pittogramma del reparto`).toBe(false);
    }

    // Nessun testo troncato a metà parola: il contenuto DOM resta quello intero.
    for (const id of ['roma-a', 'firenze']) {
      const text = await label(page, id).evaluate(el => el.textContent || '');
      expect(text).not.toContain('…');
      expect(text.trim()).not.toBe('');
    }
    expect(errors).toEqual([]);
  });
}

test('MAP LABELS / hide→show reale — zoom e selezione riaccendono l’etichetta provincia', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await openMap(page, { webgl: true, fixtureGame: labelStateGame, units: labelStateUnits });

  const medium = page.locator('.openpax-map-label[data-region-id="MEDIUM"]');
  await expect(medium).toHaveCount(1);

  // Zoom mondo: l'area non basta, l'etichetta viene spenta davvero.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [20.5, 43.5], zoom: 2.0 }));
  await expect.poll(() => medium.evaluate(el => getComputedStyle(el).display)).toBe('none');

  // La selezione reale (clic sulla provincia) deve riaccenderla senza
  // ricreare il marker.
  const point = await page.evaluate(() => {
    const map = window.__testMap;
    const projected = map.project([20.5, 43.5]);
    const rect = map.getCanvas().getBoundingClientRect();
    return { x: rect.left + projected.x, y: rect.top + projected.y };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('[data-map-context="region"][data-map-context-id="MEDIUM"]')).toBeVisible();
  await expect.poll(() => medium.evaluate(el => getComputedStyle(el).display)).not.toBe('none');
  await expect(medium).toBeVisible();

  // Deseleziona, torna alla vista mondo e poi avvicinati: la soglia di zoom
  // deve riaccendere la stessa etichetta rimasta nel DOM.
  await page.getByRole('button', { name: 'Chiudi contesto mappa' }).click();
  await page.evaluate(() => window.__testMap.jumpTo({ center: [20.5, 43.5], zoom: 2.0 }));
  await expect.poll(() => medium.evaluate(el => getComputedStyle(el).display)).toBe('none');
  await page.evaluate(() => window.__testMap.jumpTo({ center: [20.5, 43.5], zoom: 3.2 }));
  await expect.poll(() => medium.evaluate(el => getComputedStyle(el).display)).not.toBe('none');
  await expect(medium).toBeVisible();
  expect(errors).toEqual([]);
});

test('MAP LABELS / 390px — ripiego SVG: stessi alias, nessun runtime mappa in più', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 900 });
  await openMap(page, { webgl: false });
  const svg = page.locator('.static-geo-map-canvas');
  await expect(svg).toBeVisible();
  const labels = svg.locator('text[data-static-region-label]');
  await expect(labels.filter({ hasText: 'Roma' })).toHaveCount(1);
  await expect(labels.filter({ hasText: 'Guinea-Bissau' })).toHaveCount(1);
  await expect(svg).not.toContainText('Guinea Bissue');
  // Il ripiego è HTML/SVG: nessun canvas WebGL e nessuna seconda mappa.
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  expect(errors).toEqual([]);
});
