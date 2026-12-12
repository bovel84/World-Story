/**
 * SECONDO AVANZAMENTO — Task A: il terminale canonico sblocca il salto dopo
 * ========================================================================
 * Riproduce il percorso reale osservato nella prova Italia 2000:
 *  - il primo job esiste e si ferma su un checkpoint `awaiting_next`;
 *  - la `GET game` durante il checkpoint mette `pausedSimulation` nel gioco
 *    del client;
 *  - la chiusura HTTP canonica (`POST /simulations/:id/next` → `run_completed`)
 *    finalizza data e turno, ma **non** deve lasciare la pausa ormai chiusa;
 *  - il secondo click su «Procedi fino al…» deve produrre la seconda POST
 *    `/simulation-jobs` senza refresh e portare al turno successivo.
 *
 * Solo il confine HTTP è mockato (`/api/**`, fixture `mock-api.mjs`): store e
 * HUD sono quelli veri. Lo stream SSE resta senza eventi di simulazione
 * (soltanto `connected`/`ping`), così la prova isola il percorso HTTP.
 *
 * Le due prove girano in `Europe/Rome`: le etichette della HUD sono date
 * civili e la fuso del browser non deve spostare il giorno.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

/** Il browser della prova vive nel fuso del giocatore. */
test.use({ timezoneId: 'Europe/Rome', locale: 'it-IT' });

const CHECKPOINT_EVENT = {
  id: 'evt-crisi-1',
  date: '1951-01-15',
  headline: 'La crisi di Suez si chiude senza intervento',
  detail: 'Le parti accettano la mediazione: il governo può scegliere se proseguire.',
  source: 'world',
};

/**
 * Harness del secondo avanzamento.
 *
 * Stato del servizio (autorevole):
 *  - `runStatus: 'paused'` finché il run non riceve il `next` canonico;
 *  - `serverPaused` è il `pausedSimulation` pubblicato da `GET game`;
 *  - `turn`/`date` sono la fotografia del gioco restituita da `GET game`.
 *
 * Il test non mocka lo store: chiama le rotte vere usate dal client e lascia
 * che sia il browser a decidere il prossimo salto.
 *
 * `nextResponse: 'lost'` riproduce la rete che perde la risposta canonica:
 * il server chiude il run, il client non lo sa. `holdRunGets` tiene appesa la
 * GET del run, così solo l'SSE può riconciliare (la prova isola il canale).
 */
