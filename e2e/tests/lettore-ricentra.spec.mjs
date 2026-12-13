/**
 * Task B — UTC, lettore chiudibile e ricentra sulla patria
 * =======================================================
 * Tre classi di difetto, tutte di presentazione o di calcolo della data; il
 * protocollo dei checkpoint e il backend non cambiano.
 *
 *  1. SCRIVANIA DEL TEMPO — a Europe/Rome la data mostrata e il `jump_days`
 *     inviato devono essere la stessa destinazione. Un mese da 01/01 è il
 *     01/02 (31 giorni), da 31/01 è il 29/02 nell'anno bisestile (29 giorni):
 *     nessun «mese = 30 giorni» e nessuno scarto di fuso.
 *  2. LETTORE — «Chiudi lettore» ed Esc chiudono solo la presentazione: il
 *     checkpoint e la pausa del server restano, non parte nessuna POST e il
 *     salto successivo resta bloccato finché il run non arriva al terminale.
 *     «Riprendi lettura» (banner persistente, riusa `onFocusPlaybackReader`)
 *     riapre lo **stesso** checkpoint.
 *  3. MAPPA — a salto concluso la mappa torna alla regione del giocatore, con
 *     la richiesta di focus già esistente; non durante la lettura attiva.
 *
 * Solo il confine HTTP è mockato (`/api/**`): store, HUD, lettore e mappa sono
 * quelli veri. SSE resta senza eventi di simulazione. Fuso Europe/Rome.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

test.use({ timezoneId: 'Europe/Rome', locale: 'it-IT' });

const HOMELAND_VIEWBOX = '-40 -40 180 180'; // ALPHA (players[0].regionId) con margine 40.
const FULL_VIEWBOX = '0 0 2000 1500';

const CHECKPOINT_EVENT = {
  id: 'evt-crisi-1',
  date: '1951-01-15',
  headline: 'La crisi di Suez si chiude senza intervento',
  detail: 'Le parti accettano la mediazione: il governo può scegliere se proseguire.',
  source: 'world',
};

/** SSE muto: la prova isola il percorso HTTP. */
async function installSilentStream(page) {
  await page.route(`**/api/games/${MOCK_GAME_ID}/events*`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    headers: { 'Cache-Control': 'no-cache' },
    body: 'event: connected\ndata: {"ok":true}\n\n',
  }));
}

/**
 * Harness del lettore: la partita si apre già in pausa (refresh durante un
 * checkpoint). Il server pubblica `pausedSimulation` finché il run non riceve
 * il `next` canonico; il test conta ogni POST per dimostrare che Chiudi/Esc
 * non ne producono nessuna.
 */
function installReaderHarness(page) {
  const state = {
    serverPaused: {
      simulationId: 'run-1',
      remaining: 0,
      destination: '1 febbraio 1951',
      date: '1951-01-15',
      turn: 2,
      incomplete: false,
      eventId: CHECKPOINT_EVENT.id,
      checkpointId: 'cp-1',
      revision: 2,
    },
    turn: 2,
    date: '1951-01-15',
    runGets: 0,
    nextPosts: 0,
    intervenePosts: 0,
    jobPosts: 0,
    postUrls: [],
  };

  page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => json(route, {
    ...MOCK_GAME,
    currentTurn: state.turn,
    currentDate: state.date,
    worldRevision: state.turn,
    ...(state.serverPaused ? { pausedSimulation: state.serverPaused } : {}),
  }));

  page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;

    if (request.method() === 'POST') {
      state.postUrls.push(`${request.method()} ${pathname}`);
      if (pathname.endsWith('/next')) {
        state.nextPosts += 1;
        state.serverPaused = null;
        state.turn = 2;
        state.date = '1951-02-01';
        return json(route, {
          type: 'run_completed',
          simulationId: 'run-1',
          actions: [],
          result: {
            simulationId: 'run-1',
            turn: 2,
            narration: 'Il checkpoint è chiuso: il periodo arriva alla destinazione.',
            events: [],
            eventDetails: [],
            periodStart: '1951-01-15',
            periodEnd: '1951-02-01',
          },
          newDate: '1951-02-01',
          newTurn: 2,
        });
      }
      if (pathname.endsWith('/intervene')) {
        state.intervenePosts += 1;
        return json(route, { intervened: false });
      }
      return json(route, {}, 404);
    }

    state.runGets += 1;
    return json(route, {
      run: { id: 'run-1', status: 'paused', checkpoint_date: '1951-01-15', target_date: '1951-02-01' },
      awaitingNext: {
        simulationId: 'run-1',
        remaining: 0,
        destination: '1 febbraio 1951',
        date: '1951-01-15',
        turn: 2,
        eventId: CHECKPOINT_EVENT.id,
        checkpointId: 'cp-1',
        revision: 2,
      },
      events: [{
        id: CHECKPOINT_EVENT.id,
        checkpointId: 'cp-1',
        date: CHECKPOINT_EVENT.date,
        headline: CHECKPOINT_EVENT.headline,
        detail: CHECKPOINT_EVENT.detail,
        source: 'world',
      }],
      actionOutcomes: [],
      ongoingProcesses: [],
    });
  });

  // Un salto successivo è possibile solo dopo il terminale: risponde senza
  // committare nulla, così la prova può verificare che la POST parta davvero.
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    state.jobPosts += 1;
    state.postUrls.push(`POST ${new URL(route.request().url()).pathname}`);
    return json(route, { jobId: `job-${state.jobPosts}`, status: 'queued' });
  });
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/result')) {
      return json(route, { type: 'no_event_found', searchedUntil: '1 marzo 1951' });
    }
    return json(route, { jobId: pathname.split('/').pop(), status: 'completed' });
  });

  return state;
}

