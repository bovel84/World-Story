/**
 * Mappa — opere leggibili ed eventi nel luogo giusto (390 / 1280 px)
 * ==================================================================
 * Prova **di comportamento** nel browser reale (store/HUD/renderer veri) delle
 * due metà della spec approvata (`docs/superpowers/specs/2026-12-12-mappa-opere-eventi-design.md`):
 *
 *  A. LETTORE — la camera segue la pagina **aperta** del lettore. Due eventi
 *     distinti della stessa revisione producono due inquadrature distinte; la
 *     pagina segue gli ID strutturati dell'evento, non la prosa del titolo
 *     (che qui nomina un altro luogo). La chiusura conserva l'ultima
 *     inquadratura: nessun ritorno al comando manuale o alla patria.
 *  B. AMBIGUITÀ — un evento legacy senza `regionIds` e con due luoghi di pari
 *     rango non inventa un bersaglio: nessuna camera, nessuna etichetta. Se il
 *     passo precedente aveva un luogo, l'inquadratura resta (niente salto) ma
 *     l'evidenziazione si spegne su ogni renderer.
 *  C. BOLLETTINO AUTOMATICO — il flash del feed mostra il luogo ma **non**
 *     muove la camera: solo il lettore visibile possiede la mappa.
 *  F. ARCHIVIO — «Mostra sulla mappa» inquadra le regioni attribuite a
 *     quell'evento (anche più d'una), mai il cambio dell'intero lotto.
 *  D. OPERE — il marker WebGL espone nome, regione e stato da un unico modello;
 *     il click apre il popup con lo stesso contenuto; «completata» decora solo
 *     con prova oggetto-specifica recente (un cambio di provincia non è prova).
 *  E. OPERE, RIPIEGO SENZA WebGL — l'indice statico spiega le stesse opere
 *     (tipo, tipo previsto, fase, stato) e la voce apre il contesto regione.
 *
 * Solo il confine HTTP è mockato (`installMockApi`): nessun backend reale,
 * nessun provider LLM, nessuna rete esterna (le route bloccano l'esterno).
 * Le fixture dichiarano date e stati sintetici: nessuna qualità o latenza qui
 * misurata appartiene a un provider.
 *
 * Esecuzione isolata (porta dedicata, un worker, output temporaneo):
 *   cd e2e && E2E_PORT=5493 npx playwright test tests/mappa-opere-eventi.spec.mjs \
 *     --config=playwright.config.mjs --workers=1 --output=/tmp/ws-mappa-e2e
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

// ── Geometria della fixture mock (mock-api.mjs), non inventata qui ─────────
// ALPHA: M0,0 L100,0 L100,100 L0,100 Z → focusViewBox(…, 40) = «-40 -40 180 180»
// L'inquadratura di un evento è quella del lettore (`presentation: 'event'`):
// `eventCameraViewBox` alza l'origine di 0,3·h e raddoppia/quasi l'altezza.
const FULL_VIEWBOX = '0 0 2000 1500';
const HOME_VIEWBOX = '-40 -40 180 180'; // ricentro patria (non-evento)
const eventViewBox = (minX) => `${minX - 40} -94 180 432`;
const ALFA_VIEWBOX = eventViewBox(0); // ALPHA  → «-40 -94 180 432»
const BETA_VIEWBOX = eventViewBox(100); // BETA   → «60 -94 180 432»
const SARAJEVO_VIEWBOX = eventViewBox(200); // SARAJEVO → «160 -94 180 432»

const RUN_ID = 'run-mappa-1';

// ── A/B — il run in pausa: il server pubblica il checkpoint, il client no ──
/**
 * Harness del lettore. `first` è la pagina ricostruita dalla GET del run;
 * `next` (opzionale) è la pagina che il POST `/next` autorizza, alla **stessa**
 * `revision`: è il caso in cui la revisione non basta a identificare il passo.
 * Può essere un solo oggetto o una sequenza di passi (per seguire, per esempio,
 * una pagina con luogo e poi una senza luogo).
 */
