/**
 * A4 — Cronaca: badge dell'articolo, finestra recente e stesso salvataggio
 * ======================================================================
 * Tre difetti riprodotti con la UI vera e API mockate (nessun backend, nessun
 * provider, nessuna rete esterna):
 *
 *  1. il badge categoria dentro l'articolo aperto era scuro su scuro: una
 *     regola generica dei metadati (`index.css`) colorava anche lo `span` del
 *     badge. Qui si leggono i colori **calcolati** da Chrome (`color`,
 *     `-webkit-text-fill-color`, sfondo) per riga e articolo, a 390 e 1280.
 *  2. il poll della cronaca chiedeva i primi 50 turni (`after=0`) e la pagina
 *     recente poteva cancellare voci già confermate e fuori pagina. Qui la
 *     richiesta parte dal turno canonico e una voce sparita dal poll resta.
 *  3. caricare lo stesso salvataggio azzerava il feed con `setFeedItems([])`:
 *     il reset non spegneva annunci/idratazione e una GET in volo poteva
 *     ripubblicare la cronaca vecchia. Qui si carica davvero lo stesso game e
 *     si libera una risposta vecchia dopo il load.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const ECONOMY = {
  id: 'a4-economy',
  date: '2000-01-11',
  headline: 'Bilancio 2000 in disavanzo',
  detail: 'Le truppe restano al fronte e la guerra assorbe nuove spese.',
  source: 'world',
};
const WAR = {
  id: 'a4-war',
  date: '2000-01-27',
  headline: 'Battaglia di Kursk',
  detail: 'Il bilancio delle vittime è pesante: 20.000 caduti sul fronte.',
  source: 'world',
};

async function reachHud(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
}

async function openDispatches(page) {
  await page.locator('.rail-btn[aria-label="Notizie"]').click();
  await expect(page.locator('.world-news-panel')).toBeVisible({ timeout: 10_000 });
}

/** Colori calcolati di riga e articolo per lo stesso dispaccio. */
async function badgeProbe(page, rowText) {
  return page.evaluate((needle) => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value || '');
      if (!match) return null;
      return match[1].split(',').slice(0, 3).map(part => Number(part.trim()));
    };
    const lin = (channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (rgb) => (rgb
      ? 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
      : 0);
    const ratio = (fg, bg) => {
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const read = (el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        text: (el.textContent || '').trim(),
        className: el.className,
        color: parse(style.color),
        fill: parse(style.webkitTextFillColor),
        background: parse(style.backgroundColor),
      };
    };
    const rows = [...document.querySelectorAll('.world-news-panel .event-feed-item')];
    const row = rows.find(el => (el.textContent || '').includes(needle));
    const rowBadge = read(row?.querySelector('.feed-item-badge'));
    const articleBadge = read(document.querySelector('.newspaper-article-meta .feed-item-badge'));
    const article = document.querySelector('.newspaper-article');
    const articleStyle = article ? getComputedStyle(article) : null;
    return {
      rowBadge,
      articleBadge,
      rowBackground: row ? getComputedStyle(row).backgroundColor : null,
      articleBackground: articleStyle ? articleStyle.backgroundColor : null,
      rowContrast: rowBadge && rowBadge.fill && rowBadge.background
        ? ratio(rowBadge.fill, rowBadge.background) : 0,
      articleContrast: articleBadge && articleBadge.fill && articleBadge.background
        ? ratio(articleBadge.fill, articleBadge.background) : 0,
    };
  }, rowText);
}