function installSecondAdvanceHarness(page, { startPaused = false, nextResponse = 'ok', holdRunGets = false } = {}) {
  const state = {
    runStatus: startPaused ? 'paused' : 'idle',
    serverPaused: startPaused
      ? {
        simulationId: 'run-1',
        remaining: 0,
        destination: '1 febbraio 1951',
        date: '1951-01-15',
        turn: 2,
        incomplete: false,
        eventId: CHECKPOINT_EVENT.id,
        checkpointId: 'cp-1',
        revision: 2,
      }
      : null,
    turn: startPaused ? 2 : 1,
    date: startPaused ? '1951-01-15' : '1951-01-01',
    jobPosts: 0,
    nextPosts: 0,
    runGets: 0,
    /** La GET di ripristino in ritardo ha davvero risposto (fence). */
    lateResolved: false,
  };

  const pausedRun = () => ({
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

  const completedRun = () => ({
    run: { id: 'run-1', status: 'completed', checkpoint_date: '1951-01-15', target_date: '1951-02-01' },
    awaitingNext: null,
    events: pausedRun().events,
    actionOutcomes: [],
    ongoingProcesses: [],
  });

  // GET game: il server pubblica la pausa solo mentre il run è davvero fermo.
  page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => json(route, {
    ...MOCK_GAME,
    currentTurn: state.turn,
    currentDate: state.date,
    worldRevision: state.turn,
    ...(state.serverPaused ? { pausedSimulation: state.serverPaused } : {}),
  }));

  // La GET del run: la prima (ripristino iniziale) risponde in ritardo con la
  // fotografia di *quando è partita* — è la richiesta che non deve risorgere.
  page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const runCompleted = state.runStatus === 'completed';

    if (request.method() === 'POST' && pathname.endsWith('/next')) {
      state.nextPosts += 1;
      // Chiusura canonica: il servizio non ha più una pausa su questo gioco.
      state.runStatus = 'completed';
      state.serverPaused = null;
      state.turn = 2;
      state.date = '1951-02-01';
      if (nextResponse === 'lost') {
        // La risposta si perde: il run è chiuso lato server, il client no.
        return route.abort('failed');
      }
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

    if (request.method() === 'GET') {
      state.runGets += 1;
      if (holdRunGets) await new Promise(() => { /* solo SSE riconcilia */ });
      const snapshot = runCompleted ? completedRun() : pausedRun();
      if (state.runGets === 1 && startPaused) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        state.lateResolved = true;
      }
      return json(route, snapshot);
    }

    return json(route, {}, 404);
  });

  // Job asincrono: POST + polling + esito, come il client vero.
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    state.jobPosts += 1;
    return json(route, { jobId: `secondo-job-${state.jobPosts}`, status: 'queued' });
  });
  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const jobId = pathname.endsWith('/result')
      ? pathname.split('/').slice(-2)[0]
      : pathname.split('/').pop();
    if (!pathname.endsWith('/result')) return json(route, { jobId, status: 'completed' });

    if (jobId === 'secondo-job-1' && !startPaused) {
      // Il primo salto della prova si ferma al checkpoint: da qui parte il
      // lettore. Quando la partita si apre già in pausa, il run esiste prima
      // del primo job: quel job è già il salto successivo.
      state.runStatus = 'paused';
      state.serverPaused = {
        simulationId: 'run-1',
        remaining: 0,
        destination: '1 febbraio 1951',
        date: '1951-01-15',
        turn: 2,
        incomplete: false,
        eventId: CHECKPOINT_EVENT.id,
        checkpointId: 'cp-1',
        revision: 2,
      };
      state.turn = 2;
      state.date = '1951-01-15';
      return json(route, {
        type: 'awaiting_next',
        simulationId: 'run-1',
        paused: true,
        revision: 2,
        checkpointId: 'cp-1',
        event: CHECKPOINT_EVENT,
        remaining: 0,
        destination: '1 febbraio 1951',
        changedRegions: [],
        newDate: '1951-01-15',
        newTurn: 2,
      });
    }

    // Il secondo salto porta davvero al turno successivo.
    state.turn = 3;
    state.date = '1951-03-01';
    return json(route, {
      type: 'world_advanced',
      simulationId: 'run-2',
      revision: 3,
      newTurn: 3,
      newDate: '1951-03-01',
      result: {
        simulationId: 'run-2',
        turn: 3,
        narration: 'Il secondo salto arriva a destinazione: il mondo è al turno tre.',
        events: [],
        eventDetails: [],
        periodStart: '1951-02-01',
        periodEnd: '1951-03-01',
      },
    });
  });

  return state;
}

/** Lo stream non porta eventi di simulazione: la prova isola l'HTTP. */
async function installSilentStream(page) {
  const seen = [];
  await page.route(`**/api/games/${MOCK_GAME_ID}/events*`, (route) => {
    seen.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      headers: { 'Cache-Control': 'no-cache' },
      body: 'event: connected\ndata: {"ok":true}\n\n',
    });
  });
  return seen;
}

/**
 * Stream SSE il cui terminale è deciso dal test.
 *
 * L'app apre la connessione al boot: la risposta resta sospesa finché il test
 * non accoda un `turn_complete`, che viene consegnato a quella connessione.
 * Terminata la risposta EventSource riconnette (~5 s) e il test può consegnare
 * un secondo terminale: serve a provare che un terminale estraneo non chiude
 * la pausa corrente e che quello giusto la chiude ancora.
 */
function installTerminalStream(page) {
  const queued = [];
  const waiters = [];
  const state = { released: 0, connections: 0 };

  // React StrictMode monta due volte l'effetto SSE: la prima connessione viene
  // chiusa dall'app. Il terminale va consegnato a **tutte** le connessioni in
  // attesa, così quella viva lo riceve sicuramente; le altre rispondono a vuoto.
  const release = (terminal) => {
    state.released += 1;
    if (!waiters.length) {
      queued.push(terminal);
      return;
    }
    for (const resolve of waiters.splice(0, waiters.length)) resolve(terminal);
  };

  page.route(`**/api/games/${MOCK_GAME_ID}/events*`, async (route) => {
    state.connections += 1;
    const terminal = queued.length
      ? queued.shift()
      : await new Promise((resolve) => waiters.push(resolve));
    const body = [
      'event: connected',
      'data: {"ok":true}',
      '',
      // Un evento SSE vale solo se il blocco è chiuso da una riga vuota: senza
      // la seconda riga vuota finale il browser lo scarta a fine risposta.
      ...(terminal
        ? ['event: turn_complete', `data: ${JSON.stringify(terminal)}`, '', '']
        : []),
    ].join('\n');
    try {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'Cache-Control': 'no-cache' },
        body,
      });
    } catch {
      /* connessione già chiusa dall'app (doppio mount): il terminale resta
         valido per le altre connessioni in attesa. */
    }
  });

  return {
    release,
    get released() { return state.released; },
    get connections() { return state.connections; },
  };
}

