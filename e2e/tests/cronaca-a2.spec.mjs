/**
 * A2 — Cronaca Italia 2000, 390 e 1280
 * ====================================
 * Riproduce l'archivio composito della spec (11/18/24/27/31 gennaio) e
 * difende la correzione nel read model/UI:
 *
 *  - la stessa notizia (stesso ID ripetuto, copia con ID diverso e punteggiatura
 *    diversa, anteprima live «Evento N:» + conferma) è UNA riga;
 *  - le varianti realmente distinte dello stesso titolo restano leggibili con
 *    data e corpo propri; mesi diversi non si fondono;
 *  - titolo completo (niente ellissi), riga metadati con data GG/MM/AAAA e
 *    badge categoria; il bilancio resta Economia, gli scontri restano Scontri;
 *  - contrasto reale di titolo, data e badge nel tema chiaro; focus visibile;
 *  - contatore pannello, HUD e rail sono lo stesso numero; a zero niente badge
 *    né pallino;
 *  - un poll che porta un evento confermato nuovo lo mostra da leggere (niente
 *    marcatura silenziosa), non riavvolge le letture già fatte e non duplica
 *    l'evento né le sue copie; aprirlo lo marca letto ovunque.
 *
 * Mock controllato: nessun backend, nessun provider, nessuna rete esterna.
 * Porta univoca via `E2E_PORT` (5481) — vedi il comando nel report.
 */
import { test, expect } from 'playwright/test';
import { installMockApi } from '../mock-api.mjs';

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const LONG_TITLE =
  'Il governo presenta in Parlamento un piano straordinario per le infrastrutture del Mezzogiorno e per la ricostruzione dei collegamenti ferroviari';

const HEADLINE = 'Bilancio 2000 in disavanzo';
const NEW_HEADLINE = 'Nuovo scontro al confine orientale';

const JANUARY = [
  { id: 'it-budget-11', date: '2000-01-11', headline: HEADLINE, detail: 'Le truppe restano al fronte e la guerra assorbe nuove spese.', source: 'world' },
  // Stesso ID ripetuto: il replay non crea una seconda riga.
  { id: 'it-budget-11', date: '2000-01-11', headline: HEADLINE, detail: 'Le truppe restano al fronte e la guerra assorbe nuove spese.', source: 'world' },
  // Copia equivalente con ID e punteggiatura diversi.
  { id: 'it-budget-11-copy', date: '2000-01-11', headline: 'BILANCIO 2000 IN DISAVANZO!', detail: '  le truppe restano al fronte e la guerra assorbe nuove spese ', source: 'world' },
  // Variante distinta: stesso titolo/mese, corpo e data diversi.
  { id: 'it-budget-18', date: '2000-01-18', headline: HEADLINE, detail: 'Il Tesoro copre il disavanzo con nuove entrate straordinarie.', source: 'world' },
  { id: 'it-long', date: '2000-01-24', headline: LONG_TITLE, detail: 'Il piano prevede cantieri, appalti e tempi certi per le opere.', source: 'world' },
  { id: 'it-kursk', date: '2000-01-27', headline: 'Battaglia di Kursk', detail: 'Il bilancio delle vittime è pesante: 20.000 caduti sul fronte.', source: 'world' },
];

const FEBRUARY = [
  { id: 'it-budget-feb', date: '2000-02-01', headline: HEADLINE, detail: 'Il Tesoro chiude febbraio in pareggio.', source: 'world' },
];

