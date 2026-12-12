/**
 * MAP — marker compatti nella vista panoramica (390 px e desktop)
 * =================================================================
 * La mappa reale (frontend Vite + API mockate) deve mostrare glifi piccoli a
 * vista mondo senza perdere tocco, identità e dettaglio:
 *
 *   - reparti: faccia dipinta ≤21×17 a zoom 2.05/2.45, bottone 44×44 invariato;
 *   - fronti: faccia dipinta ≤28×23, bersaglio ≥44 px, nome completo nascosto
 *     nella panoramica ma ancora nell'aria-label e nel dettaglio;
 *   - città/opere/asset: glifo ridotto, marker ancora cliccabile (click nativo);
 *   - zoom ravvicinato (≥5): i simboli crescono ma non superano l'impronta
 *     precedente (31×23 unità, 54×44 fronte, 1.4× oggetti).
 *
 * Le misure sono `getBoundingClientRect` reali (nessuna ispezione del CSS).
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME } from '../mock-api.mjs';

const polygon = (west, south, east, north) => JSON.stringify({ type: 'Feature', properties: {}, geometry: {
  type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
} });
const territory = (id, name, color, geojson, owner, polityName, objects = []) => ({
  id, name, polityName, owner, flag: owner, color, geojson, objects,
  population: 1000000, militaryPower: 30, gdp: 300, borders: [], status: 'active', metadata: {},
});

const unit = (id, polityId, regionId, patch = {}) => ({
  id, polityId, armyId: `army-${polityId.toLowerCase()}`, name: id,
  personnel: 8430, equipment: { rifles: 5000 }, monthlyNeeds: { fuel: 1, weapons: 2, food: 3 },
  readiness: 0.62, status: 'operational', regionId, regionName: regionId,
  updatedDate: '1951-02-01', legacyDerived: false, order: 'defend', frontId: null, ...patch,
});

const FRONT = {
  id: 'F1', name: 'ITA–AUT', attackerPolityId: 'ITA', defenderPolityId: 'AUT',
  regionIds: ['ITA1', 'ITA2'], status: 'active', objectiveRegionId: 'ITA1',
  attackerPressure: 0.63, defenderPressure: 0.48, momentumPolityId: 'ITA',
  createdDate: '1951-01-01', updatedDate: '1951-02-01',
};

// Città e opera nella stessa provincia ma lontane dall'anchor del reparto:
// percorsi di rendering distinti con la stessa intenzione panoramica.
const OBJECTS = [
  { id: 'citta-alfa', type: 'city', name: 'Città Alfa', lat: 43, lng: 0.5, pop: 6 },
  { id: 'fabbrica-alfa', type: 'factory', name: 'Fabbrica Alfa', lat: 42.5, lng: 9.5 },
];

// Reparti legacy (non sostituiti da unità persistenti): servono a misurare le
// decorazioni del marker oggetto ridotto. Uno proprio (ITA, bordo bianco) e uno
// straniero (HUN, bordo del proprietario), lontani dagli oggetti già misurati.
const LEGACY_OWN_ARMY = { id: 'army-legacy-ita', type: 'army', name: 'Armata Alfa', lat: 48, lng: 18 };
const LEGACY_OTHER_ARMY = { id: 'army-legacy-hun', type: 'army', name: 'Armata Ungherese', lat: 48, lng: 38 };

const game = {
  ...MOCK_GAME,
  players: [{ id: 'player', regionId: 'ITA1', polityId: 'ITA', name: 'Player' }],
  world: { ...MOCK_GAME.world, regions: {
    ITA1: territory('ITA1', 'Pianura', '#609f87', polygon(0, 40, 10, 50), 'ITA', 'Italia', OBJECTS),
    ITA2: territory('ITA2', 'Costa', '#7fb3a0', polygon(10, 40, 20, 50), 'ITA', 'Italia', [LEGACY_OWN_ARMY]),
    AUT1: territory('AUT1', 'Tirolo', '#c08d76', polygon(20, 40, 30, 50), 'AUT', 'Austria'),
    HUN1: territory('HUN1', 'Ungheria', '#8f8fc0', polygon(30, 40, 40, 50), 'HUN', 'Ungheria', [LEGACY_OTHER_ARMY]),
  } },
};

const UNITS = [unit('ita-alpha', 'ITA', 'ITA1'), unit('aut-alpha', 'AUT', 'AUT1')];

const WORLD_ASSETS = {
  canonical: true,
  resources: [{
    id: 'dep-coal-ita', resourceId: 'coal', resourceName: 'Carbone', regionId: 'ITA1',
    accessibility: 'open', known: true, knownQuantity: { resourceId: 'coal', baseUnits: '80000' },
  }],
  facilities: [],
};

// Refresh tematico: un secondo giacimento arriva mentre camera e layer restano
// fermi. I marker vengono ricreati dalla nuova fotografia.
const WORLD_ASSETS_REFRESHED = {
  canonical: true,
  resources: [
    WORLD_ASSETS.resources[0],
    {
      id: 'dep-iron-ita', resourceId: 'iron', resourceName: 'Ferro', regionId: 'ITA1',
      accessibility: 'open', known: true, knownQuantity: { resourceId: 'iron', baseUnits: '50000' },
    },
  ],
  facilities: [],
};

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

async function openCompactMap(page, { assetPayload = () => WORLD_ASSETS } = {}) {
  installMockApi(page);
  await installStoreBridge(page);
  await page.route('**/api/games/*/military/units', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ units: UNITS }) }));
  await page.route('**/api/games/*/military/fronts', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fronts: [FRONT] }) }));
  await page.route('**/api/games/*/map-assets', async route => {
    const body = assetPayload();
    // Il refresh tematico arriva dopo gli altri feed dello snapshot: è la corsa
    // reale in cui i marker vengono ricreati a camera ferma, senza un nuovo
    // aggiornamento di visibilità che li raggiunga.
    if (body === WORLD_ASSETS_REFRESHED) await new Promise(resolve => setTimeout(resolve, 600));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.evaluate(async fixtureGame => {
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
    const { useGameStore, useUIStore } = await window.__wsAppModules();
    useGameStore.setState({
      currentWorld: fixtureGame.world, currentGame: fixtureGame,
      selectedCountry: 'ITA', selectedRegion: null,
    });
    useUIStore.setState({ currentView: 'game', activeModule: 'none' });
  }, game);
  await expect(page.getByRole('searchbox', { name: 'Cerca territorio o città' })).toBeEnabled();
}

const counter = (page, id) => page.locator(`[data-unit-id="${id}"]`);
const front = (page, id) => page.locator(`[data-front-id="${id}"]`);
const unitFace = (page, id) => counter(page, id).locator('.military-counter-visual');
const frontFace = (page, id) => front(page, id).locator('.military-front-visual');
const factory = (page) => page.locator('[data-object-id="fabbrica-alfa"]');
const city = (page) => page.locator('[data-object-id="citta-alfa"]');
const resource = (page, id) => page.locator(`[data-map-resource-marker="${id}"]`);

async function measure(locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error('elemento senza box misurabile');
  return { width: box.width, height: box.height };
}

const closeContext = (page) => page.getByRole('button', { name: 'Chiudi contesto mappa' }).click();

test('MAP COMPACT / A — 390 px, zoom 2.05 e 2.45: glifi compatti, tocco e dettaglio intatti', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.05 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'compact');
  await expect(front(page, 'F1')).toHaveAttribute('data-marker-profile', 'compact');

  // Reparto: il bottone resta 44×44, la faccia dipinta entra in 21×17.
  const button = await measure(counter(page, 'ita-alpha'));
  expect(button.width).toBeGreaterThanOrEqual(44);
  expect(button.height).toBeGreaterThanOrEqual(44);
  const face205 = await measure(unitFace(page, 'ita-alpha'));
  expect(face205.width).toBeLessThanOrEqual(21);
  expect(face205.height).toBeLessThanOrEqual(17);
  // A 2.05 il reparto è aggregato per polity: identità e nazionalità restano.
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-unit-polity', 'ITA');

  // Fronte: faccia ≤28×23, bersaglio ≥44, nome completo solo accessibile.
  const frontButton = await measure(front(page, 'F1'));
  expect(frontButton.width).toBeGreaterThanOrEqual(44);
  expect(frontButton.height).toBeGreaterThanOrEqual(44);
  const frontFace205 = await measure(frontFace(page, 'F1'));
  expect(frontFace205.width).toBeLessThanOrEqual(28);
  expect(frontFace205.height).toBeLessThanOrEqual(23);
  await expect(front(page, 'F1')).toHaveAttribute('aria-label', /ITA–AUT/);
  await expect(front(page, 'F1').locator('.military-front-name')).toBeHidden();

  // L'opera entra a ogni zoom: glifo oggetto ridotto dalla stessa scala.
  await expect(factory(page)).toHaveAttribute('data-marker-profile', 'compact');
  const factoryBox = await measure(factory(page));
  expect(factoryBox.width).toBeLessThanOrEqual(10);

  // Zoom 2.45: counter individuale, fronte e unità ancora cliccabili.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.45 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'compact');
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-unit-aggregate', '');
  const face245 = await measure(unitFace(page, 'ita-alpha'));
  expect(face245.width).toBeLessThanOrEqual(21);
  expect(face245.height).toBeLessThanOrEqual(17);
  await counter(page, 'ita-alpha').click();
  await expect(page.locator('[data-map-context="unit"][data-map-context-id="ita-alpha"]')).toBeVisible();
  await closeContext(page);
  await front(page, 'F1').click();
  await expect(page.locator('[data-map-context="front"][data-map-context-id="F1"]')).toBeVisible();
  await closeContext(page);

  // La città compare da zoom 2.6: glifo compatto, stesso percorso dei marker.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.7 }));
  await expect(city(page)).toHaveAttribute('data-marker-profile', 'compact');
  const cityLate = await measure(city(page));
  expect(cityLate.width).toBeLessThanOrEqual(6);

  // Una sola rappresentazione per marker, nessun duplicato introdotto.
  await expect(counter(page, 'ita-alpha')).toHaveCount(1);
  await expect(front(page, 'F1')).toHaveCount(1);

  // Click nativo sull'opera: popup reale, stessa identità (ultima azione:
  // il popup non deve interferire con i clic successivi).
  await factory(page).click();
  await expect(page.locator('.maplibregl-popup')).toContainText('Fabbrica Alfa');
  expect(errors).toEqual([]);
});

test('MAP COMPACT / B — 390 px, zoom 5.2: il dettaglio cresce ma non supera l’impronta precedente', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [5, 45], zoom: 2.45 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'compact');
  const compactUnit = await measure(unitFace(page, 'ita-alpha'));
  const compactFront = await measure(frontFace(page, 'F1'));

  await page.evaluate(() => window.__testMap.jumpTo({ center: [5, 45], zoom: 5.2 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'near');
  await expect(front(page, 'F1')).toHaveAttribute('data-marker-profile', 'near');
  const nearUnit = await measure(unitFace(page, 'ita-alpha'));
  const nearFront = await measure(frontFace(page, 'F1'));
  // Cresce visibilmente…
  expect(nearUnit.width).toBeGreaterThan(compactUnit.width + 4);
  expect(nearUnit.height).toBeGreaterThan(compactUnit.height + 3);
  expect(nearFront.width).toBeGreaterThan(compactFront.width + 12);
  // …ma non oltre l'impronta storica (31×23 unità, 54×44 fronte).
  expect(nearUnit.width).toBeLessThanOrEqual(31);
  expect(nearUnit.height).toBeLessThanOrEqual(23);
  expect(nearFront.width).toBeLessThanOrEqual(54);
  expect(nearFront.height).toBeLessThanOrEqual(44);
  // Il nome del fronte riappare, l'aria-label resta completa.
  await expect(front(page, 'F1').locator('.military-front-name')).toBeVisible();
  await expect(front(page, 'F1')).toHaveAttribute('aria-label', /ITA–AUT/);
  // Il tocco resta un bottone reale a ogni livello.
  const nearButton = await measure(counter(page, 'ita-alpha'));
  expect(nearButton.width).toBeGreaterThanOrEqual(44);
  expect(nearButton.height).toBeGreaterThanOrEqual(44);
  await counter(page, 'ita-alpha').click();
  await expect(page.locator('[data-map-context="unit"][data-map-context-id="ita-alpha"]')).toBeVisible();
  await closeContext(page);
  await front(page, 'F1').click();
  await expect(page.locator('[data-map-context="front"][data-map-context-id="F1"]')).toBeVisible();
  await closeContext(page);
  await expect(counter(page, 'ita-alpha')).toHaveCount(1);
  await expect(front(page, 'F1')).toHaveCount(1);
  // Zoom indietro: nessun marker duplicato o fantasma.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [5, 45], zoom: 2.45 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'compact');
  await expect(counter(page, 'ita-alpha')).toHaveCount(1);
  await expect(front(page, 'F1')).toHaveCount(1);
});

test('MAP COMPACT / C — 390 px: asset tematico con glifo ridotto e click nativo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.45 }));

  const legend = page.locator('.map-legend-toggle');
  if (await legend.getAttribute('aria-expanded') === 'false') await legend.click();
  await page.getByRole('radio', { name: 'Risorse', exact: true }).check();
  await expect(page.locator('.world-map')).toHaveAttribute('data-map-layer', 'resources');

  const marker = resource(page, 'dep-coal-ita');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('data-marker-profile', 'compact');
  const markerBox = await measure(marker);
  // L'area di tocco esistente (18×18 con puntatore fine) non si riduce.
  expect(markerBox.width).toBeGreaterThanOrEqual(18);
  const glyph = marker.locator('.openpax-map-asset-glyph');
  const glyphBox = await measure(glyph);
  expect(glyphBox.width).toBeLessThanOrEqual(14);
  expect(glyphBox.height).toBeLessThanOrEqual(14);
  // L'overlay militare condivide l'anchor della provincia: nascondiamo reparti
  // e fronti (filtro esistente) per provare il click nativo sul marker asset.
  await page.getByRole('checkbox', { name: 'Unità e fronti' }).uncheck();
  await expect(page.locator('[data-unit-id]')).toHaveCount(0);
  if (await legend.getAttribute('aria-expanded') === 'true') await legend.click();
  await marker.click();
  await expect(page.locator('[data-map-context="region"][data-map-context-id="ITA1"]')).toBeVisible();
});

test('MAP COMPACT / D — desktop 1280 px: stessi limiti e click nativo', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.05 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'compact');
  await expect(front(page, 'F1')).toHaveAttribute('data-marker-profile', 'compact');

  const unitFaceBox = await measure(unitFace(page, 'ita-alpha'));
  expect(unitFaceBox.width).toBeLessThanOrEqual(21);
  expect(unitFaceBox.height).toBeLessThanOrEqual(17);
  const frontFaceBox = await measure(frontFace(page, 'F1'));
  expect(frontFaceBox.width).toBeLessThanOrEqual(28);
  expect(frontFaceBox.height).toBeLessThanOrEqual(23);
  const unitButton = await measure(counter(page, 'ita-alpha'));
  expect(unitButton.width).toBeGreaterThanOrEqual(44);
  expect(unitButton.height).toBeGreaterThanOrEqual(44);

  // A zoom 2.7 (ancora panoramico) entrano città e opera: glifo compatto e
  // popup nativo, senza bias mobile su desktop.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.7 }));
  await expect(city(page)).toHaveAttribute('data-marker-profile', 'compact');
  const cityBox = await measure(city(page));
  expect(cityBox.width).toBeLessThanOrEqual(6);
  await expect(factory(page)).toHaveAttribute('data-marker-profile', 'compact');
  const factoryBox = await measure(factory(page));
  expect(factoryBox.width).toBeLessThanOrEqual(10);
  // Anche su desktop il fronte resta un bottone reale e apre il dettaglio.
  await front(page, 'F1').click();
  await expect(page.locator('[data-map-context="front"][data-map-context-id="F1"]')).toBeVisible();
  await closeContext(page);
  await factory(page).click();
  await expect(page.locator('.maplibregl-popup')).toContainText('Fabbrica Alfa');
  expect(errors).toEqual([]);
});

/** Valori usati (non il sorgente CSS): il browser risolve scala e decorazioni. */
const styleOf = (locator, props) => locator.evaluate((el, names) => {
  const style = getComputedStyle(el);
  return Object.fromEntries(names.map(name => [name, style[name]]));
}, props);

