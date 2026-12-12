/**
 * P1A — Feedback veritiero delle attese.
 * =====================================
 * Mock solo il confine che il browser attraversa davvero (`/api/**`). Nessun
 * backend, provider o rete esterna: le attese sono prodotte da risposte
 * ritardate e stati job espliciti.
 *
 * Contratti verificati:
 *  - la generazione mondo mostra la fase letterale del server e la percentuale
 *    solo quando done/total sono noti; durante il Dossier (denominatore
 *    sconosciuto) non esiste alcuna percentuale, nemmeno il vecchio 97%;
 *  - il tempo trascorso è reale e cambia entro cinque secondi;
 *  - il salto temporale espone gli stati pubblici del job (queued/running) e
 *    non sovrascrive la narrazione SSE più ricca;
 *  - la replica diplomatica e il ministro del Tesoro mostrano un'attesa
 *    visibile e temporizzata prima del risultato.
 */
import { test, expect } from 'playwright/test';
import {
  installMockApi, MOCK_GAME, MOCK_GAME_ID, MOCK_TEMPLATE, MOCK_WORLD_ID,
} from '../mock-api.mjs';
import {
  reachHud, openGovernment, send, replies,
} from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Legge i secondi reali mostrati dal timer e li restituisce come numero.
 * Il confronto numerico, non il testo, prova che il tempo avanza davvero.
 */
async function elapsedSeconds(locator) {
  const text = await locator.innerText();
  const match = text.match(/Tempo trascorso:\s*(?:(\d+)\s*min\s*)?(\d+)\s*s/);
  expect(match, `tempo trascorso leggibile in "${text}"`).not.toBeNull();
  return Number(match[1] || 0) * 60 + Number(match[2]);
}

/** Il numero di secondi deve crescere davvero con il tempo di parete. */
async function expectElapsedGrows(locator, timeout = 5_000) {
  const first = await elapsedSeconds(locator);
  await expect.poll(() => elapsedSeconds(locator), { timeout }).toBeGreaterThan(first);
}

