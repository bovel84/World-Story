/**
 * Task C — errore riprovabile, identità del salto, pause e 409
 * ==========================================================
 * Tutto il confine HTTP è mockato (`installMockApi` + rotte locali), gli store
 * e la HUD sono quelli veri; lo stream SSE non porta eventi di simulazione.
 * Il mock è **idempotente come la rotta vera**: la stessa chiave non crea un
 * secondo job, e restituisce il job esistente.
 *
 * Casi (piano Task C):
 *  - esito ignoto: avvertenza italiana persistente, «Riprova», stessa chiave e
 *    stessi giorni anche se il giocatore seleziona un'altra destinazione;
 *  - job `failed` confermato dal server: una nuova chiave è ammessa e il
 *    secondo tentativo arriva a destinazione;
 *  - 409 con checkpoint attivo: si riconcilia la pausa canonica, nessun
 *    secondo run, nessun bypass;
 *  - HTTP riuscito ma refresh fallito: niente nuovo salto, solo riallineamento.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

test.use({ timezoneId: 'Europe/Rome', locale: 'it-IT' });

const CHECKPOINT_EVENT = {
  id: 'evt-crisi-1',
  date: '1951-01-15',
  headline: 'La crisi di Suez si chiude senza intervento',
  detail: 'Le parti accettano la mediazione: il governo può scegliere se proseguire.',
  source: 'world',
};

const PAUSED = {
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

/**
 * Harness del salto: la POST è idempotente per chiave, il job ha un esito
 * deciso dal test, `GET game` è il server autorevole.
 *
 * `losePostResponse` riproduce la risposta persa **dopo** l'accettazione: il
 * job esiste, il client non lo sa.
 */