test('MAP COMPACT / E — refresh tematico a camera ferma: i marker nuovi nascono già compatti', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let refreshed = false;
  await openCompactMap(page, {
    assetPayload: () => (refreshed ? WORLD_ASSETS_REFRESHED : WORLD_ASSETS),
  });
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.45 }));

  const legend = page.locator('.map-legend-toggle');
  if (await legend.getAttribute('aria-expanded') === 'false') await legend.click();
  await page.getByRole('radio', { name: 'Risorse', exact: true }).check();
  await expect(page.locator('.world-map')).toHaveAttribute('data-map-layer', 'resources');
  await expect(resource(page, 'dep-coal-ita')).toHaveAttribute('data-marker-profile', 'compact');
  if (await legend.getAttribute('aria-expanded') === 'true') await legend.click();

  const cameraBefore = await page.evaluate(() => {
    const map = window.__testMap;
    window.__testMoveEvents = 0;
    map.on('move', () => { window.__testMoveEvents += 1; });
    const center = map.getCenter();
    return { zoom: map.getZoom(), lng: center.lng, lat: center.lat };
  });

  // Il feed tematico arriva DOPO gli altri refresh dello snapshot: nessuna
  // camera, nessun cambio layer, nessun fit. È la corsa che il finding descrive.
  refreshed = true;
  await page.evaluate(async fixtureGame => {
    const { useGameStore } = await window.__wsAppModules();
    useGameStore.setState({ currentGame: { ...fixtureGame, currentTurn: 2 } });
  }, game);

  const fresh = resource(page, 'dep-iron-ita');
  await expect(fresh).toBeVisible();
  // Il marker appena montato deve già avere profilo e scala compatta.
  await expect(fresh).toHaveAttribute('data-marker-profile', 'compact');
  const freshGlyph = await measure(fresh.locator('.openpax-map-asset-glyph'));
  expect(freshGlyph.width).toBeLessThanOrEqual(14);
  expect(freshGlyph.height).toBeLessThanOrEqual(14);
  // Anche i marker ricreati dalla stessa fotografia restano compatti.
  await expect(resource(page, 'dep-coal-ita')).toHaveAttribute('data-marker-profile', 'compact');

  const cameraAfter = await page.evaluate(() => {
    const map = window.__testMap;
    const center = map.getCenter();
    return { zoom: map.getZoom(), lng: center.lng, lat: center.lat, moves: window.__testMoveEvents };
  });
  expect(cameraAfter.zoom).toBeCloseTo(cameraBefore.zoom, 5);
  expect(cameraAfter.lng).toBeCloseTo(cameraBefore.lng, 5);
  expect(cameraAfter.lat).toBeCloseTo(cameraBefore.lat, 5);
  expect(cameraAfter.moves).toBe(0);
});