for (const width of [1280, 390]) {
  test(`secondo avanzamento: run_completed chiude la pausa e il salto dopo parte (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    const state = installSecondAdvanceHarness(page);

    await reachHud(page);
    // Nessun refresh: una variabile di pagina non sopravvive a un reload.
    await page.evaluate(() => { window.__secondoAvanzamentoSessione = 'viva'; });

    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');

    // Primo salto: il job si ferma sul checkpoint canonico.
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts).toBe(1);

    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    const proceed = reader.locator('.btn-continue-next');
    await expect(proceed).toHaveText('Procedi fino al 1 febbraio 1951');
    // Data e turno del checkpoint sono quelli del server.
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
    await expect(page.locator('.hud-date-long')).toHaveText('15 gennaio 1951');
    expect(state.serverPaused?.simulationId, 'la pausa è pubblicata dalla GET game').toBe('run-1');

    // Chiusura canonica del run: «Procedi fino al…» è l'HTTP autorevole.
    await proceed.click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader).toHaveCount(0);
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');

    // Il secondo click deve produrre la seconda POST /simulation-jobs, senza
    // refresh: la pausa chiusa non può più bloccare handleTimeSkip.
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts, { timeout: 15_000 }).toBe(2);

    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
    await expect(page.locator('.hud-date-long')).toHaveText('1 marzo 1951');
    expect(await page.evaluate(() => window.__secondoAvanzamentoSessione)).toBe('viva');
  });
}

for (const width of [1280, 390]) {
  test(`secondo avanzamento: una GET di ripristino in ritardo non riapre il run chiuso (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    await installSilentStream(page);
    // La partita si apre già in pausa (refresh durante il checkpoint): la
    // riconciliazione iniziale chiede il run, e quella GET risponde in ritardo.
    const state = installSecondAdvanceHarness(page, { startPaused: true });

    await reachHud(page);
    await page.evaluate(() => { window.__secondoAvanzamentoSessione = 'viva'; });
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
    await expect(page.locator('.hud-date-long')).toHaveText('15 gennaio 1951');

    // La riconciliazione iniziale ha già chiesto il run (risposta in ritardo).
    await expect.poll(() => state.runGets, { timeout: 10_000 }).toBe(1);

    // Il giocatore avanza: la pausa reale non si aggira, si riapre il lettore.
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 10_000 });
    expect(state.jobPosts, 'nessun nuovo salto mentre il checkpoint è aperto').toBe(0);

    // Decide sul checkpoint canonico: il run si chiude davvero.
    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    await expect(reader).toHaveCount(0);
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');

    // La GET partita prima del terminale risponde ora con la vecchia pausa:
    // non deve resuscitare il lettore né la pausa.
    await expect.poll(() => state.lateResolved, { timeout: 15_000 }).toBe(true);
    // Il lettore non deve comparire nemmeno per un istante: si campiona una
    // finestra intera, perché un singolo controllo (o l'attesa automatica di
    // `toHaveCount`) si accontenterebbe del poll successivo che lo richiude.
    for (let sample = 0; sample < 12; sample += 1) {
      expect(await reader.count(), `lettore riaperto al campione ${sample}`).toBe(0);
      await page.waitForTimeout(250);
    }
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');

    // E il salto successivo parte: nessuna pausa fantasma.
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts, { timeout: 15_000 }).toBe(1);
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
    await expect(page.locator('.hud-date-long')).toHaveText('1 marzo 1951');
    expect(await page.evaluate(() => window.__secondoAvanzamentoSessione)).toBe('viva');
  });
}

/**
 * Review fix round 1 — il terminale che arriva senza la risposta di `/next`.
 *
 * Il caso reale: il server chiude il run, la risposta HTTP si perde. Il
 * lettore si chiude (SSE o polling) ma `game.pausedSimulation` resta: il
 * click successivo viene rifiutato prima della POST e lo stallo è identico.
 * Qui la GET del run resta appesa, quindi **solo** il terminale SSE può
 * riconciliare la pausa.
 */
