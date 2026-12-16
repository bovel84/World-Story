import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'it-IT' });

test('Cronaca del salto: azione secondaria leggibile sul foglio chiaro', async ({ page }) => {
  installMockApi(page);
  const event = {
    id: 'evt-jan', checkpointId: 'cp-jan', date: '2000-01-08',
    headline: 'Un vertice a Roma', detail: 'Le delegazioni si incontrano.', source: 'world',
  };
  const paused = {
    simulationId: 'run-jan', eventId: event.id, checkpointId: event.checkpointId,
    remaining: 1, destination: '2000-01-09', date: event.date, turn: 1, revision: 1,
  };
  await page.route(`**/api/games/${MOCK_GAME_ID}`, route => route.fulfill({ json: {
    ...MOCK_GAME, currentDate: event.date, pausedSimulation: paused,
  } }));
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulations/run-jan`, route => route.fulfill({ json: {
    run: { id: 'run-jan', status: 'paused', checkpoint_date: event.date, target_date: paused.destination },
    awaitingNext: paused, events: [event], actionOutcomes: [], ongoingProcesses: [],
  } }));
  await reachHud(page);

  const skip = page.getByRole('button', { name: /Salta al/ });
  await expect(skip).toBeVisible();
  for (const text of [skip, skip.locator('small')]) {
    const ratio = await text.evaluate(el => {
      const channels = value => value.match(/[\d.]+/g).map(Number);
      const luminance = ([r, g, b]) => [r,g,b].reduce((sum, channel, i) => {
        const c = channel / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
      let surface = el;
      while (surface && channels(getComputedStyle(surface).backgroundColor)[3] === 0) surface = surface.parentElement;
      const style = getComputedStyle(el);
      const a = luminance(channels(style.webkitTextFillColor || style.color));
      const b = luminance(channels(getComputedStyle(surface).backgroundColor));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    expect.soft(ratio).toBeGreaterThanOrEqual(4.5);
  }
  await expect(page.getByRole('heading', { name: 'Cronaca del salto' })).toHaveCSS('font-family', /(?:^|,\s*)serif$/);
});

test('Nazione: il corpo scorre sotto le schede senza essere coperto', async ({ page }) => {
  installMockApi(page);
  await reachHud(page);
  await page.getByRole('button', { name: 'Nazione', exact: true }).click();
  const tabs = page.getByRole('navigation', { name: 'Sezioni del dossier' });
  await page.getByText('Approfondimenti: quadro', { exact: false }).click();
  const tabsBefore = await tabs.boundingBox();
  const body = page.locator('.nation-dock-body');
  const scrolled = await body.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  expect(scrolled).toBeGreaterThan(0);
  expect((await body.boundingBox()).y).toBeGreaterThanOrEqual(tabsBefore.y + tabsBefore.height);
  expect((await tabs.boundingBox()).y).toBeCloseTo(tabsBefore.y, 0);
  const relations = body.locator('.diplomacy-panel');
  await expect(relations).toBeInViewport();
});