for (const width of [1280, 390]) {
  test(`P1A generazione mondo: fase reale, 50% solo se noto, poi Dossier senza percentuale (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);

    const STAGE = 'Preparazione della mappa fisica';
    let polls = 0;
    let bootstrapStartedAt = 0;

    await page.route('**/api/worlds/generate', (route) => {
      if (route.request().method() !== 'POST') return json(route, {}, 404);
      return json(route, { jobId: 'wait-world-job', status: 'queued' });
    });
    await page.route('**/api/worlds/jobs/wait-world-job', (route) => {
      polls += 1;
      if (polls <= 4) {
        return json(route, { status: 'running', progress: { done: 3, total: 6, stage: STAGE } });
      }
      if (polls === 5) {
        // La mappa arriva a 100%: la percentuale può esistere solo qui, con un
        // denominatore reale, e non deve sopravvivere alla fase successiva.
        return json(route, { status: 'running', progress: { done: 6, total: 6, stage: 'Completamento della mappa' } });
      }
      return json(route, {
        status: 'completed',
        result: {
          templateId: MOCK_TEMPLATE.id,
          worldId: MOCK_WORLD_ID,
          date: '1951-01-01',
          countries: MOCK_TEMPLATE.countries,
          regions: MOCK_GAME.world.regions,
          regionIds: { ALPHA: 'ALPHA', BETA: 'BETA' },
          playerCountryCode: 'ALPHA',
        },
      });
    });
    await page.route(`**/api/games/${MOCK_GAME_ID}/bootstrap-status`, (route) => {
      if (!bootstrapStartedAt) bootstrapStartedAt = Date.now();
      const status = Date.now() - bootstrapStartedAt > 6_500 ? 'ready' : 'initializing';
      return json(route, { status });
    });

    await page.goto('/');
    await page.locator('.landing-cta').click();
    await page.locator('.template-card').first().click();
    await page.locator('.country-list-item').first().click();
    await page.locator('.btn-play').click();

    const loader = page.locator('.gl-loader');
    await expect(loader).toBeVisible();

    // Fase letterale del server + percentuale intera reale (3/6).
    await expect(loader.locator('.gl-phase')).toHaveText(STAGE, { timeout: 10_000 });
    await expect(loader).toContainText('50%');
    await expect(loader.locator('.gl-progress')).toHaveAttribute('role', 'progressbar');
    await expect(loader.locator('.gl-progress')).toHaveAttribute('aria-valuenow', '50');

    // Dossier: il denominatore non è noto → nessuna percentuale, nemmeno 97%.
    await expect(loader.locator('.gl-phase')).toContainText('Preparazione del Dossier nazionale', { timeout: 15_000 });
    const dossierText = await loader.innerText();
    expect(dossierText).not.toMatch(/\d+\s*%/);
    expect(dossierText).not.toContain('97');
    expect(await loader.locator('.gl-progress').getAttribute('aria-valuenow')).toBeNull();

    // Tempo trascorso reale: il numero di secondi cresce con il tempo di parete.
    const elapsed = loader.locator('.wait-elapsed');
    await expect(elapsed).toContainText('Tempo trascorso:');
    await expectElapsedGrows(elapsed);

    // La partita parte davvero: l'indicatore sparisce.
    await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
    await expect(loader).toHaveCount(0);
  });
}

test('P1A salto temporale: fase del job separata, ack Intervieni e SSE ricca convivono (1280px)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);

  let postCount = 0;
  let job1StartedAt = 0;
  let job2StartedAt = 0;
  let sseRequests = 0;

  const advanceResult = (simulationId, turn, periodStart, periodEnd) => ({
    type: 'world_advanced',
    simulationId,
    revision: turn + 1,
    newTurn: turn + 1,
    newDate: periodEnd,
    result: {
      simulationId,
      turn,
      narration: 'Il periodo passa senza crisi.',
      events: [],
      eventDetails: [],
      periodStart,
      periodEnd,
    },
  });

  await page.route(`**/api/games/${MOCK_GAME_ID}/intervene`, (route) =>
    json(route, { ok: true, intervened: true }));

  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    postCount += 1;
    if (postCount === 1) job1StartedAt = Date.now();
    else job2StartedAt = Date.now();
    return json(route, { jobId: `wait-advance-job-${postCount}`, status: 'queued' });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-advance-job-1`, (route) => {
    const elapsed = Date.now() - job1StartedAt;
    if (elapsed < 2_500) return json(route, { status: 'queued' });
    if (elapsed < 9_000) return json(route, { status: 'running' });
    return json(route, { status: 'completed' });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-advance-job-2`, (route) => {
    const elapsed = Date.now() - job2StartedAt;
    if (elapsed < 2_500) return json(route, { status: 'queued' });
    if (elapsed < 5_000) return json(route, { status: 'running' });
    return json(route, { status: 'completed' });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-advance-job-1/result`,
    (route) => json(route, advanceResult('wait-simulation-1', 1, '1951-01-01', '1951-02-01')));
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-advance-job-2/result`,
    (route) => json(route, advanceResult('wait-simulation-2', 2, '1951-02-01', '1951-03-01')));

  // SSE: il primo stream arriva a metà del primo job (narrazione ricca). Le
  // riconnessioni successive mandano subito un evento "in ritardo", così il
  // secondo job prova che una SSE vecchia non spegne la sua fase.
  await page.route(`**/api/games/${MOCK_GAME_ID}/events*`, async (route) => {
    sseRequests += 1;
    if (sseRequests === 1) {
      // La prima narrazione arriva 5 s dopo l'avvio del job, non 5 s dopo la
      // connessione: altrimenti può precedere il click su Intervieni e la
      // corsa rende non deterministico l'ack locale.
      while (!job1StartedAt) await sleep(50);
      await sleep(Math.max(0, 5_000 - (Date.now() - job1StartedAt)));
    } else {
      await sleep(300);
    }
    const body = [
      'event: connected',
      'data: {"ok":true}',
      '',
      'event: generating_narration',
      'data: {}',
      '',
      'event: ping',
      'data: {}',
      '',
    ].join('\n');
    return route.fulfill({ status: 200, contentType: 'text/event-stream', headers: { 'Cache-Control': 'no-cache' }, body });
  });

  await reachHud(page);
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();

  const banner = page.locator('.turn-progress-banner');
  const text = banner.locator('.turn-progress-text');
  const jobPhase = banner.locator('.turn-job-phase');
  await expect(banner).toBeVisible();
  await expect(banner).not.toContainText(/\d+\s*%/);

  // Lo stato del job vive in un elemento proprio, separato dal testo SSE.
  await expect(jobPhase).toContainText('In coda', { timeout: 4_000 });
  await expectElapsedGrows(banner.locator('.wait-elapsed'));

  // Ack locale di Intervieni: i poll successivi non possono cancellarlo.
  // Click reale: il banner sta sotto la HUD e non è coperto da altri overlay.
  await banner.locator('.btn-intervene').click();
  await expect(text).toContainText('Intervieni');
  await expect(jobPhase).toContainText('Simulazione in corso', { timeout: 8_000 });
  await expect(text).toContainText('Intervieni');

  // SSE ricca + fase del job convivono: la prima non sostituisce la seconda.
  await expect(text).toContainText('Generazione narrazione', { timeout: 15_000 });
  await expect(jobPhase).toContainText('Simulazione in corso');
  await sleep(2_500);
  await expect(text).toContainText('Generazione narrazione');
  await expect(jobPhase).toContainText('Simulazione in corso');

  await expect(banner).toHaveCount(0, { timeout: 20_000 });

  // Secondo job: una SSE in ritardo (riconnessione) non impedisce la sua fase.
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect(banner).toBeVisible();
  await expect(banner.locator('.turn-job-phase')).toContainText('In coda', { timeout: 3_000 });
  await expect(banner.locator('.turn-job-phase')).toContainText('Simulazione in corso', { timeout: 8_000 });
  await expect(banner).toHaveCount(0, { timeout: 20_000 });
});

test('P1A salto temporale 390: banner sotto la HUD, etichette intere e Intervieni cliccabile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);

  let jobStartedAt = 0;

  await page.route(`**/api/games/${MOCK_GAME_ID}/intervene`, (route) =>
    json(route, { ok: true, intervened: true }));

  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    jobStartedAt = Date.now();
    return json(route, { jobId: 'wait-layout-job', status: 'queued' });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-layout-job`, (route) => {
    const elapsed = Date.now() - jobStartedAt;
    if (elapsed < 4_000) return json(route, { status: 'queued' });
    if (elapsed < 9_000) return json(route, { status: 'running' });
    return json(route, { status: 'completed' });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-layout-job/result`, (route) =>
    json(route, {
      type: 'world_advanced',
      simulationId: 'wait-layout-simulation',
      revision: 2,
      newTurn: 2,
      newDate: '1951-02-01',
      result: {
        simulationId: 'wait-layout-simulation',
        turn: 1,
        narration: 'Il periodo passa senza crisi.',
        events: [],
        eventDetails: [],
        periodStart: '1951-01-01',
        periodEnd: '1951-02-01',
      },
    }));

  await reachHud(page);
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();

  const banner = page.locator('.turn-progress-banner');
  const text = banner.locator('.turn-progress-text');
  const jobPhase = banner.locator('.turn-job-phase');
  await expect(banner).toBeVisible();
  await expect(jobPhase).toContainText('In coda', { timeout: 4_000 });

  // Nessuna etichetta può essere tagliata: la prima tornata schiacciava le
  // etichette a 16–22px (scrollWidth 134/183) e il centro del banner finiva
  // sotto la HUD, rendendo «Intervieni» non cliccabile.
  const clipped = await banner.evaluate((el) => (
    ['.turn-progress-text', '.turn-job-phase', '.wait-elapsed'].flatMap((selector) => {
      const node = el.querySelector(selector);
      if (!node) return [];
      return node.scrollWidth > node.clientWidth + 1
        ? [`${selector}: ${node.clientWidth}/${node.scrollWidth}`]
        : [];
    })
  ));
  expect(clipped, `etichette tagliate: ${clipped.join(', ')}`).toEqual([]);

  const hudBox = await page.locator('.hud-bar').boundingBox();
  const bannerBox = await banner.boundingBox();
  expect(hudBox).not.toBeNull();
  expect(bannerBox).not.toBeNull();
  expect(bannerBox.y, 'il banner parte sotto la HUD').toBeGreaterThanOrEqual(hudBox.y + hudBox.height);
  expect(bannerBox.x).toBeGreaterThanOrEqual(0);
  expect(bannerBox.x + bannerBox.width).toBeLessThanOrEqual(390);

  // Hit test reale: il fondo del banner non intercetta più il puntatore, così
  // mappa e controlli sottostanti restano raggiungibili; Intervieni resta
  // l'unico elemento attivo del banner.
  const hit = await page.evaluate(() => {
    const banner = document.querySelector('.turn-progress-banner');
    const map = document.querySelector('.game-shell-map');
    const rect = banner.getBoundingClientRect();
    const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const button = banner.querySelector('.btn-intervene');
    const br = button.getBoundingClientRect();
    const onButton = document.elementFromPoint(br.x + br.width / 2, br.y + br.height / 2);
    return {
      bannerCenterInside: !!center && banner.contains(center),
      bannerCenterReachesMap: !!center && map.contains(center),
      bannerCenterTarget: center?.className || center?.tagName || 'null',
      buttonIsTarget: onButton === button,
      buttonTarget: onButton?.className || onButton?.tagName || 'null',
      pointerEvents: {
        banner: getComputedStyle(banner).pointerEvents,
        button: getComputedStyle(button).pointerEvents,
      },
    };
  });
  expect(hit.pointerEvents).toEqual({ banner: 'none', button: 'auto' });
  expect(hit.bannerCenterInside, `il fondo del banner intercetta ${hit.bannerCenterTarget}`).toBe(false);
  expect(hit.bannerCenterReachesMap, `il centro raggiunge ${hit.bannerCenterTarget}, non la mappa`).toBe(true);
  expect(hit.buttonIsTarget, `Intervieni coperto da ${hit.buttonTarget}`).toBe(true);

  // La navigazione in basso resta libera: il banner non la invade.
  const railBox = await page.locator('.game-shell-rail').boundingBox();
  if (railBox) {
    expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(railBox.y);
  }

  // Click reale (nessun dispatchEvent): il puntatore raggiunge il pulsante.
  await banner.locator('.btn-intervene').click();
  await expect(text).toContainText('Intervieni');
  await expect(jobPhase).toContainText('Simulazione in corso', { timeout: 8_000 });

  await expect(banner).toHaveCount(0, { timeout: 20_000 });
});

test('P1A salto temporale 1280 con scrivania aperta: banner sopra la mappa e Intervieni interamente raggiungibile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);

  await page.route(`**/api/games/${MOCK_GAME_ID}/intervene`, (route) =>
    json(route, { ok: true, intervened: true }));

  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs`, (route) => {
    if (route.request().method() !== 'POST') return json(route, {}, 404);
    return json(route, { jobId: 'wait-desk-job', status: 'queued' });
  });
  // Job tenuto in coda: nessuna attesa di tempo di parete, il test verifica
  // soltanto che la scrivania non copra banner e pulsante.
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/wait-desk-job`, (route) =>
    json(route, { status: 'queued' }));

  await reachHud(page);
  await page.locator('.rail-btn[aria-label="Nazione"]').click();
  await expect(page.locator('.game-shell.desk-open')).toBeVisible();
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();

  const banner = page.locator('.turn-progress-banner');
  await expect(banner).toBeVisible();
  await expect(banner.locator('.turn-job-phase')).toContainText('In coda', { timeout: 5_000 });

  const deskBox = await page.locator('.game-shell-desk').boundingBox();
  const bannerBox = await banner.boundingBox();
  const button = banner.locator('.btn-intervene');
  const buttonBox = await button.boundingBox();
  expect(deskBox).not.toBeNull();
  expect(bannerBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();

  // La scrivania ha z-index 20 e sta sopra la testata (10): il banner non deve
  // sconfinare nella sua colonna, altrimenti ne copre il pulsante.
  expect(bannerBox.x + bannerBox.width, 'il banner sconfina nella scrivania').toBeLessThanOrEqual(deskBox.x);
  expect(buttonBox.x + buttonBox.width, 'Intervieni finisce sotto la scrivania').toBeLessThanOrEqual(deskBox.x);

  // Il bordo destro reale di Intervieni appartiene al pulsante, non alla scrivania.
  const edgeHit = await page.evaluate(() => {
    const el = document.querySelector('.turn-progress-banner .btn-intervene');
    const rect = el.getBoundingClientRect();
    const target = document.elementFromPoint(rect.right - 4, rect.y + rect.height / 2);
    return { isButton: target === el, target: target?.className || target?.tagName || 'null' };
  });
  expect(edgeHit.isButton, `bordo destro coperto da ${edgeHit.target}`).toBe(true);

  // Click reale sul bordo destro: nessun dispatchEvent.
  await button.click({ position: { x: buttonBox.width - 6, y: buttonBox.height / 2 } });
  await expect(banner.locator('.turn-progress-text')).toContainText('Intervieni');
});

for (const width of [1280, 390]) {
  test(`P1A diplomazia e dialogo automatico mostrano l'attesa temporizzata (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);

    const participants = [
      { id: 'ALPHA', name: 'Alfa', role: 'player', color: '#ff0000' },
      { id: 'BETA', name: 'Beta', role: 'polity', color: '#0000ff' },
    ];
    const messages = [
      { id: 'm1', role: 'polity', senderName: 'Beta', gameDate: '1951-02-01', seq: 1,
        content: 'Accettiamo i transiti civili. Attendiamo una proposta sulle verifiche.' },
    ];
    let playerNotes = 0;
    let autoReplies = 0;
    let sendDelay = 0;
    let autoDelay = 0;
    const chat = {
      id: 'transiti', subject: 'Accordo sui transiti commerciali',
      polityId: 'BETA', polityName: 'Beta', polityColor: '#0000ff',
      participants, unread: 0, lastMessage: messages[0].content, lastMessageGameDate: '1951-02-01',
      lastMessageRole: 'polity',
    };

    await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      let result;
      if (request.method() === 'POST' && path.endsWith('/messages')) {
        if (sendDelay) await sleep(sendDelay);
        const body = request.postDataJSON() || {};
        const message = { id: `p${++playerNotes}`, role: 'player', content: body.content, gameDate: '1951-02-01', seq: messages.length + 1 };
        messages.push(message);
        const reply = { id: `r${playerNotes}`, role: 'polity', senderName: 'Beta', gameDate: '1951-02-01', seq: messages.length + 1,
          content: 'Le verifiche congiunte sono accettabili: concordiamo i controlli al valico.' };
        messages.push(reply);
        result = { message, reply, replies: [reply] };
      } else if (request.method() === 'POST' && path.endsWith('/auto')) {
        if (autoDelay) await sleep(autoDelay);
        const reply = { id: `a${++autoReplies}`, role: 'polity', senderName: 'Beta', gameDate: '1951-02-01', seq: messages.length + 1,
          content: 'Confermiamo la disponibilità: attendiamo la data del vertice.' };
        messages.push(reply);
        result = { replies: [reply] };
      } else if (path.endsWith('/read')) {
        result = { ok: true };
      } else if (path.endsWith('/messages')) {
        result = { messages };
      } else {
        result = { chats: [{ ...chat, lastMessage: messages[messages.length - 1].content, lastMessageRole: messages[messages.length - 1].role }] };
      }
      return json(route, result);
    });

    await page.goto('/');
    await page.locator('.landing-cta').click();
    await page.locator('.template-card').first().click();
    await page.locator('.country-list-item').first().click();
    await page.locator('.btn-play').click();
    await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
    await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
    await page.locator('.chat-item').first().click();
    await expect(page.locator('.chat-bubble')).toHaveCount(1);

    // Invio nota: attesa visibile con secondi reali che crescono.
    sendDelay = 6_000;
    const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
    await composer.fill('Riapriamo i transiti civili.');
    await page.getByRole('button', { name: 'Invia messaggio' }).click();
    const typing = page.locator('.chat-typing');
    await expect(typing).toContainText('La delegazione sta scrivendo');
    const sendElapsed = page.locator('.chat-wait .wait-elapsed');
    await expect(sendElapsed).toContainText('Tempo trascorso:');
    // Secondi numerici reali, non un testo qualsiasi cambiato.
    await expect.poll(() => elapsedSeconds(sendElapsed), { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    const beforeNavigation = await elapsedSeconds(sendElapsed);

    // Andare via e tornare sulla stessa chat non è una nuova operazione: il
    // timer deve riprendere dall'inizio reale, non ripartire da zero.
    await page.locator('.btn-chat-back').click();
    await expect(page.locator('.chat-item').first()).toBeVisible();
    await page.locator('.chat-item').first().click();
    await expect(typing).toContainText('La delegazione sta scrivendo');
    const afterReturn = await elapsedSeconds(page.locator('.chat-wait .wait-elapsed'));
    expect(afterReturn).toBeGreaterThanOrEqual(beforeNavigation);
    await expect(page.locator('.chat-bubble')).toHaveCount(3, { timeout: 20_000 });

    // Dialogo automatico: nuova operazione, tempo ripartito da zero e crescente.
    autoDelay = 4_000;
    await page.locator('.chat-thread-details summary').click();
    await page.locator('.btn-chat-auto').click();
    await expect(typing).toContainText('Le nazioni stanno dialogando');
    const autoElapsed = page.locator('.chat-wait .wait-elapsed');
    const autoStart = await elapsedSeconds(autoElapsed);
    expect(autoStart).toBeLessThan(beforeNavigation);
    await expectElapsedGrows(autoElapsed);
    await expect(page.locator('.chat-typing')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.chat-bubble')).toHaveCount(4);
    expect(await typing.count()).toBe(0);
  });
}

