/**
 * P1 Consiglio — Task A (round 1): i ministri restano raggiungibili col mouse
 * mentre una notifica è aperta sopra l'Ufficio del Governo.
 * =====================================================================
 * Riproduzione reale (`e2e/.tmp/P1-MINISTERS-MOUSE-REPRO.md`): un toast React
 * nato da un vero salvataggio fallito resta sopra il roster; la superficie non
 * interattiva `.ws-toast` cattura il puntatore, quindi il clic sul ministro non
 * apre la seduta mentre `focus()` + Invio sì (la tastiera non fa hit-testing).
 *
 * Il toast qui non è iniettato: il salvataggio parte dalla UI reale
 * (⚙ → Salva), la modale si chiude subito con Esc e il fallimento nasce da una
 * risposta HTTP mockata. Due notifiche a 1280 saturano la geometria in basso a
 * destra, come nella riproduzione; a 390 ne basta una, ma il percorso resta
 * identico.
 *
 * Round 1 — perché le risposte sono «gated» e non ritardate:
 *  - un `setTimeout(4 s)` correva contro il TTL reale di 5 s del ToastProvider:
 *    se l'apertura dell'Ufficio tardava, i toast sparivano durante la misura;
 *  - qui la route trattiene le risposte finché l'Ufficio non è aperto (gate
 *    esplicito `release()`), quindi il toast nasce *dopo* l'apertura e il test
 *    non dipende da nessun margine temporale. Nessun TTL abbassato.
 *
 * Regole di prova:
 *  - nessun `force`: il clic sul ministro è un `page.mouse.click` reale;
 *  - il bersaglio si sceglie per geometria (centro della sedia dentro il
 *    rettangolo del toast), non perché `elementFromPoint` lo dica;
 *  - **tutte** le sedie col centro coperto devono passare l'hit-test, non solo
 *    l'ultima; il clic usa coordinate rimisurate subito prima e la seduta
 *    aperta deve dichiarare esattamente quella sedia (`data-initiator`);
 *  - la × deve restare un controllo attivo e la tastiera non deve cambiare.
 */

import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_CABINET_MULTI } from '../mock-api.mjs';

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

const SAVE_FAILURE_TEXT = 'Errore durante il salvataggio.';

async function reachHud(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
}

/**
 * Trattiene le risposte di salvataggio finché il test non chiama `release()`.
 * Il mock risponde 500 a ogni salvataggio, ma solo dopo il rilascio: il toast
 * nasce quando l'Ufficio è già aperto, senza gara col TTL di 5 s.
 */
function gateSaves(page) {
  let release;
  const opened = new Promise(resolve => { release = resolve; });
  let pending = 0;

  page.route('**/api/games/*/save', async (route) => {
    pending += 1;
    await opened;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Salvataggio non riuscito (mock).' }),
    });
  });

  return {
    pending: () => pending,
    release: () => release(),
  };
}

/**
 * Avvia un salvataggio dalla UI vera e chiude subito la modale con Esc: la
 * richiesta resta in volo (trattenuta dal gate) e il suo fallimento produrrà
 * il toast reale dopo il rilascio.
 */
