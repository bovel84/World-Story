/**
 * Prova del 13/12 — punto 5: meno click obbligatori nell'avanzamento.
 * Un mese con più eventi chiedeva un «Evento successivo» per ciascuno. Il
 * lettore offre «Salta al …»: un solo click autorizza i checkpoint rimanenti
 * uno per uno (stessa POST canonica `/next`, nessuna scorciatoia server), gli
 * eventi restano nelle Notizie e il lettore si chiude alla destinazione.
 * Solo HTTP mockato; store, HUD e lettore sono quelli veri.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
test.use({ timezoneId: 'Europe/Rome', locale: 'it-IT' });

const EVENTS = [
  { id: 'evt-1', checkpointId: 'cp-1', date: '1951-01-08', headline: 'Primo dispaccio del mese', detail: 'Dettaglio uno.', source: 'world' },
  { id: 'evt-2', checkpointId: 'cp-2', date: '1951-01-18', headline: 'Secondo dispaccio del mese', detail: 'Dettaglio due.', source: 'world' },
  { id: 'evt-3', checkpointId: 'cp-3', date: '1951-01-27', headline: 'Terzo dispaccio del mese', detail: 'Dettaglio tre.', source: 'world' },
];

function installMultiEventRun(page) {
  const state = { index: 0, nextPosts: 0, completed: false };
  const awaiting = () => ({
    simulationId: 'run-m', remaining: EVENTS.length - 1 - state.index, destination: '1 febbraio 1951',
    date: EVENTS[state.index].date, turn: 1, eventId: EVENTS[state.index].id,
    checkpointId: EVENTS[state.index].checkpointId, revision: 2 + state.index, incomplete: false,
  });
  page.route(`**/api/games/${MOCK_GAME_ID}`, route => json(route, {
    ...MOCK_GAME, currentTurn: state.completed ? 2 : 1,
    currentDate: state.completed ? '1951-02-01' : EVENTS[state.index].date,
    ...(state.completed ? {} : { pausedSimulation: awaiting() }),
  }));
  page.route(`**/api/games/${MOCK_GAME_ID}/events*`, route => route.fulfill({
    status: 200, contentType: 'text/event-stream', body: 'event: connected\ndata: {"ok":true}\n\n',
  }));
  page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, route => {
    const request = route.request();
    if (request.method() === 'POST' && request.url().endsWith('/next')) {
      state.nextPosts += 1;
      if (state.index < EVENTS.length - 1) {
        state.index += 1;
        const event = EVENTS[state.index];
        return json(route, { type: 'awaiting_next', ...awaiting(), event, newDate: event.date, newTurn: 1, changedRegions: [] });
      }
      state.completed = true;
      return json(route, {
        type: 'run_completed', simulationId: 'run-m', actions: [], newDate: '1951-02-01', newTurn: 2,
        result: { simulationId: 'run-m', turn: 1, narration: 'Il mese si chiude.', events: [], eventDetails: [], periodStart: '1951-01-01', periodEnd: '1951-02-01' },
      });
    }
    if (request.method() === 'POST') return json(route, { intervened: false });
    return json(route, {
      run: { id: 'run-m', status: state.completed ? 'completed' : 'paused', checkpoint_date: EVENTS[state.index].date, target_date: '1951-02-01' },
      awaitingNext: state.completed ? null : awaiting(),
      events: EVENTS.slice(0, state.index + 1), actionOutcomes: [], ongoingProcesses: [],
    });
  });
  return state;
}

for (const width of [390, 1280]) {
  test(`un click sul lettore porta alla fine del mese senza saltare checkpoint (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installMockApi(page);
    const state = installMultiEventRun(page);
    await reachHud(page);
    const reader = page.locator('.simulation-event-reader');
    await expect(reader).toBeVisible({ timeout: 15_000 });
    const skip = reader.getByRole('button', { name: /^Salta al 1 febbraio 1951/ });
    await expect(skip).toBeVisible();
    const box = await skip.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    await skip.click();
    await expect(reader).toHaveCount(0, { timeout: 15_000 });
    expect(state.nextPosts, 'ogni checkpoint resta autorizzato dalla POST canonica').toBe(EVENTS.length);
    await expect(page.locator('.hud-date-long')).toHaveText('1 febbraio 1951');
  });
}

test('all’ultimo evento non c’è nulla da saltare: resta solo «Procedi fino al…»', async ({ page }) => {
  await installMockApi(page);
  const state = installMultiEventRun(page);
  state.index = EVENTS.length - 1;
  await reachHud(page);
  const reader = page.locator('.simulation-event-reader');
  await expect(reader).toBeVisible({ timeout: 15_000 });
  await expect(reader.getByRole('button', { name: /^Salta al/ })).toHaveCount(0);
  await expect(reader.locator('.btn-continue-next')).toHaveText('Procedi fino al 1 febbraio 1951');
});
