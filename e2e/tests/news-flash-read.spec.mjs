/**
 * P2 — Il bollettino automatico non è una lettura (390 e 1280).
 * ============================================================
 * Report esatto: «i pallini spariscono solo all'apertura». Un dispaccio
 * arrivato dal mondo apre il bollettino centrale; chiuderlo, saltarlo o aprire
 * l'archivio non deve marcare letto nulla. La lettura avviene all'apertura
 * dell'articolo (e, nel bollettino, solo con un «Leggi tutto» esplicito, già
 * coperto dai test unitari). Qui si difende il percorso reale nel browser:
 *
 *  - data GG/MM/AAAA e titolo completo nel bollettino;
 *  - «Chiudi» toglie l'avviso ma lascia contatore HUD e pallino;
 *  - aprire l'articolo in archivio marca letto e spegne il pallino.
 *
 * Mock controllato: nessun backend, nessun provider, nessuna rete esterna.
 * Porta univoca via `E2E_PORT` (5481).
 */
import { test, expect } from 'playwright/test';
import { installMockApi } from '../mock-api.mjs';

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const LONG_TITLE =
  'Il governo presenta in Parlamento un piano straordinario per le infrastrutture del Mezzogiorno e per la ricostruzione dei collegamenti ferroviari';
const LONG_DETAIL =
  'Il piano prevede cantieri, appalti e tempi certi per le opere. Le regioni meridionali chiedono garanzie sui finanziamenti e il Tesoro conferma la copertura per il primo triennio, mentre le opposizioni denunciano ritardi nella pubblicazione dei bandi e chiedono un calendario verificabile.';

async function reachHud(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
}

async function announceWorldDispatch(page, payload) {
  await page.evaluate((data) => {
    const stream = window.__eventSources.findLast(source => source.url.includes('/games/'));
    if (!stream) throw new Error('SSE non connesso');
    stream.dispatchEvent(new MessageEvent('world_event', { data: JSON.stringify(data) }));
  }, payload);
}

for (const vp of VIEWPORTS) {
  test(`bollettino: chiusura non legge, apertura articolo sì (${vp.width}×${vp.height})`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page);
    await page.addInitScript(() => {
      window.__eventSources = [];
      window.EventSource = class extends EventTarget {
        constructor(url) { super(); this.url = url; window.__eventSources.push(this); }
        close() {}
      };
    });

    await reachHud(page);
    await announceWorldDispatch(page, {
      eventId: 'e2e-flash-unread',
      date: '2000-02-10',
      headline: LONG_TITLE,
      detail: LONG_DETAIL,
    });

    const flash = page.locator('.news-flash');
    await expect(flash).toBeVisible();
    // Data civile completa e titolo intero: niente «Ora», niente troncamento.
    await expect(flash.locator('.news-flash-date')).toHaveText('10/02/2000');
    await expect(flash.locator('#news-flash-title')).toHaveText(LONG_TITLE);
    await expect(flash.locator('#news-flash-title')).not.toContainText('…');
    await expect(page.locator('.hud-dispatch-count')).toHaveText('1');

    // Chiudere l'avviso non è leggere: il pallino resta.
    await flash.getByRole('button', { name: 'Chiudi' }).click();
    await expect(flash).toHaveCount(0);
    await expect(page.locator('.hud-dispatch-count')).toHaveText('1');

    // L'apertura dell'articolo in archivio è la lettura: il pallino sparisce.
    await page.locator('.rail-btn[aria-label="Notizie"]').click();
    await expect(page.locator('.world-news-panel')).toBeVisible();
    await expect(page.locator('.event-feed-unread-count')).toHaveText('1 dispaccio da leggere');
    await page.locator('.event-feed-item', { hasText: LONG_TITLE }).click();
    await expect(page.locator('.newspaper-article')).toBeVisible();
    await expect(page.locator('.event-feed-unread-count')).toHaveText('Tutti i dispacci letti');
    await expect(page.locator('.hud-dispatch-count')).toHaveCount(0);

    // Il «Leggi tutto» esplicito del bollettino è l'altra lettura ammessa: la
    // variante annunciata viene marcata senza aprire l'articolo.
    await page.locator('.newspaper-article-close').click();
    await page.locator('.news-feed-wrap .desk-close-x').click();
    await announceWorldDispatch(page, {
      eventId: 'e2e-flash-more',
      date: '2000-02-11',
      headline: 'Un secondo sviluppo sul fronte orientale',
      detail: LONG_DETAIL,
    });
    const secondFlash = page.locator('.news-flash');
    await expect(secondFlash).toBeVisible();
    await expect(page.locator('.hud-dispatch-count')).toHaveText('1');
    await secondFlash.getByRole('button', { name: 'Leggi tutto' }).click();
    await expect(secondFlash.locator('.news-flash-more')).toHaveAttribute('aria-expanded', 'true');
    // Letto con un atto esplicito: il pallino sparisce, l'avviso resta aperto.
    await expect(page.locator('.hud-dispatch-count')).toHaveCount(0);
    await expect(secondFlash).toBeVisible();
    await secondFlash.getByRole('button', { name: 'Chiudi' }).click();
    await expect(secondFlash).toHaveCount(0);
  });
}