function installJobHarness(page, {
  losePostResponse = false,
  conflict = false,
  idempotencyConflict = false,
  jobOutcomes = [],
  failGameAfterJob = false,
  // Task C round 1 — la SSE reale anticipa data/turno prima che il polling
  // del job risponda; il primo GET del job fallisce come un 404 di rete.
  earlySse = false,
  failFirstStatus = false,
  // Task C round 2 — il polling del job resta appeso finché il test non lo
  // rilascia: è la richiesta «tenuta» durante la quale la partita può essere
  // sostituita (uscita al menu + caricamento di un salvataggio).
  holdStatus = false,
  // Task C round 2 — il job appeso appartiene alla sessione abbandonata: il
  // suo completamento non ha committato nulla nella partita ripresa dal
  // salvataggio (che riparte dal turno salvato).
  firstJobDoesNotCommit = false,
} = {}) {
  let releaseSse = () => {};
  let releaseStatus = () => {};
  const state = {
    turn: 1,
    date: '1951-01-01',
    worldRevision: 1,
    paused: null,
    jobs: new Map(),
    jobsById: new Map(),
    postKeys: [],
    postBodies: [],
    posts: 0,
    jobResults: 0,
    jobStatusGets: 0,
    gameGets: 0,
    gameFailureArmed: false,
    sseSent: false,
    // Il test decide quando la SSE può essere consegnata e quando il primo
    // polling può fallire: l'ordine è quello del caso da riprodurre.
    sseGate: new Promise((resolve) => { releaseSse = resolve; }),
    statusGate: new Promise((resolve) => { releaseStatus = resolve; }),
    releaseSse: () => releaseSse(),
    releaseStatus: () => releaseStatus(),
    // Un cancello per job: rilasciare il vecchio non sblocca il nuovo.
    statusGates: new Map(),
    releaseJobStatus: (jobId) => {
      const gate = state.statusGates.get(jobId);
      if (gate) gate.release();
    },
  };

  const statusGateFor = (jobId) => {
    if (!state.statusGates.has(jobId)) {
      let release = () => {};
      const promise = new Promise((resolve) => { release = resolve; });
      state.statusGates.set(jobId, { promise, release });
    }
    return state.statusGates.get(jobId);
  };

  const nextMonthDate = () => `1951-${String(state.turn + 1).padStart(2, '0')}-01`;

  page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => {
    state.gameGets += 1;
    if (state.gameFailureArmed && state.jobResults > 0) {
      state.gameFailureArmed = false;
      return json(route, { error: 'sincronizzazione non disponibile' }, 500);
    }
    return json(route, {
      ...MOCK_GAME,
      currentTurn: state.turn,
      currentDate: state.date,
      worldRevision: state.worldRevision,
      ...(state.paused ? { pausedSimulation: state.paused } : {}),
    });
  });

  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    state.posts += 1;
    const key = route.request().headers()['idempotency-key'] || '';
    state.postKeys.push(key);
    state.postBodies.push(JSON.parse(route.request().postData() || '{}'));

    // Idempotenza della rotta vera: la chiave già accettata è la risposta.
    const existing = state.jobs.get(key);
    if (existing) {
      return json(route, { type: 'job_replayed', jobId: existing.id, status: 'queued', replayed: true });
    }
    if (conflict && state.posts === 1) {
      state.paused = { ...PAUSED };
      state.turn = 2;
      state.date = '1951-01-15';
      return json(route, { error: 'Simulazione già attiva per questa partita', code: 'simulation_in_progress' }, 409);
    }
    if (idempotencyConflict && state.posts === 1) {
      // Stessa chiave legata a un payload diverso: il server espone il jobId
      // del job esistente, ma il client non deve caricarlo né ripostare.
      return json(route, {
        error: 'idempotency_conflict: stessa chiave con payload diverso (job esistente job-other) sk-live-SECRET-123',
        code: 'idempotency_conflict',
        jobId: 'job-other',
      }, 409);
    }

    const outcome = jobOutcomes[state.jobs.size] || 'world_advanced';
    const job = { id: `job-${state.jobs.size + 1}`, key, outcome, applied: false };
    state.jobs.set(key, job);
    state.jobsById.set(job.id, job);
    if (losePostResponse) return route.abort('failed');
    return json(route, { jobId: job.id, status: 'queued' }, 202);
  });

  page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const segments = pathname.split('/');
    const jobId = pathname.endsWith('/result') ? segments[segments.length - 2] : segments[segments.length - 1];
    const job = state.jobsById.get(jobId);
    if (!job) return json(route, { error: 'Job non trovato' }, 404);

    if (!pathname.endsWith('/result')) {
      state.jobStatusGets += 1;
      if (failFirstStatus && state.jobStatusGets === 1) {
        // La SSE ha già committato il turno: solo ora il polling fallisce.
        await state.statusGate;
        return json(route, { error: 'Job non trovato' }, 404);
      }
      if (holdStatus) {
        // Richiesta tenuta: il client non sa ancora nulla dell'esito.
        await statusGateFor(jobId).promise;
      }
      if (job.outcome === 'failed') {
        return json(route, {
          jobId,
          status: 'failed',
          // Dettaglio tecnico del provider: la UI non deve riversarlo.
          error: '{"error":"Incorrect API key provided: sk-live-SECRET-123"}',
        });
      }
      return json(route, { jobId, status: 'completed' });
    }

    if (job.outcome === 'failed') {
      return json(route, { error: 'provider down' }, 424);
    }

    // Idempotente: il risultato si applica una volta sola, anche se richiesto
    // di nuovo dopo un replay.
    if (!job.applied) {
      job.applied = true;
      state.jobResults += 1;
      const newDate = nextMonthDate();
      const newTurn = state.turn + 1;
      job.result = {
        type: 'world_advanced',
        simulationId: 'run-2',
        revision: newTurn,
        newTurn,
        newDate,
        result: {
          simulationId: 'run-2',
          turn: newTurn,
          narration: 'Il salto arriva a destinazione.',
          events: [],
          eventDetails: [],
          periodStart: state.date,
          periodEnd: newDate,
        },
      };
      // La partita nuova nasce da un salvataggio: un salto della sessione
      // abbandonata non ha committato nulla in questa vita.
      if (!(firstJobDoesNotCommit && state.jobResults === 1)) {
        state.turn = newTurn;
        state.date = newDate;
      }
    }
    return json(route, job.result);
  });

  // Task C round 1 — SSE reale: il `turn_complete` del server arriva prima
  // che il polling del job risponda. Una sola consegna: le riconnessioni
  // successive non devono ripetere il terminale.
  page.route(`**/api/games/${MOCK_GAME_ID}/events`, async (route) => {
    if (!earlySse) {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ['event: connected', 'data: {"ok":true}', '', 'event: ping', 'data: {}', ''].join('\n'),
      });
    }
    if (state.sseSent) {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ['event: connected', 'data: {"ok":true}', ''].join('\n'),
      });
    }
    await state.sseGate;
    state.sseSent = true;
    // Il server ha già committato il turno che il job stava elaborando.
    state.turn = 2;
    state.date = '1951-02-01';
    state.worldRevision = 2;
    const job = [...state.jobsById.values()][0];
    if (job && !job.applied) {
      job.applied = true;
      job.result = {
        type: 'world_advanced',
        simulationId: 'run-2',
        revision: 2,
        newTurn: 2,
        newDate: '1951-02-01',
        result: {
          simulationId: 'run-2',
          turn: 2,
          narration: 'Il salto arriva a destinazione.',
          events: [],
          eventDetails: [],
          periodStart: '1951-01-01',
          periodEnd: '1951-02-01',
        },
      };
    }
    const body = [
      'event: connected', 'data: {"ok":true}', '',
      'event: turn_complete',
      `data: ${JSON.stringify({
        simulationId: 'run-2',
        turn: 2,
        newTurn: 2,
        newDate: '1951-02-01',
        narration: 'Il salto arriva a destinazione.',
        events: [],
        eventDetails: [],
      })}`, '',
    ].join('\n');
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      headers: { 'Cache-Control': 'no-cache' },
      // Una riga vuota finale è obbligatoria: l'ultimo evento SSE viene
      // consegnato solo quando il blocco è terminato da una riga vuota.
      body: `${body}\n`,
    });
  });

  // Rewind esplicito (invalidazione del tentativo in corso).
  page.route(`**/api/games/${MOCK_GAME_ID}/rewind`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    state.turn = 1;
    state.date = '1951-01-01';
    state.worldRevision = 1;
    state.paused = null;
    return json(route, { type: 'rewind', newTurn: 1, newDate: '1951-01-01' });
  });

  // Chiusura canonica del checkpoint (409) e lettura del run.
  page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'POST' && pathname.endsWith('/next')) {
      state.paused = null;
      state.turn = 2;
      state.date = '1951-02-01';
      return json(route, {
        type: 'run_completed',
        simulationId: 'run-1',
        actions: [],
        result: {
          simulationId: 'run-1',
          turn: 2,
          narration: 'Il checkpoint è chiuso.',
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
      return json(route, {
        run: {
          id: 'run-1',
          status: state.paused ? 'paused' : 'completed',
          checkpoint_date: '1951-01-15',
          target_date: '1951-02-01',
        },
        awaitingNext: state.paused ? PAUSED : null,
        events: [{
          id: CHECKPOINT_EVENT.id,
          checkpointId: 'cp-1',
          date: CHECKPOINT_EVENT.date,
          headline: CHECKPOINT_EVENT.headline,
          detail: CHECKPOINT_EVENT.detail,
          source: CHECKPOINT_EVENT.source,
        }],
        actionOutcomes: [],
        ongoingProcesses: [],
      });
    }
    return json(route, {}, 404);
  });

  return state;
}