for (const width of [1280, 390]) {
  test(`P1A ministro del Tesoro: attesa visibile senza prosa, poi risposta (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);

    // Lo stream risponde 404 (fallback del client); il POST normale è lento.
    await page.route(/\/api\/games\/mock-game-1\/government\/minister\/tesoro$/, async (route) => {
      if (route.request().method() !== 'POST') return json(route, {}, 404);
      await sleep(4_000);
      return json(route, {
        seat: 'tesoro',
        reply: 'La copertura c’è, ma il margine è ridotto: decidete voi se questa opera ha priorità.',
      });
    });

    await reachHud(page);
    const office = await openGovernment(page);
    await office.locator('.government-roster-seat[data-seat="tesoro"]').click();
    const room = page.locator('.council-room');
    await expect(room).toBeVisible({ timeout: 10_000 });
    await expect(replies(page).first()).toBeVisible({ timeout: 15_000 });
    const before = await replies(page).count();

    await send(page, 'La cassa regge?');
    const stream = page.locator('.council-room-stream');
    await expect(stream).toBeVisible({ timeout: 10_000 });
    await expect(stream.locator('.advisor-typing')).toHaveAttribute('aria-label', 'Il ministro sta preparando il suo intervento');
    const elapsed = stream.locator('.wait-elapsed');
    await expect(elapsed).toContainText('Tempo trascorso:');
    await expectElapsedGrows(elapsed);
    await expect(stream).not.toContainText(/\d+\s*%/);

    await expect(replies(page)).toHaveCount(before + 1, { timeout: 20_000 });
    await expect(page.locator('.council-room-stream')).toHaveCount(0);
  });
}