test('MAP COMPACT / F — reparto legacy: decorazioni ridotte solo in panoramica', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.45 }));

  const other = page.locator('[data-object-id="army-legacy-hun"]');
  await expect(other).toBeVisible();
  await expect(other).toHaveAttribute('data-marker-profile', 'compact');
  const compactOther = await styleOf(other, ['borderTopWidth', 'borderTopColor', 'outlineStyle', 'boxShadow']);
  const otherBorder = parseFloat(compactOther.borderTopWidth);
  // Bordo e anello non possono pesare come il glifo ridotto: l'anello
  // ridondante sparisce (semplificazione), il bordo colore proprietario resta.
  expect(otherBorder).toBeGreaterThan(0);
  expect(otherBorder).toBeLessThanOrEqual(1.5);
  expect(compactOther.borderTopColor).toBe('rgb(143, 143, 192)');
  expect(compactOther.outlineStyle).toBe('none');
  expect(compactOther.boxShadow).toContain('inset');
  expect(compactOther.boxShadow).not.toContain('-2px');
  // L'insegna di livello non sovrasta il glifo a vista mondo.
  await expect(other.locator('.openpax-unit-echelon')).toBeHidden();

  // Il reparto proprio conserva il segnale del proprietario (bordo bianco),
  // senza anello ridondante.
  const own = page.locator('[data-object-id="army-legacy-ita"]');
  await expect(own).toHaveAttribute('data-marker-profile', 'compact');
  const compactOwn = await styleOf(own, ['borderTopColor', 'outlineStyle', 'boxShadow']);
  expect(compactOwn.borderTopColor).toBe('rgb(255, 255, 255)');
  expect(compactOwn.outlineStyle).toBe('none');
  expect(compactOwn.boxShadow).toContain('inset');
  expect(compactOwn.boxShadow).not.toContain('-2px');

  // Da vicino torna esattamente l'impronta storica (nessun restyling).
  await page.evaluate(() => window.__testMap.jumpTo({ center: [35, 45], zoom: 5.2 }));
  await expect(other).toHaveAttribute('data-marker-profile', 'near');
  const nearOther = await styleOf(other, ['borderTopWidth', 'outlineStyle', 'outlineWidth', 'boxShadow']);
  // Il bordo base resta quello storico (Chromium lo risolve a 1 px), l'anello
  // e la tacca tornano ai valori pieni.
  expect(parseFloat(nearOther.borderTopWidth)).toBeCloseTo(1, 1);
  expect(nearOther.outlineStyle).toBe('solid');
  expect(parseFloat(nearOther.outlineWidth)).toBeCloseTo(1, 1);
  expect(nearOther.boxShadow).toContain('-2px');
  await expect(other.locator('.openpax-unit-echelon')).toBeVisible();
  const echelonFont = await other.locator('.openpax-unit-echelon')
    .evaluate(el => getComputedStyle(el).fontSize);
  expect(echelonFont).toBe('8px');
});