// «31 gennaio»: arriva dopo il primo caricamento, in un poll. Lo stesso titolo
// porta due edizioni distinte ancora da leggere (più le copie equivalenti della
// prima): il contatore deve contare le varianti, non le copie né i gruppi.
const LATE = [
  { id: 'it-late-new', date: '2000-01-31', headline: NEW_HEADLINE, detail: 'Le truppe si attestano sul confine; nessun caduto accertato.', source: 'world' },
  { id: 'it-late-new', date: '2000-01-31', headline: NEW_HEADLINE, detail: 'Le truppe si attestano sul confine; nessun caduto accertato.', source: 'world' },
  { id: 'it-late-copy', date: '2000-01-31', headline: 'NUOVO SCONTRO AL CONFINE ORIENTALE!', detail: ' le truppe si attestano sul confine; nessun caduto accertato ', source: 'world' },
  { id: 'it-late-variant', date: '2000-01-31', headline: NEW_HEADLINE, detail: 'Un secondo rapporto dal fronte: i reparti restano in posizione.', source: 'world' },
];

const timelineV1 = {
  timeline: [
    { turn: 1, date: '2000-01-24', narration: 'La cronaca del periodo.', events: JANUARY },
    { turn: 2, date: '2000-02-01', narration: 'Febbraio si apre con i conti.', events: FEBRUARY },
  ],
  currentDate: '2000-02-01',
  hasMore: false,
  nextAfter: 0,
};

const timelineV2 = {
  timeline: [
    ...timelineV1.timeline,
    { turn: 3, date: '2000-01-31', narration: 'Un nuovo dispaccio confermato.', events: LATE },
  ],
  currentDate: '2000-01-31',
  hasMore: false,
  nextAfter: 0,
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

/** Rapporto WCAG calcolato sui colori **renderizzati** (non sul foglio). */
async function renderedContrast(page) {
  return page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value || '');
      if (!match) return null;
      return match[1].split(',').slice(0, 3).map(part => Number(part.trim()));
    };
    const lin = (channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
    const ratio = (fg, bg) => {
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const read = (selector, property) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      return parse(getComputedStyle(el)[property]);
    };
    const card = read('.world-news-panel .event-feed-item', 'backgroundColor');
    const title = read('.world-news-panel .event-feed-item .feed-item-text', 'color');
    const date = read('.world-news-panel .event-feed-item .feed-item-date', 'color');
    const badge = document.querySelector('.world-news-panel .event-feed-item .feed-item-badge.cat-economy');
    const badgeStyle = badge ? getComputedStyle(badge) : null;
    return {
      title: card && title ? ratio(title, card) : 0,
      date: card && date ? ratio(date, card) : 0,
      badge: badgeStyle ? ratio(parse(badgeStyle.color), parse(badgeStyle.backgroundColor)) : 0,
    };
  });
}

async function focusFirstDispatchWithKeyboard(page) {
  for (let attempt = 0; attempt < 140; attempt += 1) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || !el.classList || !el.classList.contains('event-feed-item')) return null;
      const style = getComputedStyle(el);
      return {
        focusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
      };
    });
    if (state) return state;
  }
  return null;
}