for (const vp of VIEWPORTS) {
  test(`A4 — badge di riga e articolo leggibili a ${vp.width}×${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page);
    await page.route(`**/api/games/*/timeline*`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        timeline: [{ turn: 1, date: '2000-01-27', narration: 'La cronaca del periodo.', events: [ECONOMY, WAR] }],
        currentDate: '2000-01-27',
        hasMore: false,
        nextAfter: 0,
      }),
    }));

    await reachHud(page);
    await openDispatches(page);

    for (const example of [
      { rowText: ECONOMY.headline, category: 'cat-economy', label: 'Economia' },
      { rowText: WAR.headline, category: 'cat-war', label: 'Scontri' },
    ]) {
      const row = page.locator('.event-feed-item', { hasText: example.rowText });
      await expect(row).toHaveCount(1);
      await row.click();
      await expect(page.locator('.newspaper-article')).toBeVisible();
      await expect(page.locator('#article-headline')).toContainText(example.rowText);

      const probe = await badgeProbe(page, example.rowText);
      // La riga e l'articolo classificano la stessa evidenza.
      expect(probe.rowBadge.text).toBe(example.label);
      expect(probe.articleBadge.text).toBe(probe.rowBadge.text);
      expect(probe.rowBadge.className).toContain(example.category);
      expect(probe.articleBadge.className).toContain(example.category);

      // Chrome applica `-webkit-text-fill-color`: non basta il `color`.
      expect(probe.articleBadge.fill, `fill articolo ${example.label}`).not.toBeNull();
      expect(probe.articleBadge.fill).toEqual(probe.articleBadge.color);
      expect(probe.articleContrast, `contrasto articolo ${example.label}`).toBeGreaterThanOrEqual(4.5);
      expect(probe.rowContrast, `contrasto riga ${example.label}`).toBeGreaterThanOrEqual(4.5);
      // Sfondi davvero dipinti (nessun badge trasparente sul fondo della carta).
      expect(probe.articleBadge.background).not.toBeNull();
      expect(probe.articleBadge.background).not.toEqual(probe.articleBadge.fill);
      expect(probe.rowBackground).not.toBeNull();
      expect(probe.articleBackground).not.toBeNull();

      await page.locator('.newspaper-article-close').click();
      await expect(page.locator('.newspaper-article')).toHaveCount(0);
    }
  });
}

/** Una pagina della cronaca con un evento per turno. */
function timelinePage(turns, prefix) {
  return {
    timeline: turns.map((turn) => ({
      turn,
      date: '2000-03-01',
      narration: `Narrazione del turno ${turn}.`,
      events: [{
        id: `${prefix}-${turn}`,
        date: '2000-03-01',
        headline: `Cronaca numero ${turn}`,
        detail: `Corpo del turno ${turn}.`,
        source: 'world',
      }],
    })),
    currentDate: '2000-03-01',
    hasMore: false,
    nextAfter: turns.at(-1) ?? 0,
  };
}

test('A4 — il poll parte dalla finestra recente e non cancella una conferma fuori pagina', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  installMockApi(page);
  await page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ...MOCK_GAME, currentTurn: 60 }),
  }));

  const calls = [];
  let polls = 0;
  await page.route(`**/api/games/${MOCK_GAME_ID}/timeline*`, (route) => {
    const url = new URL(route.request().url());
    const after = Number(url.searchParams.get('after') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 50);
    calls.push({ after, limit });
    polls += 1;
    // Primo poll: la finestra recente (turni 11–60). Secondo poll: la pagina
    // non contiene più il turno 11 ma porta una conferma nuova.
    const body = polls === 1
      ? timelinePage(Array.from({ length: 50 }, (_, index) => 11 + index), 'a4-turn')
      : {
        ...timelinePage([], 'a4-empty'),
        timeline: [{
          turn: 61,
          date: '2000-03-02',
          narration: 'Conferma del turno successivo.',
          events: [{
            id: 'a4-new-confirmation',
            date: '2000-03-02',
            headline: 'Conferma del turno successivo',
            detail: 'La voce nuova resta da leggere.',
            source: 'world',
          }],
        }],
        currentDate: '2000-03-02',
        nextAfter: 61,
      };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await reachHud(page);
  await openDispatches(page);

  // La cronaca non parte dai primi 50 turni: usa il turno canonico (60).
  await expect.poll(() => calls.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  expect(calls[0]).toEqual({ after: 10, limit: 50 });
  await expect(page.locator('.event-feed-item', { hasText: 'Cronaca numero 11' })).toHaveCount(1);
  await expect(page.locator('.event-feed-item', { hasText: 'Cronaca numero 60' })).toHaveCount(1);

  // Il poll successivo (15 s) non contiene più il turno 11.
  await expect.poll(() => calls.length, { timeout: 35_000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('.event-feed-item', { hasText: 'Conferma del turno successivo' })).toHaveCount(1);
  await expect(page.locator('.event-feed-item', { hasText: 'Cronaca numero 11' })).toHaveCount(1);
  await expect(page.locator('.event-feed-item', { hasText: 'Cronaca numero 60' })).toHaveCount(1);
  // La conferma arrivata dal poll è davvero nuova, non marcata letta in silenzio.
  await expect(page.locator('.hud-dispatch-count')).toHaveText('1');
  await expect(page.locator('.event-feed-unread-count')).toHaveText('1 dispaccio da leggere');
});

test('A4 — lo stesso salvataggio azzera e ricarica la cronaca, la GET vecchia non ritorna', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  installMockApi(page);

  let loaded = false;
  await page.route(`**/api/games/${MOCK_GAME_ID}`, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ...MOCK_GAME,
      currentTurn: loaded ? 58 : 60,
      currentDate: loaded ? '2000-02-20' : '2000-03-01',
      worldRevision: loaded ? 2 : 1,
    }),
  }));

  const stalePage = {
    timeline: [{
      turn: 60,
      date: '2000-03-01',
      narration: 'La cronaca scartata.',
      events: [{
        id: 'a4-stale', date: '2000-03-01', headline: 'Voce fuori dallo snapshot',
        detail: 'Non deve sopravvivere al caricamento.', source: 'world',
      }],
    }],
    currentDate: '2000-03-01',
    hasMore: false,
    nextAfter: 60,
  };
  const restoredPage = {
    timeline: [{
      turn: 58,
      date: '2000-02-20',
      narration: 'La cronaca ripristinata.',
      events: [{
        id: 'a4-restored', date: '2000-02-20', headline: 'La cronaca ripristinata',
        detail: 'Questa è la fotografia del salvataggio.', source: 'world',
      }],
    }],
    currentDate: '2000-02-20',
    hasMore: false,
    nextAfter: 58,
  };

  let releaseStale;
  const staleGate = new Promise((resolve) => { releaseStale = resolve; });
  let heldStale = false;
  const calls = [];
  await page.route(`**/api/games/${MOCK_GAME_ID}/timeline*`, async (route) => {
    const url = new URL(route.request().url());
    const after = Number(url.searchParams.get('after') ?? 0);
    calls.push(after);
    // La prima GET della cronaca resta in volo oltre il caricamento.
    if (!heldStale && after === 10) {
      heldStale = true;
      await staleGate;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stalePage) });
    }
    // Il load legge la sua pagina piena e il reset rilegge la finestra recente.
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(restoredPage) });
  });

  const saveRow = {
    id: 'a4-save', game_id: MOCK_GAME_ID, name: 'Partita A4', current_turn: 58,
    current_date: '2000-02-20', saved_at: '2000-02-20T10:00:00.000Z',
  };
  await page.route('**/api/saves', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ saves: [saveRow] }),
  }));
  await page.route('**/api/saves/a4-save/load', (route) => {
    loaded = true;
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ game_id: MOCK_GAME_ID, currentTurn: 58, currentDate: '2000-02-20' }),
    });
  });

  await reachHud(page);
  await expect.poll(() => heldStale, { timeout: 10_000 }).toBe(true);

  // Carica davvero lo stesso salvataggio dalla barra di gioco.
  await page.getByRole('button', { name: 'Salva, carica e impostazioni' }).click();
  await page.getByRole('menuitem', { name: 'Carica' }).click();
  await expect(page.getByRole('dialog', { name: 'Carica un salvataggio' })).toBeVisible();
  await page.locator('.save-picker-item').first().click();
  await expect(page.getByRole('dialog', { name: 'Caricare il salvataggio?' })).toBeVisible();
  // Il load rilegge la cronaca del turno ripristinato (58 − 50 = after 8).
  const restoredReload = page.waitForResponse((response) => {
    if (!response.url().includes('/timeline')) return false;
    try {
      return new URL(response.url()).searchParams.get('after') === '8';
    } catch {
      return false;
    }
  }, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Carica', exact: true }).click();
  await restoredReload;

  // La GET avviata prima del load arriva ora: non deve ripubblicare la cronaca.
  releaseStale();
  await page.waitForTimeout(600);

  await openDispatches(page);
  await expect(page.locator('.event-feed-item', { hasText: 'La cronaca ripristinata' })).toHaveCount(1);
  await expect(page.locator('.world-news-panel')).not.toContainText('Voce fuori dallo snapshot');
  // Dopo il load l'archivio ripristinato è letto: niente bollettino o pallini
  // ereditati dalla sessione precedente.
  await expect(page.locator('.event-feed-unread-count')).toHaveText('Tutti i dispacci letti');
  await expect(page.locator('.feed-item-new')).toHaveCount(0);
  await expect(page.locator('.news-flash')).toHaveCount(0);
  await expect(page.locator('.hud-dispatch-count')).toHaveCount(0);
  // La rilettura dopo il load è partita dalla finestra del turno ripristinato.
  expect(calls).toContain(0);
  expect(calls).toContain(8);
});