async function openTimeDesk(page) {
  await page.locator('.hud-advance-btn').click();
  await expect(page.locator('.time-desk-content')).toBeVisible();
}

async function choosePreset(page, label) {
  await page.locator('.time-desk-presets button', { hasText: label }).first().click();
}

for (const width of [1280, 390]) {
  test(`Task C: esito ignoto riusa la stessa chiave e gli stessi giorni (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const state = installJobHarness(page, { losePostResponse: true });
    await reachHud(page);

    // Primo salto: 1 mese (1951-01-01 → 1951-02-01, 31 giorni). La risposta
    // della POST si perde dopo l'accettazione lato server.
    await openTimeDesk(page);
    await choosePreset(page, '1 mese');
    await expect.poll(() => state.posts).toBe(1);
    await expect(page.locator('.advance-error-banner')).toBeVisible({ timeout: 15_000 });
    const text = page.locator('.advance-error-text');
    await expect(text).toContainText('non ha ricevuto conferma');
    await expect(text).toContainText('senza creare un secondo salto');
    // Il pulsante è nella HUD vera e il messaggio non sparisce da solo:
    // si attende oltre qualunque timer di scomparsa (il vecchio era 8 s).
    await expect(page.locator('.advance-error-retry')).toHaveText('Riprova');
    await page.waitForTimeout(9_000);
    await expect(page.locator('.advance-error-banner')).toBeVisible();
    expect(state.posts, 'un solo tentativo finché l’esito è ignoto').toBe(1);

    // Il giocatore seleziona un'altra destinazione **prima** che l'esito sia
    // noto: il client non può creare un secondo salto.
    await openTimeDesk(page);
    await choosePreset(page, '3 mesi');
    await expect.poll(() => state.posts, { timeout: 15_000 }).toBe(2);

    expect(state.postKeys[0]).toBeTruthy();
    expect(state.postKeys[1], 'stessa chiave di idempotenza').toBe(state.postKeys[0]);
    expect(state.postBodies[0].jump_days).toBe(31);
    expect(state.postBodies[1].jump_days, 'stessi giorni del tentativo originale').toBe(31);
    expect(state.jobs.size, 'un solo job sul server').toBe(1);

    // L'esito arriva: la partita avanza e l'avvertenza sparisce.
    await expect(page.locator('.advance-error-banner')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  });
}

for (const width of [1280, 390]) {
  test(`Task C: un job failed confermato ammette una nuova chiave (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const state = installJobHarness(page, { jobOutcomes: ['failed', 'world_advanced'] });
    await reachHud(page);

    await openTimeDesk(page);
    await choosePreset(page, '1 mese');
    const banner = page.locator('.advance-error-banner');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    const text = page.locator('.advance-error-text');
    await expect(text).toContainText('non è riuscita');
    await expect(page.locator('.advance-error-retry')).toHaveText('Riprova');
    // Nessun dettaglio tecnico o chiave del provider.
    const shown = await text.innerText();
    expect(shown).not.toContain('sk-live');
    expect(shown).not.toContain('SECRET');
    expect(shown).not.toContain('{');
    expect(shown).not.toContain('"error"');
    expect(shown).not.toMatch(/at\s+\S+:\d+/);
    expect(state.posts).toBe(1);

    // «Riprova»: il fallimento è confermato, quindi una nuova chiave è ammessa.
    await page.locator('.advance-error-retry').click();
    await expect.poll(() => state.posts, { timeout: 15_000 }).toBe(2);
    expect(state.postKeys[1]).toBeTruthy();
    expect(state.postKeys[1], 'fallimento confermato → nuova chiave').not.toBe(state.postKeys[0]);
    expect(state.postBodies[1].jump_days).toBe(31);

    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  });
}