async function queueFailingSave(page) {
  await page.locator('.game-menu-btn').click();
  await page.getByRole('menuitem', { name: 'Salva', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Salva partita' });
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

/**
 * HUD → `count` salvataggi realmente partiti e trattenuti → Ufficio aperto →
 * risposte rilasciate → toast visibili.
 */
async function openOfficeWithToasts(page, gate, count) {
  await reachHud(page);
  for (let i = 0; i < count; i += 1) await queueFailingSave(page);
  // Le richieste sono davvero partite e in attesa: non è un ritardo arbitrario.
  await expect.poll(() => gate.pending(), { message: 'salvataggi non partiti dalla UI' }).toBe(count);

  // Il mouse apre l'Ufficio mentre le risposte sono ancora trattenute: nessuna
  // rail mobile viene coperta e i toast non possono precedere l'apertura.
  await page.locator('.rail-btn[aria-label="Governo"]').click();
  await expect(page.locator('.government-office')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.government-roster-seat')).toHaveCount(7);
  await expect(page.getByText(SAVE_FAILURE_TEXT)).toHaveCount(0);

  gate.release();
  await expect(page.locator('.ws-toast')).toHaveCount(count, { timeout: 10_000 });
  await expect(page.getByText(SAVE_FAILURE_TEXT)).toHaveCount(count);
}

/**
 * Porta il roster in fondo e misura, per ogni sedia, se il *centro* cade dentro
 * un toast (geometria pura) e che cosa restituisce davvero `elementFromPoint`.
 */
async function measureRoster(page) {
  return page.evaluate(() => {
    const office = document.querySelector('.government-office');
    if (office) office.scrollTop = office.scrollHeight;
    const cards = [...document.querySelectorAll('.ws-toast')].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    const inside = (x, y, r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    const seats = [...document.querySelectorAll('.government-roster-seat')].map((btn) => {
      const r = btn.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return {
        seat: btn.getAttribute('data-seat'),
        x,
        y,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        covered: cards.some(card => inside(x, y, card)),
        hitSeat: top?.closest('.government-roster-seat')?.getAttribute('data-seat') ?? null,
        hitToast: Boolean(top?.closest('.ws-toast')),
        hitTag: top ? top.tagName.toLowerCase() : null,
      };
    });
    return { cards, seats, toastCount: cards.length };
  });
}

function coveredTargets(measurement) {
  return measurement.seats.filter(seat => seat.covered);
}

/**
 * Ogni sedia col centro sotto un toast deve ricevere il puntatore: la verifica
 * non si ferma al solo bersaglio che verrà cliccato.
 */
function expectEveryCoveredTargetPasses(measurement) {
  const targets = coveredTargets(measurement);
  // Se la geometria non sovrapponesse nessun centro, il test non proverebbe
  // nulla: meglio fallire dichiarando le misure.
  expect(targets.length, JSON.stringify(measurement)).toBeGreaterThan(0);
  for (const target of targets) {
    // Il toast non deve più intercettare il puntatore: sotto c'è la sedia.
    expect(target.hitToast, JSON.stringify(target)).toBe(false);
    expect(target.hitSeat, JSON.stringify(target)).toBe(target.seat);
  }
  return targets;
}

/**
 * Rimisura subito prima del clic: fornisce la prova che il toast è ancora lì e
 * che quel punto consegna esattamente la sedia attesa (nessuna coordinata
 * stantia). Restituisce la seduta e il punto da cliccare.
 */
async function stableTargetFor(page, seat) {
  const measurement = await measureRoster(page);
  const target = coveredTargets(measurement).find(candidate => candidate.seat === seat);
  expect(target, `la sedia ${seat} non è più sotto il toast: ${JSON.stringify(measurement)}`).toBeTruthy();
  expect(target.hitToast, JSON.stringify(target)).toBe(false);
  expect(target.hitSeat, JSON.stringify(target)).toBe(seat);
  return target;
}

/** La seduta aperta deve dichiarare esattamente la sedia cliccata. */
async function expectCouncilRoomForSeat(page, seat) {
  await expect(page.locator('.council-room')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.council-room-chip[data-initiator="true"]')).toHaveAttribute('data-seat', seat);
}

for (const vp of VIEWPORTS) {
  test(`il mouse apre il ministro sotto il toast a ${vp.width}×${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page, { cabinet: MOCK_CABINET_MULTI });
    const gate = gateSaves(page);
    try {
      await openOfficeWithToasts(page, gate, 2);

      const measurement = await measureRoster(page);
      expect(measurement.toastCount).toBe(2);
      const targets = expectEveryCoveredTargetPasses(measurement);

      // Il bersaglio è una sedia realmente coperta; prima del clic si rimisura
      // per avere coordinate e hit-test freschi.
      const chosen = targets[targets.length - 1];
      const target = await stableTargetFor(page, chosen.seat);

      // Clic reale, senza `force`: il mouse deve arrivare alla sedia.
      await page.mouse.click(target.x, target.y);
      await expectCouncilRoomForSeat(page, target.seat);
    } finally {
      gate.release();
    }
  });

  test(`la × della notifica resta cliccabile a ${vp.width}×${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page, { cabinet: MOCK_CABINET_MULTI });
    const gate = gateSaves(page);
    try {
      await openOfficeWithToasts(page, gate, 1);

      const toast = page.locator('.ws-toast');
      await expect(toast).toHaveCount(1);
      const close = toast.locator('button[aria-label="Chiudi notifica"]');
      const toastBox = await toast.boundingBox();
      const box = await close.boundingBox();
      expect(box).not.toBeNull();
      expect(toastBox).not.toBeNull();

      // La × è un controllo dentro la superficie della notifica, non fuori.
      expect(box.x).toBeGreaterThanOrEqual(toastBox.x - 0.5);
      expect(box.y).toBeGreaterThanOrEqual(toastBox.y - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(toastBox.x + toastBox.width + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(toastBox.y + toastBox.height + 0.5);

      const point = {
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      };
      // `top` può essere `null` (punto fuori dal viewport): `Boolean(...)`
      // distingue davvero «c'è la ×» da «non c'è nulla», mentre `!== null`
      // tratterebbe `undefined` come successo.
      const hit = await page.evaluate(({ x, y }) => {
        const top = document.elementFromPoint(x, y);
        return {
          hit: Boolean(top?.closest('button[aria-label="Chiudi notifica"]')),
          tag: top ? top.tagName.toLowerCase() : null,
        };
      }, point);
      expect(hit.hit, JSON.stringify(hit)).toBe(true);

      // Se la notifica copriva il centro di qualche sedia, dopo la chiusura
      // quelle sedie devono tornare raggiungibili: la × libera il roster.
      const covered = coveredTargets(await measureRoster(page));

      await page.mouse.click(point.x, point.y);
      await expect(toast).toHaveCount(0, { timeout: 5_000 });

      if (covered.length > 0) {
        const after = await measureRoster(page);
        expect(after.toastCount).toBe(0);
        for (const target of covered) {
          const seat = after.seats.find(candidate => candidate.seat === target.seat);
          expect(seat.hitToast, JSON.stringify(seat)).toBe(false);
          expect(seat.hitSeat, JSON.stringify(seat)).toBe(target.seat);
        }
      }
    } finally {
      gate.release();
    }
  });

  test(`la tastiera continua ad aprire la seduta sotto il toast a ${vp.width}×${vp.height}`, async ({ page }) => {
    await page.setViewportSize(vp);
    installMockApi(page, { cabinet: MOCK_CABINET_MULTI });
    const gate = gateSaves(page);
    try {
      await openOfficeWithToasts(page, gate, 2);

      const measurement = await measureRoster(page);
      expect(measurement.toastCount).toBe(2);
      const targets = expectEveryCoveredTargetPasses(measurement);
      const target = targets[targets.length - 1];
      const fresh = await stableTargetFor(page, target.seat);

      // La tastiera non fa hit-testing: il focus + Invio resta la via d'accesso.
      const seat = page.locator(`.government-roster-seat[data-seat="${fresh.seat}"]`);
      await seat.focus();
      await expect(seat).toBeFocused();
      await page.keyboard.press('Enter');
      await expectCouncilRoomForSeat(page, fresh.seat);
    } finally {
      gate.release();
    }
  });
}