function installPausedRun(page, { first, next, revision = 2, fixture = MOCK_GAME }) {
  const state = { nextPosts: 0 };
  const steps = next ? (Array.isArray(next) ? next : [next]) : [];
  const pausedGame = {
    ...fixture,
    currentTurn: 2,
    currentDate: first.date,
    worldRevision: revision,
    pausedSimulation: {
      simulationId: RUN_ID,
      remaining: steps.length,
      destination: '1 febbraio 1951',
      date: first.date,
      turn: 2,
      incomplete: false,
      eventId: first.id,
      checkpointId: first.checkpointId,
      revision,
    },
  };
  page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => json(route, pausedGame));

  page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, (route) => {
    if (route.request().method() === 'POST') {
      const step = steps[state.nextPosts];
      state.nextPosts += 1;
      if (!step) return json(route, { error: 'nessuna pagina successiva' }, 409);
      return json(route, {
        type: 'awaiting_next',
        simulationId: RUN_ID,
        event: step,
        remaining: Math.max(0, steps.length - state.nextPosts),
        destination: '1 febbraio 1951',
        checkpointId: step.checkpointId,
        revision,
        changedRegions: [],
        newDate: step.date,
        newTurn: 2,
      });
    }
    return json(route, {
      run: { id: RUN_ID, status: 'paused', checkpoint_date: first.date, target_date: '1951-02-01' },
      awaitingNext: {
        simulationId: RUN_ID,
        remaining: steps.length,
        destination: '1 febbraio 1951',
        date: first.date,
        turn: 2,
        eventId: first.id,
        checkpointId: first.checkpointId,
        revision,
      },
      events: [{
        id: first.id,
        checkpointId: first.checkpointId,
        date: first.date,
        headline: first.headline,
        detail: first.detail,
        source: first.source,
        ...(first.regionIds ? { regionIds: first.regionIds } : {}),
      }],
      actionOutcomes: [],
      ongoingProcesses: [],
    });
  });
  return { pausedGame, get nextPosts() { return state.nextPosts; } };
}

const mapSvg = (page) => page.locator('.map-view-container svg').first();

for (const width of [390, 1280]) {
  test(`lettore: due eventi distinti, gli ID strutturati vincono sul titolo (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);

    // Titolo volutamente fuorviante: la prosa nomina Sarajevo, l'attribuzione
    // canonica dell'evento è ALFA. La camera deve seguire l'ID, non il testo.
    const FIRST = {
      id: 'evt-alfa-porto',
      checkpointId: 'cp-alfa',
      date: '1951-01-15',
      headline: 'Sarajevo chiede un piano di aiuti per il porto',
      detail: 'La delegazione invita il governo a decidere entro il mese.',
      source: 'world',
      regionIds: ['ALPHA'],
    };
    // Secondo passo, stessa revisione: la prosa nomina Alfa, l'evento è in BETA.
    const SECOND = {
      id: 'evt-beta-istituto',
      checkpointId: 'cp-beta',
      date: '1951-01-20',
      headline: 'Ad Alfa nasce un nuovo istituto tecnico',
      detail: 'Il consiglio regionale approva il programma di edilizia scolastica.',
      source: 'world',
      regionIds: ['BETA'],
    };
    const state = installPausedRun(page, { first: FIRST, next: SECOND, revision: 2 });

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });

    // Prima pagina: etichetta e camera vengono dalla regione attribuita.
    await expect(reader.locator('.simulation-reader-location')).toHaveText('Alfa');
    await expect(reader.locator('.simulation-reader-event h3')).toContainText('Sarajevo');
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(mapSvg(page)).not.toHaveAttribute('viewBox', SARAJEVO_VIEWBOX);
    await expect(reader.locator('.simulation-reader-events')).toHaveAttribute('data-checkpoint-id', 'cp-alfa');

    // Secondo passo nella stessa revisione: la camera riceve un nuovo comando.
    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader.locator('.simulation-reader-events')).toHaveAttribute('data-checkpoint-id', 'cp-beta');
    await expect(reader.locator('.simulation-reader-location')).toHaveText('Beta');
    await expect(mapSvg(page)).toHaveAttribute('viewBox', BETA_VIEWBOX);
    // Distinta dal passo precedente e non il luogo del titolo.
    await expect(mapSvg(page)).not.toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(reader.locator('.btn-continue-next')).toContainText('1 febbraio 1951');

    // Chiusura = sola presentazione: l'ultima inquadratura del lettore resta,
    // nessun ritorno alla patria e nessuna nuova POST.
    await reader.getByRole('button', { name: 'Chiudi lettore' }).click();
    await expect(reader).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Riprendi lettura' })).toBeVisible();
    await expect(mapSvg(page)).toHaveAttribute('viewBox', BETA_VIEWBOX);
    await expect(mapSvg(page)).not.toHaveAttribute('viewBox', HOME_VIEWBOX);
    await expect(mapSvg(page)).not.toHaveAttribute('viewBox', FULL_VIEWBOX);
    expect(state.nextPosts, 'la chiusura non autorizza il passo successivo').toBe(1);
  });
}

for (const width of [390, 1280]) {
  test(`lettore: evento legacy ambiguo inquadra la patria senza evidenziarla (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);

    // Nessun `regionIds` e due luoghi di pari rango nella prosa: non c'è uno
    // scenario unico, quindi non c'è bersaglio. Il dettaglio non aggiunge nomi.
    const AMBIGUOUS = {
      id: 'evt-accordo-due-luoghi',
      checkpointId: 'cp-ambiguo',
      date: '1951-01-18',
      headline: 'Alfa e Beta firmano un accordo commerciale',
      detail: 'Le due delegazioni si incontreranno di nuovo in primavera.',
      source: 'world',
    };
    const state = installPausedRun(page, { first: AMBIGUOUS, revision: 3 });

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });

    // Nessuna etichetta di luogo e nessun bersaglio inventato. Prova del
    // 13/12: la camera non resta su un luogo estraneo, torna sulla patria
    // (ALPHA) con l'inquadratura del lettore, senza evidenziarla.
    await expect(reader.locator('.simulation-reader-location')).toHaveCount(0);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', '-40 -94 180 432');
    await expect(page.locator('.map-view-container path[stroke="#ffffff"]')).toHaveCount(0);
    expect(state.nextPosts).toBe(0);
  });
}