test('Task C: il 409 con checkpoint attivo riconcilia la pausa, senza un secondo run (1280px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const state = installJobHarness(page, { conflict: true });
  await reachHud(page);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts).toBe(1);

  // Il server ha già un checkpoint: il client riapre il lettore canonico,
  // non aggira la pausa e non apre un secondo run.
  const reader = page.locator('.simulation-event-reader');
  await expect(reader).toBeVisible({ timeout: 15_000 });
  await expect(reader.locator('.btn-continue-next')).toHaveText('Procedi fino al 1 febbraio 1951');
  await expect(page.locator('.advance-error-banner')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.jobs.size).toBe(0);
  await expect(page.locator('.hud-advance-btn')).toBeDisabled();

  // Decisione canonica sul checkpoint: si chiude davvero.
  await reader.locator('.btn-continue-next').click();
  await expect(reader).toHaveCount(0);
  await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  await expect(page.locator('.hud-advance-btn')).toBeEnabled();

  // Solo ora un nuovo salto, con una chiave nuova.
  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts, { timeout: 15_000 }).toBe(2);
  expect(state.postKeys[1]).not.toBe(state.postKeys[0]);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 3', { timeout: 15_000 });
  await expect(page.locator('.hud-date-long')).toHaveText('1 marzo 1951');
});

test('Task C: HTTP riuscito ma refresh fallito non rigenera il salto (1280px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const state = installJobHarness(page, { failGameAfterJob: true });
  state.gameFailureArmed = true;
  await reachHud(page);

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.jobs.size, { timeout: 15_000 }).toBe(1);

  // Il salto è già registrato sul server: l'errore è di riallineamento, non un
  // invito a un nuovo salto.
  const banner = page.locator('.advance-error-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.advance-error-text')).toContainText('registrato sul server');
  await expect(page.locator('.advance-error-retry')).toHaveText('Sincronizza');
  expect(state.posts).toBe(1);

  // «Sincronizza» rilegge la partita e non fa alcuna POST.
  await page.locator('.advance-error-retry').click();
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  expect(state.posts, 'nessun nuovo salto dopo un HTTP riuscito').toBe(1);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
  await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
});