/** Scrivania del tempo con una data di partenza controllata. */
function installDateHarness(page, startDate) {
  const state = { jumpDays: null, mode: null };
  page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => json(route, {
    ...MOCK_GAME, currentTurn: 1, currentDate: startDate, worldRevision: 1,
  }));
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    const body = JSON.parse(route.request().postData() || '{}');
    state.mode = body.mode ?? null;
    state.jumpDays = body.jump_days ?? null;
    return json(route, { jobId: 'job-date', status: 'queued' });
  });
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/job-date`, (route) =>
    json(route, { jobId: 'job-date', status: 'completed' }));
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/job-date/result`, (route) =>
    json(route, { type: 'no_event_found', searchedUntil: startDate }));
  return state;
}

const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width
  && a.y < b.y + b.height && b.y < a.y + a.height;

/** Bersagli tattili e nessuna sovrapposizione a 390 e 1280. */
async function expectReaderLayout(page) {
  const reader = page.locator('.simulation-event-reader');
  const viewport = page.viewportSize();
  const readerBox = await reader.boundingBox();
  const hudBox = await page.locator('.hud-bar').boundingBox();
  expect(readerBox.x).toBeGreaterThanOrEqual(0);
  expect(readerBox.x + readerBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(readerBox.y).toBeGreaterThanOrEqual(hudBox.y + hudBox.height);

  const close = reader.getByRole('button', { name: 'Chiudi lettore' });
  const closeBox = await close.boundingBox();
  expect(closeBox.height, 'Chiudi lettore: area tattile').toBeGreaterThanOrEqual(43.5);
  expect(closeBox.width, 'Chiudi lettore: area tattile').toBeGreaterThanOrEqual(43.5);

  const headingBox = await reader.locator('.simulation-reader-heading').boundingBox();
  expect(intersects(closeBox, headingBox), 'Chiudi lettore non copre il titolo').toBe(false);

  const continueBox = await reader.locator('.btn-continue-next').boundingBox();
  const interveneBox = await reader.locator('.btn-intervene').boundingBox();
  expect(continueBox.height).toBeGreaterThanOrEqual(43.5);
  expect(interveneBox.height).toBeGreaterThanOrEqual(43.5);
  expect(intersects(continueBox, interveneBox), 'le azioni non si sovrappongono').toBe(false);
}

for (const width of [1280, 390]) {
  for (const start of [
    { date: '2000-01-01', hud: '1 gennaio 2000', label: '1 febbraio 2000', days: 31 },
    { date: '2000-01-31', hud: '31 gennaio 2000', label: '29 febbraio 2000', days: 29 },
  ]) {
    test(`scrivania del tempo: la data mostrata predice il jump_days (${start.date}, ${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await installMockApi(page);
      const state = installDateHarness(page, start.date);

      await reachHud(page);
      await expect(page.locator('.hud-date-long')).toHaveText(start.hud);

      await page.locator('.hud-advance-btn').click();
      await expect(page.locator('.time-desk-content')).toBeVisible();
      await expect(page.locator('.time-desk-heading')).toContainText(`Adesso: ${start.hud}`);

      const oneMonth = page.locator('.time-desk-presets button').filter({ hasText: '1 mese' });
      await expect(oneMonth.locator('strong')).toHaveText(start.label);

      await oneMonth.click();
      await expect.poll(() => state.jumpDays).toBe(start.days);
      expect(state.mode).toBe('fixed');
    });
  }
}

for (const width of [1280, 390]) {
  test(`lettore: Chiudi ed Esc sono sola presentazione, Riprendi riapre lo stesso checkpoint (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    const state = installReaderHarness(page);

    await reachHud(page);
    await page.evaluate(() => { window.__lettoreSessione = 'viva'; });

    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    // Date italiane, non ISO, in testata e nell'evento.
    await expect(reader.locator('.simulation-reader-heading')).toContainText('dal 15 gennaio 1951');
    await expect(reader.locator('.simulation-reader-event time')).toHaveText('15 gennaio 1951');
    await expect(reader.locator('.simulation-reader-events')).toHaveAttribute('data-checkpoint-id', 'cp-1');
    await expectReaderLayout(page);
    expect(state.postUrls, 'nessuna POST mentre il checkpoint attende').toEqual([]);

    // «Chiudi lettore»: chiude la scena, non il run.
    await reader.getByRole('button', { name: 'Chiudi lettore' }).click();
    await expect(reader).toHaveCount(0);
    const resume = page.getByRole('button', { name: 'Riprendi lettura' });
    await expect(resume).toBeVisible();
    expect(state.postUrls, 'Chiudi lettore non chiama continue/intervene').toEqual([]);
    expect(state.serverPaused?.simulationId, 'la pausa resta del server').toBe('run-1');

    const resumeBox = await resume.boundingBox();
    expect(resumeBox.height, 'Riprendi lettura: area tattile').toBeGreaterThanOrEqual(43.5);
    expect(resumeBox.x).toBeGreaterThanOrEqual(0);
    expect(resumeBox.x + resumeBox.width).toBeLessThanOrEqual(page.viewportSize().width + 0.5);

    // Il salto successivo resta bloccato finché il run non arriva al terminale.
    await expect(page.locator('.hud-advance-btn')).toBeDisabled();
    expect(state.jobPosts).toBe(0);

    // «Riprendi lettura» riapre lo stesso checkpoint.
    await resume.click();
    await expect(reader).toBeVisible();
    await expect(reader.locator('.btn-continue-next')).toHaveText('Procedi fino al 1 febbraio 1951');
    await expect(reader.locator('.simulation-reader-event')).toContainText('La crisi di Suez si chiude senza intervento');

    // Esc: stessa semantica della chiusura esplicita.
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(resume).toBeVisible();
    expect(state.postUrls, 'Esc non chiama continue/intervene').toEqual([]);
    expect(state.jobPosts).toBe(0);

    // Solo il terminale canonico chiude la pausa.
    await resume.click();
    await expect(reader).toBeVisible();
    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
    expect(state.serverPaused, 'la pausa è chiusa dal terminale').toBe(null);

    // Sbloccato: il salto successivo parte davvero.
    await expect(page.locator('.hud-advance-btn')).toBeEnabled();
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts).toBe(1);
    expect(await page.evaluate(() => window.__lettoreSessione)).toBe('viva');
  });
}

for (const width of [1280, 390]) {
  test(`lettore chiuso: il banner non intercetta la mappa e il focus va su Riprendi (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    const state = installReaderHarness(page);

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });

    // «Chiudi lettore» non produce POST: chiusura di sola presentazione.
    await reader.getByRole('button', { name: 'Chiudi lettore' }).click();
    await expect(reader).toHaveCount(0);
    expect(state.postUrls, 'Chiudi lettore non chiama continue/intervene').toEqual([]);

    const banner = page.locator('.hud-reader-resume');
    await expect(banner).toBeVisible();
    const resume = page.getByRole('button', { name: 'Riprendi lettura' });

    // Il focus atterra sul controllo visibile che riapre lo stesso checkpoint.
    await expect(resume, 'il focus va su Riprendi lettura dopo Chiudi').toBeFocused();

    // Solo il pulsante intercetta: il resto del banner lascia passare il
    // puntatore, che raggiunge la mappa sottostante.
    const textBox = await banner.locator('.turn-progress-text').boundingBox();
    const hit = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return {
        inBanner: Boolean(el?.closest?.('.hud-reader-resume')),
        inMap: Boolean(el?.closest?.('.map-view-container')),
        tag: el?.tagName ?? null,
      };
    }, { x: textBox.x + textBox.width / 2, y: textBox.y + textBox.height / 2 });
    expect(hit.inBanner, `il banner non cattura il puntatore (ha colpito ${hit.tag})`).toBe(false);
    expect(hit.inMap, `il puntatore raggiunge la mappa (ha colpito ${hit.tag})`).toBe(true);

    // Il pulsante resta l'unico punto attivo del banner.
    const resumeBox = await resume.boundingBox();
    const buttonHit = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest?.('.hud-reader-resume-btn') !== null,
    { x: resumeBox.x + resumeBox.width / 2, y: resumeBox.y + resumeBox.height / 2 });
    expect(buttonHit, 'Riprendi lettura resta cliccabile').toBe(true);

    // Esc rifà lo stesso percorso: stessa chiusura, stesso focus, nessuna POST.
    await resume.click();
    await expect(reader).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
    await expect(resume, 'il focus va su Riprendi lettura dopo Esc').toBeFocused();
    expect(state.postUrls, 'né Chiudi né Esc chiamano continue/intervene').toEqual([]);
    expect(state.jobPosts).toBe(0);
  });
}

for (const width of [1280, 390]) {
  test(`lettore chiuso: la live region del banner annuncia solo testo (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    installReaderHarness(page);

    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    await reader.getByRole('button', { name: 'Chiudi lettore' }).click();
    await expect(reader).toHaveCount(0);

    // `role=status` (live region) sta sulla copia, non sul contenitore che
    // ospita un pulsante: il controllo resta annunciato come pulsante.
    const banner = page.locator('.hud-reader-resume');
    await expect(banner).toBeVisible();
    await expect(banner).not.toHaveAttribute('role', 'status');
    await expect(banner.getByRole('status')).toHaveText('Un checkpoint attende la tua decisione.');
    await expect(banner.getByRole('button', { name: 'Riprendi lettura' })).toBeVisible();
  });
}

for (const width of [1280, 390]) {
  test(`mappa: evento senza luogo → patria in lettura, patria a salto concluso (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    const state = installReaderHarness(page);

    await reachHud(page);
    const mapSvg = page.locator('.map-view-container svg').first();
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });

    // La lettura attiva possiede la mappa. Prova del 13/12: l'evento aperto
    // non ha un luogo verificabile, quindi la camera va sulla patria con
    // l'inquadratura del lettore (metà bassa libera), non resta altrove.
    await expect(mapSvg).toHaveAttribute('viewBox', '-40 -94 180 432');

    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader).toHaveCount(0);
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');

    // A salto concluso la richiesta di focus esistente inquadra la regione
    // reale del giocatore (players[0].regionId = ALPHA).
    await expect(mapSvg).toHaveAttribute('viewBox', HOMELAND_VIEWBOX);
  });
}

/** Prova del 13/12 — la data in alto è sempre intera: testo dentro il suo
 * contenitore, contenitore dentro lo schermo, nessuno scorrimento orizzontale. */
async function expectWholeHudDate(page, label) {
  const result = await page.evaluate(() => {
    const display = document.querySelector('.hud-date-display');
    const visible = [...(display?.children ?? [])].find(el => getComputedStyle(el).display !== 'none');
    const d = display?.getBoundingClientRect();
    const t = visible?.getBoundingClientRect();
    const hud = document.querySelector('.hud-bar');
    return {
      text: visible?.textContent ?? '',
      inside: Boolean(d && t && t.left >= d.left - 0.5 && t.right <= d.right + 0.5),
      onScreen: Boolean(d && d.left >= -0.5 && d.right <= innerWidth + 0.5),
      overflow: hud ? hud.scrollWidth > hud.clientWidth + 1 : false,
    };
  });
  expect(result.text, `${label}: data`).toMatch(/\d{2}\/\d{2}\/\d{4}|\d{1,2} \S+ \d{4}/);
  expect(result.inside, `${label}: «${result.text}» tagliata dal contenitore`).toBe(true);
  expect(result.onScreen, `${label}: data fuori schermo`).toBe(true);
  expect(result.overflow, `${label}: HUD con scorrimento orizzontale`).toBe(false);
}

for (const width of [390, 360, 320]) {
  test(`data in alto intera con badge di AVANZA e nel lettore (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await installMockApi(page);
    await installSilentStream(page);
    await reachHud(page);
    await expectWholeHudDate(page, 'HUD');
    // Ripresa di un salvataggio con un ordine in coda: AVANZA mostra «1».
    const save = { id: 'save-badge', game_id: MOCK_GAME_ID, name: 'Partita con ordine', current_turn: 1, current_date: '1951-01-01', saved_at: '1951-01-01T10:00:00.000Z' };
    await page.route('**/api/saves', route => json(route, { saves: [save] }));
    await page.route('**/api/saves/*/load', route => json(route, { ok: true, loaded: save.id }));
    await page.route(`**/api/games/${MOCK_GAME_ID}/actions/queue`, route => route.request().method() === 'GET'
      ? json(route, { pendingActions: [{ id: 'ord-1', text: 'Relazione sulla spesa sanitaria', status: 'queued', createdAt: '2026-01-01T00:00:00Z' }] })
      : route.fallback());
    await page.locator('.hud-icon-btn[aria-label="Torna al menu principale"]').click();
    await page.locator(`[data-landing-save-card="${save.id}"] .landing-save-play`).click();
    await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.hud-advance-btn b')).toHaveText('1');
    await expectWholeHudDate(page, 'HUD con ordine');
  });

  test(`data in alto intera con il lettore eventi aperto (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await installMockApi(page);
    await installSilentStream(page);
    installReaderHarness(page);
    await reachHud(page);
    await expect(page.locator('.simulation-event-reader')).toBeVisible({ timeout: 15_000 });
    await expectWholeHudDate(page, 'lettore');
  });
}