test('MAP COMPACT / G — numero aggregato e «FR» leggibili, bandierine ornate fuori panoramica', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.05 }));

  const unit = counter(page, 'ita-alpha');
  await expect(unit).toHaveAttribute('data-marker-profile', 'compact');
  await expect(unit).toHaveAttribute('data-unit-aggregate', '1');
  // Il numero aggregato è il dato primario: dipinto >= 9 px anche col glifo
  // ridotto (il box reale incorpora la scala del contenitore).
  const number = unit.locator('.military-counter-visual > b');
  await expect(number).toHaveText('1');
  const numberBox = await measure(number);
  expect(numberBox.height).toBeGreaterThanOrEqual(8.95);

  // La nazionalità resta nel bordo colorato e nell'aria-label; la bandierina
  // minuscola sparisce solo in panoramica.
  const unitBorderColor = await unit.locator('.military-counter-visual')
    .evaluate(el => getComputedStyle(el).borderLeftColor);
  expect(unitBorderColor).toBe('rgb(96, 159, 135)');
  await expect(unit).toHaveAttribute('aria-label', /Italia/);
  await expect(unit.locator('.military-counter-flag')).toBeHidden();

  // «FR» resta un glifo leggibile, non un'ombra da 4 px.
  const fr = front(page, 'F1').locator('.military-front-visual > span');
  await expect(fr).toHaveText('FR');
  const compactFr = await measure(fr);
  expect(compactFr.height).toBeGreaterThanOrEqual(8.95);

  // Fuori dalla panoramica nulla cambia: bandierina e nome fronte tornano.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [5, 45], zoom: 5.2 }));
  await expect(counter(page, 'ita-alpha')).toHaveAttribute('data-marker-profile', 'near');
  await expect(counter(page, 'ita-alpha').locator('.military-counter-flag')).toBeVisible();
  await expect(front(page, 'F1')).toHaveAttribute('data-marker-profile', 'near');
  await expect(front(page, 'F1').locator('.military-front-name')).toBeVisible();
  const nearFr = await measure(fr);
  // Stessa dimensione dipinta del glifo compatto: 9 px in entrambi i casi.
  expect(compactFr.height).toBeGreaterThanOrEqual(nearFr.height * 0.95);
});