test('Task C round 1: la SSE anticipa il turno, il primo polling fallisce e Riprova non crea un secondo salto', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const state = installJobHarness(page, { earlySse: true, failFirstStatus: true });
  await reachHud(page);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  // La POST è accettata: il job esiste e il suo id è noto al client.
  await expect.poll(() => state.posts).toBe(1);
  await expect.poll(() => state.jobStatusGets).toBe(1);

  // La SSE reale committa il turno **prima** che il polling risponda: data,
  // turno e revisione si muovono mentre il tentativo è ancora ignoto.
  state.releaseSse();
  await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2');
  state.releaseStatus();

  const banner = page.locator('.advance-error-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.advance-error-text')).toContainText('senza creare un secondo salto');
  await expect(page.locator('.advance-error-retry')).toHaveText('Riprova');
  expect(state.posts).toBe(1);
  expect(state.jobs.size).toBe(1);

  // «Riprova» non deve dedurre una nuova identità dalla data/turno/revisione
  // cambiati dalla SSE: il job accettato è già noto e si interroga quello.
  await page.locator('.advance-error-retry').click();
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  expect(state.posts, 'nessuna seconda POST dopo un tentativo accettato').toBe(1);
  expect(state.jobs.size, 'un solo job sul server').toBe(1);
  expect(state.postKeys[1], 'nessuna chiave nuova').toBeUndefined();

  // Il completamento tardivo riallinea la partita senza regredire né duplicare.
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 2', { timeout: 15_000 });
  await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
});

test('Task C round 1: un idempotency_conflict esplicito non carica il job altrui e offre solo la sincronizzazione', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const state = installJobHarness(page, { idempotencyConflict: true });
  await reachHud(page);

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts).toBe(1);

  const banner = page.locator('.advance-error-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const text = page.locator('.advance-error-text');
  await expect(page.locator('.advance-error-retry')).toHaveText('Sincronizza');
  const shown = await text.innerText();
  expect(shown).not.toContain('sk-live');
  expect(shown).not.toContain('SECRET');
  expect(shown).not.toContain('job-other');
  expect(shown).not.toContain('idempotency_conflict');
  expect(shown).not.toContain('{');
  // Il job di un altro payload non viene mai letto né applicato.
  expect(state.jobStatusGets, 'nessun GET del job in conflitto').toBe(0);
  expect(state.jobs.size, 'nessun secondo job').toBe(0);

  await page.locator('.advance-error-retry').click();
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  expect(state.posts, 'la sincronizzazione non riposta').toBe(1);
  expect(state.jobStatusGets).toBe(0);
});

test('Task C round 1: un rewind esplicito dimentica il tentativo ignoto e non auto-avvia Riprova', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  const state = installJobHarness(page, { losePostResponse: true });
  await reachHud(page);

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts).toBe(1);
  const banner = page.locator('.advance-error-banner');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  expect(state.jobs.size).toBe(1);

  // Il giocatore annulla esplicitamente la mossa: il tentativo ignoto non
  // appartiene più alla nuova fotografia della partita.
  await page.locator('.hud-date-nav[aria-label="Torna al turno precedente"]').click();
  await page.getByRole('button', { name: 'Annulla mossa' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

  await expect(banner, 'il tentativo vecchio non resta a schermo').toHaveCount(0, { timeout: 10_000 });
  expect(state.posts, 'nessuna POST automatica dopo l’invalidazione').toBe(1);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');
  await expect(page.locator('.hud-date-long')).toHaveText('1 gennaio 1951');
});

// ── Task C round 2 — il `finally` vecchio non lascia (né spegne) i flag ──
//
// La sostituzione della partita (uscita al menu + ripresa di un salvataggio)
// invalida il comando in volo. Il `finally` dell'avanzamento vecchio deve
// comunque spegnere **i propri** flag: con la guardia secca «comando non
// corrente → non toccare nulla» lo spinner e il busy restavano accesi per
// sempre, bloccando il giocatore sul loader della landing. Simmetricamente
// quella risposta non deve spegnere l'avanzamento nuovo della partita nuova.

const SAVE = {
  id: 'save-round2',
  game_id: MOCK_GAME_ID,
  name: 'Partita di prova',
  current_turn: 1,
  current_date: '1951-01-01',
  saved_at: '1951-01-01T10:00:00.000Z',
};

/** Elenco salvataggi della landing + ripresa esplicita dello snapshot. */
async function installSaves(page) {
  await page.route('**/api/saves', (route) => json(route, { saves: [SAVE] }));
  await page.route('**/api/saves/*/load', (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 405);
    return json(route, { ok: true, loaded: SAVE.id });
  });
}