// Il passo noto → ambiguo: l'inquadratura resta (la spec vieta il salto di
// camera), ma l'evidenziazione del passo precedente deve spegnersi. Vale per
// ogni renderer: qui il percorso reale è il ripiego SVG della fixture.
const highlightedRegions = (page) => page.locator('.map-view-container path[stroke="#ffffff"]');

for (const width of [390, 1280]) {
  test(`lettore: dal luogo verificato alla prosa ambigua nessun salto e nessun highlight (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);

    const PLACED = {
      id: 'evt-alfa-scene',
      checkpointId: 'cp-alfa-scene',
      date: '1951-01-15',
      headline: 'Soccorsi ad Alfa dopo l’alluvione',
      detail: 'I convogli raggiungono la provincia in serata.',
      source: 'world',
      regionIds: ['ALPHA'],
    };
    // Nessuna attribuzione per evento e due luoghi di pari rango: nessun
    // bersaglio nuovo, e il passo precedente non può restare evidenziato.
    const AMBIGUOUS = {
      id: 'evt-due-luoghi',
      checkpointId: 'cp-due-luoghi',
      date: '1951-01-18',
      headline: 'Alfa e Beta firmano un accordo commerciale',
      detail: 'Le due delegazioni si incontreranno di nuovo in primavera.',
      source: 'world',
    };
    const state = installPausedRun(page, { first: PLACED, next: AMBIGUOUS, revision: 4 });

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });

    // Primo passo: inquadratura e highlight appartengono ad ALFA.
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(highlightedRegions(page)).toHaveCount(1);

    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader.locator('.simulation-reader-events')).toHaveAttribute('data-checkpoint-id', 'cp-due-luoghi');

    // Secondo passo senza luogo: nessuna etichetta, camera ferma sull'ultima
    // inquadratura (nessun ritorno al mondo intero) e nessun bordo di fuoco.
    await expect(reader.locator('.simulation-reader-location')).toHaveCount(0);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(mapSvg(page)).not.toHaveAttribute('viewBox', FULL_VIEWBOX);
    await expect(highlightedRegions(page)).toHaveCount(0);

    // Chiusura e riapertura del lettore non reinventano né un salto né un
    // highlight: la pagina ambigua resta senza luogo.
    await reader.getByRole('button', { name: 'Chiudi lettore' }).click();
    await expect(reader).toHaveCount(0);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(highlightedRegions(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Riprendi lettura' }).click();
    await expect(reader).toBeVisible();
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(highlightedRegions(page)).toHaveCount(0);
    expect(state.nextPosts, 'né la chiusura né la riapertura autorizzano un passo').toBe(1);
  });
}

// ── C — bollettino automatico: etichetta sì, camera no ────────────────────
for (const width of [390, 1280]) {
  test(`bollettino automatico: il luogo nel flash non ricentra la mappa (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    // EventSource controllato: il test annuncia un dispaccio del mondo. Non è
    // una lettura (nessun checkpoint): è il teaser che non deve comandare la mappa.
    await page.addInitScript(() => {
      window.__eventSources = [];
      window.EventSource = class extends EventTarget {
        constructor(url) { super(); this.url = url; window.__eventSources.push(this); }
        close() {}
      };
    });

    await reachHud(page);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', FULL_VIEWBOX);

    await page.evaluate((payload) => {
      const stream = window.__eventSources.findLast(source => source.url.includes('/games/'));
      if (!stream) throw new Error('SSE non connesso');
      stream.dispatchEvent(new MessageEvent('world_event', { data: JSON.stringify(payload) }));
    }, {
      eventId: 'e2e-flash-teaser',
      date: '1951-01-22',
      headline: 'Sarajevo apre il cantiere del porto nuovo',
      detail: 'Il finanziamento è coperto per il primo triennio.',
    });

    const flash = page.locator('.news-flash');
    await expect(flash).toBeVisible();
    // Il teaser pubblica il luogo verificabile…
    await expect(flash.locator('.simulation-reader-location')).toHaveText('Sarajevo');
    // …ma non è il lettore: la camera non si muove, né in apertura né dopo la chiusura.
    await expect(mapSvg(page)).toHaveAttribute('viewBox', FULL_VIEWBOX);
    await flash.getByRole('button', { name: 'Chiudi' }).click();
    await expect(flash).toHaveCount(0);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', FULL_VIEWBOX);
  });
}