for (const vp of VIEWPORTS) {
  test(`Cronaca leggibile e coerente a ${vp.width}×${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page);

    // Il mock serve l'archivio della spec; passando a `v2` il poll successivo
    // porta un evento confermato nuovo. Il test decide quando (nessuna corsa).
    let payload = timelineV1;
    await page.route(`**/api/games/*/timeline*`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) }));

    await reachHud(page);

    // Primo caricamento: l'archivio storico è letto (compromesso dichiarato).
    await expect(page.locator('.rail-btn[aria-label="Notizie"] .rail-badge')).toHaveCount(0);
    await expect(page.locator('.hud-dispatch-count')).toHaveCount(0);

    await openDispatches(page);
    const rows = page.locator('.event-feed-item');
    await expect(rows).toHaveCount(3, { timeout: 15_000 });
    // Bilancio gennaio (2 edizioni), titolo lungo, Kursk, bilancio febbraio.
    await expect(page.locator('.event-feed-group')).toHaveCount(4);
    await expect(page.locator('.event-feed-group-heading')).toHaveCount(1);
    await expect(page.locator('.event-feed-group-heading')).toContainText('2 edizioni · tutte lette');

    // Stesso ID ripetuto, copia con ID diverso e variante distinta: due righe
    // di variante nel gruppo di gennaio, non tre copie. Ogni edizione ha la
    // propria data e il proprio badge.
    const budgetVariants = page.locator('.event-feed-variant');
    await expect(budgetVariants).toHaveCount(2);
    await expect(budgetVariants.locator('.feed-item-variant-date').first()).toHaveText('11/01/2000');
    await expect(budgetVariants.locator('.feed-item-variant-date').nth(1)).toHaveText('18/01/2000');
    await expect(budgetVariants.locator('.feed-item-badge').first()).toHaveText('Economia');
    await expect(budgetVariants.locator('.feed-item-variant-text').nth(1))
      .toContainText('Il Tesoro copre il disavanzo con nuove entrate straordinarie.');

    // La riga che si apre e i suoi metadati sono lo stesso evento: l'edizione
    // dell'11 gennaio, non la data massima del gruppo (18).
    await budgetVariants.first().click();
    await expect(page.locator('.newspaper-article')).toBeVisible();
    await expect(page.locator('.newspaper-article-meta')).toContainText('11/01/2000');
    await expect(page.locator('.newspaper-article-why')).toContainText('Le truppe restano al fronte');
    await expect(page.locator('.newspaper-article-why')).not.toContainText('Il Tesoro copre il disavanzo');
    await page.locator('.newspaper-article-close').click();

    // Titolo completo: nessun troncamento, nessuna ellissi, nessun overflow.
    const longRow = rows.filter({ hasText: LONG_TITLE });
    await expect(longRow).toHaveCount(1);
    await expect(longRow.locator('.feed-item-text')).toHaveText(LONG_TITLE);
    expect(await page.locator('.world-news-panel').innerHTML()).not.toContain('…');
    const overflow = await longRow.locator('.feed-item-text').evaluate(el => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Riga metadati: data completa + badge, mai sovrapposti.
    const firstMeta = budgetVariants.first().locator('.feed-item-variant-meta');
    await expect(firstMeta.locator('.feed-item-variant-date')).toHaveText('11/01/2000');
    await expect(firstMeta.locator('.feed-item-badge')).toHaveText('Economia');
    const overlap = await firstMeta.evaluate(el => {
      const date = el.querySelector('.feed-item-variant-date').getBoundingClientRect();
      const badge = el.querySelector('.feed-item-badge').getBoundingClientRect();
      return !(date.right <= badge.left || badge.right <= date.left || date.bottom <= badge.top || badge.bottom <= date.top);
    });
    expect(overlap).toBe(false);
    await expect(rows.filter({ hasText: 'Battaglia di Kursk' }).locator('.feed-item-badge')).toHaveText('Scontri');
    // Un altro mese resta un gruppo separato.
    await expect(rows.filter({ hasText: HEADLINE }).locator('.feed-item-date')).toHaveText('01/02/2000');

    // A zero: un solo stato «letti», nessun pallino, nessun «NUOVO», nessuna azione.
    await expect(page.locator('.event-feed-unread-count')).toHaveText('Tutti i dispacci letti');
    await expect(page.locator('.event-feed-unread-dot')).toHaveCount(0);
    await expect(page.locator('.feed-item-new')).toHaveCount(0);
    await expect(page.locator('.event-feed-mark-all')).toHaveCount(0);

    // Contrasto reale del tema chiaro.
    const contrast = await renderedContrast(page);
    expect(contrast.title, 'titolo').toBeGreaterThanOrEqual(4.5);
    expect(contrast.date, 'data').toBeGreaterThanOrEqual(4.5);
    expect(contrast.badge, 'badge categoria').toBeGreaterThanOrEqual(4.5);

    // Focus visibile da tastiera.
    const focus = await focusFirstDispatchWithKeyboard(page);
    expect(focus, 'un dispaccio raggiungibile con Tab').not.toBeNull();
    expect(focus.focusVisible).toBe(true);
    expect(focus.outlineStyle).toBe('solid');
    expect(focus.outlineWidth).not.toBe('0px');
    expect(focus.outlineColor).not.toBe('rgba(0, 0, 0, 0)');

    // Il poll successivo porta un evento confermato nuovo con due edizioni
    // distinte (e copie equivalenti della prima).
    payload = timelineV2;
    const lateHeading = page.locator('.event-feed-group-heading', { hasText: NEW_HEADLINE });
    await expect(lateHeading).toHaveCount(1, { timeout: 35_000 });
    await expect(page.locator('.event-feed-group')).toHaveCount(5);
    await expect(rows).toHaveCount(3);
    await expect(page.locator('.event-feed-variant')).toHaveCount(4);
    // Due varianti da leggere, non tre copie né un solo gruppo.
    await expect(page.locator('.event-feed-unread-count')).toHaveText('2 dispacci da leggere');
    await expect(page.locator('.event-feed-unread-dot')).toHaveCount(1);
    await expect(page.locator('.feed-item-new')).toHaveCount(2);
    await expect(page.locator('.event-feed-variant.unread')).toHaveCount(2);
    // L'intestazione aggregata non porta un «NUOVO» proprio.
    await expect(lateHeading.locator('.feed-item-new')).toHaveCount(0);
    await expect(lateHeading).toContainText('2 edizioni · 2 da leggere');
    // Nessun riavvolgimento: il gruppo di gennaio già letto resta letto.
    await expect(page.locator('.event-feed-item.unread')).toHaveCount(0);
    // HUD e pannello dicono lo stesso numero.
    await expect(page.locator('.hud-dispatch-count')).toHaveText('2');

    // Chiuso il pannello, il rail mostra lo stesso conteggio.
    await page.locator('.news-feed-wrap .desk-close-x').click();
    await expect(page.locator('.world-news-panel')).toHaveCount(0);
    await expect(page.locator('.rail-btn[aria-label="Notizie"] .rail-badge')).toHaveText('2');

    // Aprire una sola edizione marca lette le sue copie equivalenti, non l'altra.
    await openDispatches(page);
    const firstLate = page.locator('.event-feed-variant', { hasText: 'Le truppe si attestano sul confine' });
    const secondLate = page.locator('.event-feed-variant', { hasText: 'Un secondo rapporto dal fronte' });
    await expect(firstLate).toHaveCount(1);
    await expect(secondLate).toHaveCount(1);
    await firstLate.click();
    await expect(page.locator('.newspaper-article')).toBeVisible();
    await expect(page.locator('#article-headline')).toContainText(NEW_HEADLINE);
    await expect(page.locator('.newspaper-article-meta .feed-item-badge')).toHaveText('Scontri');
    await expect(page.locator('.newspaper-article-meta')).toContainText('31/01/2000');
    await expect(page.locator('.newspaper-article-why')).toContainText('Le truppe si attestano sul confine');
    await expect(page.locator('.event-feed-unread-count')).toHaveText('1 dispaccio da leggere');
    await expect(page.locator('.feed-item-new')).toHaveCount(1);
    await expect(secondLate).toHaveClass(/unread/);
    await expect(page.locator('.hud-dispatch-count')).toHaveText('1');
    await page.locator('.newspaper-article-close').click();

    // La seconda edizione resta raggiungibile e si apre con la sua data.
    await secondLate.click();
    await expect(page.locator('.newspaper-article-why')).toContainText('Un secondo rapporto dal fronte');
    await expect(page.locator('.event-feed-unread-count')).toHaveText('Tutti i dispacci letti');
    await expect(page.locator('.hud-dispatch-count')).toHaveCount(0);
    await page.locator('.newspaper-article-close').click();
    await expect(page.locator('.newspaper-article')).toHaveCount(0);
    await page.locator('.news-feed-wrap .desk-close-x').click();
    await expect(page.locator('.rail-btn[aria-label="Notizie"] .rail-badge')).toHaveCount(0);
  });
}