/** Uscita al menu principale (l'avanzamento vecchio resta appeso). */
async function backToLanding(page) {
  await page.locator('.hud-icon-btn[aria-label="Torna al menu principale"]').click();
  await expect(page.locator(`[data-landing-save-card="${SAVE.id}"]`)).toBeVisible({ timeout: 15_000 });
}

test('Task C round 2: la risposta vecchia di un salto appeso spegne i propri flag e non blocca il loader', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  await installSaves(page);
  // Il job appeso appartiene alla sessione abbandonata: quando risponde non
  // committa nulla nella partita che il salvataggio riporta al turno 1.
  const state = installJobHarness(page, { holdStatus: true, firstJobDoesNotCommit: true });
  await reachHud(page);
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  // La POST è accettata e il polling resta appeso: il salto è in corso.
  await expect.poll(() => state.posts).toBe(1);
  await expect.poll(() => state.jobStatusGets).toBe(1);
  await expect(page.locator('.turn-progress-banner')).toBeVisible();
  await expect(page.locator('.hud-advance-btn')).toHaveAttribute('aria-busy', 'true');

  // Il giocatore esce al menu mentre il salto è ancora in volo.
  await backToLanding(page);

  // La risposta del salto appeso arriva **dopo** che il comando è stato
  // invalidato: i flag accesi dal tentativo vecchio vanno spenti comunque.
  state.releaseJobStatus('job-1');
  await expect(page.locator('.gl-loader'), 'il loader non resta latchato per sempre').toHaveCount(0, { timeout: 15_000 });

  // Il risultato del job vecchio non è applicato alla partita nuova.
  await expect.poll(() => state.jobResults).toBe(1);
  await page.locator(`[data-landing-save-card="${SAVE.id}"] .landing-save-play`).click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.hud-turn-badge')).toHaveText('TURNO 1');
  await expect(page.locator('.hud-date-long')).toHaveText('1 gennaio 1951');
  await expect(page.locator('.turn-progress-banner'), 'nessun avanzamento residuo nella partita nuova').toHaveCount(0);

  // La partita nuova è viva: un salto nuovo parte, arriva a destinazione e
  // spegne i propri flag.
  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts, { timeout: 15_000 }).toBe(2);
  state.releaseJobStatus('job-2');
  await expect(page.locator('.turn-progress-banner')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.hud-advance-btn')).toBeEnabled();
  expect(state.posts, 'nessuna POST automatica del tentativo vecchio').toBe(2);
});

test('Task C round 2: la risposta del salto vecchio non spegne l’avanzamento nuovo', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await installMockApi(page);
  await installSaves(page);
  const state = installJobHarness(page, { holdStatus: true });
  await reachHud(page);

  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts).toBe(1);
  await expect.poll(() => state.jobStatusGets).toBe(1);
  await backToLanding(page);

  // Il salvataggio viene ripreso mentre la risposta vecchia è ancora appesa:
  // il click è iniettato perché il loader della landing è proprio lo stato
  // latchato sotto prova (coprirebbe il pulsante nell'istante del difetto).
  await page.locator(`[data-landing-save-card="${SAVE.id}"] .landing-save-play`).dispatchEvent('click');
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });

  // Nella partita nuova il giocatore avvia un salto proprio: i flag sono suoi.
  await openTimeDesk(page);
  await choosePreset(page, '1 mese');
  await expect.poll(() => state.posts).toBe(2);
  await expect.poll(() => state.jobStatusGets).toBe(2);
  await expect(page.locator('.turn-progress-banner')).toBeVisible();

  // Arriva la risposta del salto vecchio: non deve spegnere il nuovo.
  state.releaseJobStatus('job-1');
  await page.waitForTimeout(1500);
  await expect(page.locator('.turn-progress-banner'), 'il nuovo avanzamento resta acceso').toBeVisible();
  await expect(page.locator('.hud-advance-btn')).toContainText('Genera');
  await expect(page.locator('.hud-advance-btn')).toHaveAttribute('aria-busy', 'true');

  // Il salto nuovo si conclude: solo allora i flag si spengono.
  state.releaseJobStatus('job-2');
  await expect(page.locator('.turn-progress-banner')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.hud-advance-btn')).toContainText('Avanza');
  await expect(page.locator('.hud-advance-btn')).toBeEnabled();
});