// Ripristino del lettore (refresh): la GET del run è la sola fonte e deve
// riportare la geografia **dell'evento**, non un'inquadratura vuota o del lotto.
for (const width of [390, 1280]) {
  test(`lettore: il ripristino dopo reload conserva il luogo dell'evento (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const FIRST = {
      id: 'evt-ripristino-alfa',
      checkpointId: 'cp-ripristino-alfa',
      date: '1951-01-15',
      headline: 'Soccorsi ad Alfa dopo l’alluvione',
      detail: 'I convogli raggiungono la provincia in serata.',
      source: 'world',
      regionIds: ['ALPHA'],
    };
    const state = installPausedRun(page, { first: FIRST, revision: 5 });

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);

    await page.reload();
    try {
      await page.waitForSelector('.game-shell', { timeout: 12_000 });
    } catch {
      await reachHud(page);
    }
    await expect(reader).toBeVisible({ timeout: 15_000 });
    await expect(reader.locator('.simulation-reader-location')).toHaveText('Alfa');
    await expect(mapSvg(page)).toHaveAttribute('viewBox', ALFA_VIEWBOX);
    await expect(highlightedRegions(page)).toHaveCount(1);
    expect(state.nextPosts, 'il ripristino non autorizza un passo').toBe(0);
  });
}

// ── F — archivio: «Mostra sulla mappa» usa la geografia DELL'EVENTO ────────
// Due regioni attribuite allo stesso evento: la camera le inquadra entrambe,
// senza scegliere la prima e senza prestare all'evento il cambio del lotto.
const TWO_PLACES_VIEWBOX = '-40 -40 280 180'; // unione ALPHA ∪ BETA, padding 40

for (const width of [390, 1280]) {
  test(`archivio: «Mostra sulla mappa» inquadra tutte le regioni dell'evento (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    // Cronaca dedicata a questo test (registrata dopo il mock generale).
    await page.route(`**/api/games/${MOCK_GAME_ID}/timeline*`, (route) => json(route, {
      timeline: [{
        turn: 1,
        date: '1951-02-01',
        narration: 'Il periodo si chiude con un valico doganale.',
        events: [{
          id: 'feed-due-luoghi',
          date: '1951-02-01',
          headline: 'Accordo commerciale fra Alfa e Beta',
          detail: 'Le due province aprono un valico doganale.',
          source: 'world',
          regionIds: ['ALPHA', 'BETA'],
        }],
      }],
      currentDate: '1951-01-01',
      hasMore: false,
      nextAfter: 0,
    }));

    await reachHud(page);
    await page.locator('.rail-btn[aria-label="Notizie"]').click();
    await expect(page.locator('.world-news-panel')).toBeVisible({ timeout: 10_000 });
    const row = page.locator('.world-news-panel .event-feed-item', { hasText: 'Accordo commerciale fra Alfa e Beta' });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click();

    const article = page.locator('.newspaper-article');
    await expect(article).toBeVisible();
    // Il comando è esplicito e non muta il mondo: chiude l'archivio e inquadra
    // l'unione delle regioni attribuite *a questo evento*.
    await article.getByRole('button', { name: 'Mostra sulla mappa' }).click();
    await expect(page.locator('.world-news-panel')).toHaveCount(0);
    await expect(mapSvg(page)).toHaveAttribute('viewBox', TWO_PLACES_VIEWBOX);
  });
}