test('MAP COMPACT / H — oggetti non militari: l’anello di contrasto resta in panoramica', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactMap(page);
  await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 2.7 }));

  // Opera e città sono già punti piccoli: il loro anello bianco è l'unico
  // contrasto sul satellite e non c'entra col doppio bordo dei reparti (bordo
  // + anello), che è l'unico misurato come troppo pesante. La semplificazione
  // compatta non deve quindi spegnerlo (prima lo spegneva con una regola
  // globale su ogni marker `compact`).
  const facility = factory(page);
  await expect(facility).toHaveAttribute('data-marker-profile', 'compact');
  await expect(facility).toHaveAttribute('data-military', 'false');
  const facilityRing = await styleOf(facility, ['outlineStyle', 'outlineWidth', 'outlineColor']);
  expect(facilityRing.outlineStyle).toBe('solid');
  expect(parseFloat(facilityRing.outlineWidth)).toBeCloseTo(2, 1);
  expect(facilityRing.outlineColor).toBe('rgb(255, 255, 255)');

  // Città: stesso anello di contrasto, punto da 7 px ancora col suo bordo.
  const cityMarker = city(page);
  await expect(cityMarker).toHaveAttribute('data-marker-profile', 'compact');
  await expect(cityMarker).toHaveAttribute('data-military', 'false');
  const cityRing = await styleOf(cityMarker, ['outlineStyle', 'outlineWidth', 'borderTopWidth']);
  expect(cityRing.outlineStyle).toBe('solid');
  expect(parseFloat(cityRing.outlineWidth)).toBeCloseTo(2, 1);
  expect(parseFloat(cityRing.borderTopWidth)).toBeCloseTo(1, 1);

  // Il reparto legacy resta senza anello in panoramica: il doppio bordo si
  // omette solo lì, quindi la regola non è tornata globale.
  const legacy = page.locator('[data-object-id="army-legacy-hun"]');
  await expect(legacy).toHaveAttribute('data-marker-profile', 'compact');
  await expect(legacy).toHaveAttribute('data-military', 'true');
  const legacyRing = await styleOf(legacy, ['outlineStyle']);
  expect(legacyRing.outlineStyle).toBe('none');
});
