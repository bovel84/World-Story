/**
 * Opere sulla mappa — interazione vera (tastiera e tocchi successivi)
 * ===================================================================
 * Blocker verificato dai reviewer: il marker di un'opera era un `<div>`
 * `role="button"` non raggiungibile dalla tastiera, e il tocco sull'opera
 * apriva **anche** la provincia sottostante. A 390 px la scrivania della
 * regione copre mappa e popup, quindi il secondo tocco su un'altra opera
 * finiva sulla scrivania invece che sull'opera.
 *
 * Qui si prova, nel browser reale e con le sole API HTTP mockate:
 *  - il marker è un controllo nativo (button) e Enter/Spazio aprono il popup;
 *  - il tocco sull'opera non apre il contesto regione, né al primo né al
 *    secondo tocco (390 e 1280 px);
 *  - il popup nativo di MapLibre continua a funzionare;
 *  - il marker conserva l'hitbox dichiarata (nessun controllo invisibile).
 *
 * Spec separata da `mappa-opere-eventi.spec.mjs` (lettore, in carico a B1).
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME } from '../mock-api.mjs';

const polygon = (west, south, east, north) => JSON.stringify({ type: 'Feature', properties: {}, geometry: {
  type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
} });
const territory = (id, name, color, geojson, owner, polityName, objects = []) => ({
  id, name, polityName, owner, flag: owner, color, geojson, objects,
  population: 1_000_000, militaryPower: 30, gdp: 300, borders: [], status: 'active', metadata: {},
});

// Due opere `ft_*` reali del catalogo, lontane sullo schermo: il popup della
// prima non deve intercettare il tocco sulla seconda.
const ROAD = {
  id: 'strada-litorale', type: 'ft_road', name: 'Strada del littorale',
  lat: 44.5, lng: 3, owner: 'ITA', metadata: { status: 'operational' },
};
const UNIVERSITY = {
  id: 'ateneo-toscana', type: 'ft_university', name: 'Ateneo di Toscana',
  lat: 44.5, lng: 9, owner: 'ITA', metadata: { status: 'operational' },
};
// Un marker non-opera: la guardia del click sulla provincia non deve
// inghiottirlo, altrimenti la città smetterebbe di aprire il territorio.
const CITY = { id: 'torino', type: 'city', name: 'Torino', owner: 'ITA', pop: 0.87, metadata: {} };

const game = {
  ...MOCK_GAME,
  players: [{ id: 'player', regionId: 'ITA1', polityId: 'ITA', name: 'Player' }],
  world: { ...MOCK_GAME.world, regions: {
    ITA1: territory('ITA1', 'Toscana', '#609f87', polygon(0, 40, 10, 50), 'ITA', 'Italia', [ROAD, CITY]),
    ITA2: territory('ITA2', 'Liguria', '#7fb3a0', polygon(10, 40, 20, 50), 'ITA', 'Italia', [UNIVERSITY]),
  } },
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

/** Monta la mappa WebGL con le due opere e la inquadra a zoom di dettaglio. */
async function openWorkMap(page) {
  installMockApi(page);
  await installStoreBridge(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.evaluate(async (fixtureGame) => {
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
      window.__staticFixture = true;
    }
    const { useGameStore, useUIStore } = await window.__wsAppModules();
    useGameStore.setState({
      currentWorld: fixtureGame.world, currentGame: fixtureGame,
      selectedCountry: 'ITA', selectedRegion: null, changedRegions: [],
    });
    useUIStore.setState({ currentView: 'game', activeModule: 'none' });
  }, game);
  await expect(page.getByRole('searchbox', { name: 'Cerca territorio o città' })).toBeEnabled();
  // Zoom 5: le due opere sono lontane e il popup non copre il secondo marker.
  await page.evaluate(() => window.__testMap.jumpTo({ center: [6, 45], zoom: 5 }));
  await expect(page.locator('[data-object-id="strada-litorale"]')).toBeVisible();
  await expect(page.locator('[data-object-id="ateneo-toscana"]')).toBeVisible();
}

const marker = (page, id) => page.locator(`[data-object-id="${id}"]`);
const popup = (page) => page.locator('.maplibregl-popup-content');
const regionDrawer = (page) => page.locator('[data-map-context="region"]');

for (const width of [390, 1280]) {
  test(`opere: il marker è un bottone e Enter/Spazio aprono il popup senza aprire la provincia (${width}px)`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await openWorkMap(page);

    const road = marker(page, ROAD.id);
    // Controllo nativo: niente `<div role="button">` raggiungibile solo col mouse.
    expect(await road.evaluate(element => element.tagName)).toBe('BUTTON');
    expect(await road.evaluate(element => element.type)).toBe('button');
    await expect(road).toHaveAttribute('aria-label', 'Strada del littorale — Toscana · Opera esistente e operativa');

    // L'hitbox non collassa: il bottone conserva l'impronta quadrata del marker.
    const box = await road.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(13);
    expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);

    // Tastiera: il focus è reale e Enter apre il popup dell'opera.
    await road.focus();
    expect(await road.evaluate(element => document.activeElement === element)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText('Strada del littorale');
    await expect(popup(page)).toContainText('Stato: Opera esistente e operativa');
    // Nessuna provincia selezionata: né scrivania né feature-state selected.
    await expect(regionDrawer(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.__testMap.getFeatureState({ source: 'regions', id: 'ITA1' }).selected)).not.toBe(true);

    // Spazio fa la stessa cosa e non lascia il popup chiuso dal click sintetico.
    await page.locator('.maplibregl-popup-close-button').click();
    await expect(popup(page)).toHaveCount(0);
    await road.focus();
    await page.keyboard.press(' ');
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText('Strada del littorale');
    await expect(regionDrawer(page)).toHaveCount(0);

    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1280]) {
  test(`opere: due tocchi successivi non aprono la scrivania della provincia sottostante (${width}px)`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await openWorkMap(page);

    // Primo tocco: popup dell'opera, nessuna scrivania che copra la mappa.
    await marker(page, ROAD.id).click();
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText('Strada del littorale');
    await expect(regionDrawer(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.__testMap.getFeatureState({ source: 'regions', id: 'ITA1' }).selected)).not.toBe(true);

    // Secondo tocco su un'altra opera, senza chiudere il popup: la mappa deve
    // continuare a rispondere all'opera, non alla provincia.
    await marker(page, UNIVERSITY.id).click();
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText('Ateneo di Toscana');
    await expect(popup(page)).not.toContainText('Strada del littorale');
    await expect(regionDrawer(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.__testMap.getFeatureState({ source: 'regions', id: 'ITA2' }).selected)).not.toBe(true);

    // Un popup solo, anche dopo due tocchi: nessun accumulo di superfici.
    await expect(page.locator('.maplibregl-popup-content')).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test('opere: un marker non-opera (città) conserva l’interazione precedente e apre il territorio', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkMap(page);

  // La guardia «il tocco sull'opera non apre la provincia» vale **solo** per le
  // opere: una città continua ad aprire il contesto del territorio come prima.
  const city = marker(page, CITY.id);
  await expect(city).toBeVisible();
  await city.click();
  await expect(regionDrawer(page)).toHaveCount(1);
  await expect.poll(() => page.evaluate(() =>
    window.__testMap.getFeatureState({ source: 'regions', id: 'ITA1' }).selected)).toBe(true);
  expect(errors).toEqual([]);
});