// ── D/E — opere: marker WebGL e ripiego statico ───────────────────────────
const polygon = (west, south, east, north) => JSON.stringify({ type: 'Feature', properties: {}, geometry: {
  type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
} });
const territory = (id, name, color, geojson, owner, polityName, objects = []) => ({
  id, name, polityName, owner, flag: owner, color, geojson, objects,
  population: 1_000_000, militaryPower: 30, gdp: 300, borders: [], status: 'active', metadata: {},
});

// Fixture Italia con un cantiere e tre opere: una completata **di recente**
// (dentro la finestra di 30 giorni), una completata da mesi (fuori finestra) e
// una esistente senza prova di completamento. La data corrente del gioco è
// `1951-01-01` (MOCK_GAME): la recenza è un fatto dell'oggetto, non del lotto.
const OBJECTS = {
  cantiere: {
    id: 'cantiere-acciaieria', type: 'construction_site', name: 'Nuova acciaieria',
    lat: 43, lng: 1.5, owner: 'ITA',
    metadata: {
      plannedType: 'factory', status: 'in_progress', phase: 'foundations',
      startedDate: '1951-01-05', expectedDate: '1951-06-30',
    },
  },
  recente: {
    id: 'acciaieria-cornigliano', type: 'factory', name: 'Acciaieria di Cornigliano',
    lat: 42, lng: 11.5, owner: 'ITA',
    metadata: { completedDate: '1950-12-20' },
  },
  vecchia: {
    id: 'fonderia-storica', type: 'factory', name: 'Fonderia storica',
    lat: 47, lng: 11.5, owner: 'ITA',
    metadata: { completedDate: '1950-06-01' },
  },
  esistente: {
    id: 'fabbrica-toscana', type: 'factory', name: 'Fabbrica di Piombino',
    lat: 47, lng: 1.5, owner: 'ITA', metadata: {},
  },
};

const game = {
  ...MOCK_GAME,
  players: [{ id: 'player', regionId: 'ITA1', polityId: 'ITA', name: 'Player' }],
  world: { ...MOCK_GAME.world, regions: {
    ITA1: territory('ITA1', 'Toscana', '#609f87', polygon(0, 40, 10, 50), 'ITA', 'Italia',
      [OBJECTS.cantiere, OBJECTS.esistente]),
    ITA2: territory('ITA2', 'Liguria', '#7fb3a0', polygon(10, 40, 20, 50), 'ITA', 'Italia',
      [OBJECTS.recente, OBJECTS.vecchia]),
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

/**
 * Monta la mappa con la fixture delle opere. `ITA1` è dichiarata **cambiata**
 * (`changedRegions`): il cambio di provincia non deve decorare le opere che
 * contiene. Nel percorso WebGL si aggancia l'istanza MapLibre per inquadrare
 * le due regioni a uno zoom in cui le opere sono visibili.
 */
async function openObjectMap(page, { webgl = true, reader } = {}) {
  await installMockApi(page);
  const fixture = reader ? installPausedRun(page, reader).pausedGame : game;
  await installStoreBridge(page);
  if (!webgl) {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return /^webgl|experimental-webgl/.test(type) ? null : getContext.call(this, type, ...args);
      };
    });
  }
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
      selectedCountry: 'ITA', selectedRegion: null,
      // Il lotto è cambiato: è esattamente la tentazione da non usare come prova.
      changedRegions: ['ITA1'],
    });
    useUIStore.setState({ currentView: 'game', activeModule: 'none' });
  }, fixture);
  if (reader) {
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  } else if (webgl) {
    await expect(page.getByRole('searchbox', { name: 'Cerca territorio o città' })).toBeEnabled();
    await page.evaluate(() => window.__testMap.jumpTo({ center: [10, 45], zoom: 3.2 }));
  } else {
    await expect(page.locator('.static-geo-map-canvas')).toBeVisible();
  }
}