for (const width of [1280, 390]) {
  test(`secondo avanzamento: /next perduto, il terminale SSE chiude la pausa (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const stream = installTerminalStream(page);
    const state = installSecondAdvanceHarness(page, { nextResponse: 'lost', holdRunGets: true });

    await reachHud(page);
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');

    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts).toBe(1);

    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');

    // «Procedi fino al…»: il server chiude il run, la risposta non arriva.
    await reader.locator('.btn-continue-next').click();
    await expect.poll(() => state.nextPosts).toBe(1);
    expect(state.serverPaused, 'il server ha già chiuso il run').toBeNull();
    await expect(reader).toHaveCount(1);

    // Il terminale vero dichiara il run chiuso: lettore **e** pausa spariscono.
    stream.release({
      simulationId: 'run-1',
      turn: 2,
      narration: 'Il periodo arriva alla destinazione.',
      events: [],
      eventDetails: [],
      newTurn: 2,
      newDate: '1951-02-01',
      changedRegions: [],
      pausedBudget: false,
    });
    await expect(reader).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');

    // Un solo click: la pausa chiusa non blocca più il salto successivo.
    await page.locator('.hud-advance-btn').click();
    await page.locator('.time-desk-next').click();
    await expect.poll(() => state.jobPosts, { timeout: 15_000 }).toBe(2);
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
    await expect(page.locator('.hud-date-long')).toHaveText('1 marzo 1951');
  });
}

/**
 * Stesso scenario senza SSE: il polling della GET del run è l'unica conferma.
 * La pausa chiusa deve sparire dallo store, non soltanto il lettore.
 */
test('secondo avanzamento: /next perduto, il polling del run chiude la pausa (1280px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  await installSilentStream(page);
  const state = installSecondAdvanceHarness(page, { nextResponse: 'lost' });

  await reachHud(page);
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect.poll(() => state.jobPosts).toBe(1);

  const reader = page.locator('.simulation-event-reader');
  await expect(reader).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');

  await reader.locator('.btn-continue-next').click();
  await expect.poll(() => state.nextPosts).toBe(1);
  expect(state.serverPaused).toBeNull();

  // Il polling conferma il run chiuso e chiude lettore e pausa: data e turno
  // arrivano dal salto successivo (il polling non pubblica un terminale).
  await expect(reader).toHaveCount(0, { timeout: 20_000 });

  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect.poll(() => state.jobPosts, { timeout: 15_000 }).toBe(2);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
});

/**
 * Un terminale di un **altro** run non è un'autorizzazione a chiudere la pausa
 * corrente: non deve mutare data/turno, non deve pubblicare la sua cronaca e
 * non deve sbloccare il salto. Il terminale del run giusto la chiude ancora.
 */
test('secondo avanzamento: un terminale di un altro run non chiude la pausa corrente (1280px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const stream = installTerminalStream(page);
  const state = installSecondAdvanceHarness(page);

  await reachHud(page);
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect.poll(() => state.jobPosts).toBe(1);

  const reader = page.locator('.simulation-event-reader');
  await expect(reader).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
  await expect(page.locator('.hud-date-long')).toHaveText('15 gennaio 1951');
  await expect(page.locator('.hud-advance-btn')).toBeDisabled();

  // Terminale estraneo: data e turno del futuro di un altro run.
  stream.release({
    simulationId: 'run-9',
    turn: 9,
    narration: 'Un futuro che non appartiene a questa partita.',
    events: ['Futuro estraneo'],
    eventDetails: [{
      id: 'evt-estraneo',
      date: '1953-06-01',
      headline: 'Futuro estraneo',
      detail: 'Non deve essere pubblicato.',
      source: 'world',
    }],
    newTurn: 9,
    newDate: '1953-06-01',
    changedRegions: [{ id: 'ALPHA', owner: 'EST' }],
    pausedBudget: false,
  });
  await expect.poll(() => stream.released, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(500);

  // La partita corrente è intatta: lettore, pausa, data e nessun salto.
  await expect(reader).toHaveCount(1);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
  await expect(page.locator('.hud-date-long')).toHaveText('15 gennaio 1951');
  await expect(page.locator('.hud-advance-btn')).toBeDisabled();
  expect(state.serverPaused?.simulationId).toBe('run-1');
  expect(state.jobPosts).toBe(1);
  await expect(page.locator('.feed-item', { hasText: 'Futuro estraneo' })).toHaveCount(0);

  // Il terminale del run giusto (alla riconnessione SSE) chiude davvero.
  stream.release({
    simulationId: 'run-1',
    turn: 2,
    narration: 'Il periodo arriva alla destinazione.',
    events: [],
    eventDetails: [],
    newTurn: 2,
    newDate: '1951-02-01',
    changedRegions: [],
    pausedBudget: false,
  });
  await expect.poll(() => stream.released, { timeout: 20_000 }).toBe(2);
  await expect(reader).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  await expect(page.locator('.hud-advance-btn')).toBeEnabled();

  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect.poll(() => state.jobPosts, { timeout: 15_000 }).toBe(2);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
});