for (const width of [390, 1280]) {
  test(`lettore WebGL: segue Italia → Francia, poi senza luogo torna sulla patria senza highlight (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const fixture = { ...game, world: { ...game.world, regions: {
      ITA1: territory('ITA1', 'Liguria', '#609f87', polygon(10, 40, 20, 50), 'ITA', 'Italia'),
      FRA1: territory('FRA1', 'Provenza', '#7fb3a0', polygon(0, 40, 10, 50), 'FRA', 'Francia'),
    } } };
    const step = (id, date, headline, regionIds) => ({
      id, checkpointId: `cp-${id}`, date, headline, detail: '', source: 'world', regionIds,
    });
    await openObjectMap(page, { reader: { fixture, first: step('it', '1951-01-15', 'Novità in Provenza', ['ITA1']),
      next: [step('fr', '1951-01-18', 'Sviluppi in Liguria', ['FRA1']),
        step('unknown', '1951-01-24', 'Liguria e Provenza discutono un accordo')] } });
    const reader = page.locator('.simulation-event-reader');
    const mapState = () => page.evaluate(() => {
      const map = window.__testMap;
      return {
        region: ['ITA1', 'FRA1'].filter(id => map.getFeatureState({ source: 'regions', id }).focused),
        lng: Math.round(map.getCenter().lng),
        zoom: map.getZoom(),
      };
    });
    await expect(reader.locator('.simulation-reader-location')).toContainText('Liguria');
    await expect.poll(mapState).toMatchObject({ region: ['ITA1'], lng: 15 });
    await reader.getByRole('button', { name: 'Evento successivo' }).click();
    await expect(reader.locator('.simulation-reader-location')).toContainText('Provenza');
    await expect.poll(mapState).toMatchObject({ region: ['FRA1'], lng: 5 });
    const placed = await mapState();
    await reader.getByRole('button', { name: 'Evento successivo' }).click();
    await expect(reader.getByText('Liguria e Provenza discutono un accordo')).toBeVisible();
    await expect(page.locator('.hud-date-display')).toHaveAttribute('title', '1951-01-24');
    await expect(reader.locator('.simulation-reader-location')).toHaveCount(0);
    // Prova del 13/12 — senza luogo la camera non resta sulla Francia: torna
    // sulla patria (ITA1), senza evidenziarla come luogo dell'evento.
    await expect.poll(mapState).toMatchObject({ region: [], lng: 15 });
    expect(placed.lng).toBe(5);
  });
}

const marker = (page, id) => page.locator(`[data-object-id="${id}"]`);
const popup = (page) => page.locator('.maplibregl-popup-content');
const objectBadge = (page, id) => marker(page, id).locator('.openpax-object-completed');

async function clearMapSurfaces(page) {
  await expect(page.getByRole('button', { name: 'Chiudi contesto mappa' })).toHaveCount(0);
  await page.locator('.maplibregl-popup-close-button').click();
  await expect(popup(page)).toHaveCount(0);
}

for (const width of [390, 1280]) {
  test(`opere WebGL: marker, popup e completamento recente solo con prova oggetto-specifica (${width}px)`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await openObjectMap(page, { webgl: true });

    // Cantiere: nome, regione e stato dallo stesso modello del popup; il tipo
    // tecnico inglese non è l'etichetta e il tipo previsto è tradotto.
    const cantiere = marker(page, OBJECTS.cantiere.id);
    await expect(cantiere).toBeVisible();
    await expect(cantiere).toHaveAttribute(
      'aria-label',
      'Nuova acciaieria — Toscana · Cantiere aperto · previsto: Fabbrica',
    );
    await expect(cantiere).toHaveAttribute('data-object-state', 'in_progress');
    await expect(cantiere).toHaveAttribute('data-object-evidence', 'in_progress');
    await expect(cantiere).not.toContainText('construction_site');

    await cantiere.click();
    await expect(popup(page)).toContainText('Nuova acciaieria');
    await expect(popup(page)).toContainText('Cantiere · previsto: Fabbrica · Toscana');
    await expect(popup(page)).toContainText('Stato: Cantiere aperto');
    await expect(popup(page)).toContainText('Fase: Fondazioni');
    await expect(popup(page)).toContainText('Avvio: 5 gen 1951');
    await clearMapSurfaces(page);

    // Completata da 12 giorni: stato, data e decorazione ✓ (prova oggetto-specifica).
    const recente = marker(page, OBJECTS.recente.id);
    await expect(recente).toHaveAttribute('data-object-state', 'completed');
    await expect(recente).toHaveAttribute('data-object-evidence', 'completed');
    await expect(objectBadge(page, OBJECTS.recente.id)).toBeVisible();
    await expect(recente).toHaveAttribute('aria-label', /Completata il 20 dic 1950$/);
    await recente.click();
    await expect(popup(page)).toContainText('Stato: Completata il 20 dic 1950');
    await expect(popup(page)).toContainText('Completata: 20 dic 1950');
    await expect(popup(page)).toContainText('Liguria');
    await clearMapSurfaces(page);

    // Completata da mesi: lo stato dice la data, la decorazione «nuova» no
    // (fuori dalla finestra di 30 giorni rispetto alla data di gioco).
    const vecchia = marker(page, OBJECTS.vecchia.id);
    await expect(vecchia).toHaveAttribute('data-object-state', 'completed');
    await expect(vecchia).toHaveAttribute('data-object-evidence', '');
    await expect(objectBadge(page, OBJECTS.vecchia.id)).toHaveCount(0);

    // Opera esistente dentro la provincia cambiata: nessuna decorazione. Il
    // cambio del lotto non è una prova che *questa* opera sia nuova o finita.
    const esistente = marker(page, OBJECTS.esistente.id);
    await expect(esistente).toHaveAttribute('data-object-state', 'existing');
    await expect(esistente).toHaveAttribute('data-object-evidence', '');
    await expect(objectBadge(page, OBJECTS.esistente.id)).toHaveCount(0);
    await expect(esistente).toHaveAttribute('aria-label', 'Fabbrica di Piombino — Toscana · Opera esistente');

    // Un solo marker per opera: nessun duplicato introdotto dal modello.
    await expect(marker(page, OBJECTS.cantiere.id)).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1280]) {
  test(`opere senza WebGL: il ripiego spiega le stesse opere e le apre nel contesto (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openObjectMap(page, { webgl: false });

    // Ripiego vero: niente canvas WebGL, solo HTML/SVG.
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
    const index = page.locator('.static-map-operational-index');
    await expect(index).toBeVisible();
    await index.locator('summary').click();

    const cantiereRow = index.getByRole('button', { name: /Nuova acciaieria/ });
    await expect(cantiereRow).toContainText('Toscana · Cantiere aperto · previsto: Fabbrica · fase: Fondazioni');
    const recenteRow = index.getByRole('button', { name: /Acciaieria di Cornigliano/ });
    await expect(recenteRow).toContainText('Liguria · Completata il 20 dic 1950 · Fabbrica');
    // Anche la più vecchia dichiara la data: lo stato non è mai dedotto dal lotto.
    await expect(index.getByRole('button', { name: /Fonderia storica/ }))
      .toContainText('Liguria · Completata il 1 giu 1950 · Fabbrica');
    // Il tipo tecnico inglese non arriva all'utente nel ripiego.
    await expect(index).not.toContainText('construction_site');

    // Tocco: la voce apre il contesto della regione che pubblica l'opera.
    await cantiereRow.click();
    await expect(page.locator('[data-map-context="region"][data-map-context-id="ITA1"]')).toBeVisible();
  });
}
