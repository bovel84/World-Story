/**
 * P1 mobile — il desk aperto non deve mangiarsi la rail moduli.
 * ===========================================================
 *
 * Accettazione P1 (Chrome reale, 390×844): con un modulo aperto la scrivania
 * `.game-shell-desk` è un bottom sheet `position: fixed` che finiva a
 * `bottom: 0`, cioè **sopra** la rail `position: fixed` in fondo allo schermo.
 * Stessa scala z (20) e desk dopo la rail nel DOM ⇒ il desk vinceva l'hit-test:
 * il dito colpiva il pannello e non il pulsante del modulo. Risultato: da
 * «Forze» non si passava più a «Governo» e ritorno col puntatore — solo da
 * tastiera. Misure reali del difetto: desk y 253.2..844, rail y 788..844.
 *
 * Questo spec non guarda gli snapshot: misura i rettangoli veri nel browser e
 * chiede a `elementFromPoint` **chi** riceve il tocco al centro di ogni
 * pulsante della rail, poi clicca senza `force` (nessun dispatchEvent, nessun
 * click programmatico). Così il test fallisce se la rail torna sotto il desk,
 * non solo se cambia un'ombra.
 *
 * Il desk deve restare un overlay sulla **mappa** (intento attuale): copre la
 * mappa e i suoi controlli, non la navigazione dei moduli.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_FORZE_ARSENAL } from '../mock-api.mjs';

const VIEWPORTS = [
  { label: '390', width: 390, height: 844, mobile: true },
  { label: '1280', width: 1280, height: 900, mobile: false },
];

async function enterGame(page) {
  installMockApi(page, { arsenal: MOCK_FORZE_ARSENAL });
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
}

/** Rettangoli reali (getBoundingClientRect) delle aree che si contendono il tocco. */
function readLayout(page) {
  return page.evaluate(async () => {
    // La scrivania entra con `desk-slide-up` (transform): misurare a metà
    // animazione darebbe un rettangolo traslato, non la geometria di riposo.
    const deskEl = document.querySelector('.game-shell-desk');
    if (deskEl) await Promise.all(deskEl.getAnimations().map((a) => a.finished.catch(() => {})));
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      desk: box('.game-shell-desk'),
      rail: box('.game-shell-rail'),
      map: box('.game-shell-map'),
      hud: box('.game-shell-hud'),
    };
  });
}

/** Chi riceve davvero il tocco al centro di ogni pulsante della rail. */
function railHitTargets(page) {
  return page.evaluate(() => [...document.querySelectorAll('.game-shell-rail .rail-btn')].map((btn) => {
    const r = btn.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      label: btn.getAttribute('aria-label'),
      x,
      y,
      width: r.width,
      height: r.height,
      reachable: !!(top && btn.contains(top)),
      topClass: top ? String(top.className || top.tagName) : 'null',
      topInDesk: !!(top && top.closest('.game-shell-desk')),
    };
  }));
}

/** Il centro del desk appartiene al desk (overlay), non alla mappa. */
function deskOwnsItsCenter(page) {
  return page.evaluate(() => {
    const desk = document.querySelector('.game-shell-desk');
    if (!desk) return false;
    const r = desk.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 120));
    return !!(top && top.closest('.game-shell-desk'));
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`P1 rail raggiungibile col desk aperto — ${viewport.label}px`, () => {
    test(`a ${viewport.label}px il desk non copre la rail: Forze → Governo → Forze col puntatore`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await enterGame(page);

      // Apre il primo modulo: a questo punto la scrivania è chiusa, quindi il
      // click sulla rail è già un tocco reale.
      await page.locator('.rail-btn[aria-label="Forze"]').click();
      const forces = page.locator('.forces-panel');
      await expect(forces).toBeVisible({ timeout: 15_000 });

      const layout = await readLayout(page);
      expect(layout.desk, 'la scrivania non è montata').not.toBeNull();
      expect(layout.rail, 'la rail non è montata').not.toBeNull();

      if (viewport.mobile) {
        // Il difetto P1: il bottom sheet arrivava a `bottom: 0`, sopra la rail.
        expect(
          layout.desk.bottom,
          `il desk arriva a ${layout.desk.bottom}px, la rail comincia a ${layout.rail.y}px`,
        ).toBeLessThanOrEqual(layout.rail.y + 1);
        // Spazio riservato: né il desk né il suo contenuto invadono la barra.
        expect(layout.rail.height).toBeGreaterThanOrEqual(44);
        expect(layout.desk.y).toBeGreaterThanOrEqual(layout.hud.bottom - 1);
      } else {
        // Desktop: due colonne della stessa griglia, nessuna sovrapposizione.
        expect(layout.rail.right).toBeLessThanOrEqual(layout.desk.x + 1);
        expect(layout.desk.bottom).toBeCloseTo(layout.viewport.height, 0);
      }

      // Intento attuale: il desk resta un overlay sulla mappa.
      expect(layout.desk.y).toBeLessThan(layout.map.bottom);
      expect(layout.desk.right).toBeGreaterThan(layout.map.x);
      expect(await deskOwnsItsCenter(page), 'il desk non riceve il tocco nel suo centro').toBe(true);

      // Hit-test esplicito: ogni pulsante della rail appartiene a se stesso.
      const hits = await railHitTargets(page);
      expect(hits.map((h) => h.label)).toEqual(['Governo', 'Forze', 'Diplomazia', 'Notizie', 'Nazione']);
      for (const hit of hits) {
        expect(
          hit.reachable,
          `«${hit.label}» coperto da «${hit.topClass}» a ${viewport.label}px (${hit.x},${hit.y})`,
        ).toBe(true);
      }

      // Stato massimizzato (tabella/telefono): più alto, ma sempre sopra la rail.
      await page.evaluate(() => document.querySelector('.game-shell')?.classList.add('desk-maximized'));
      const maximized = await readLayout(page);
      expect(await deskOwnsItsCenter(page), 'il desk massimizzato non riceve il tocco').toBe(true);
      if (viewport.mobile) {
        expect(
          maximized.desk.bottom,
          `il desk massimizzato arriva a ${maximized.desk.bottom}px, la rail comincia a ${maximized.rail.y}px`,
        ).toBeLessThanOrEqual(maximized.rail.y + 1);
        expect(maximized.desk.height).toBeGreaterThan(layout.desk.height - 1);
      }
      const maximizedHits = await railHitTargets(page);
      for (const hit of maximizedHits) {
        expect(hit.reachable, `«${hit.label}» coperto col desk massimizzato da «${hit.topClass}»`).toBe(true);
      }
      await page.evaluate(() => document.querySelector('.game-shell')?.classList.remove('desk-maximized'));

      // Click reale, senza `force`: se la rail è coperta Playwright lo dice.
      await page.locator('.rail-btn[aria-label="Governo"]').click();
      const office = page.locator('.government-office');
      await expect(office).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.game-shell.desk-open')).toHaveCount(0);

      // Il Governo è una superficie a sé: si chiude dal suo comando, col dito.
      await office.getByRole('button', { name: 'Chiudi il Governo' }).click();
      await expect(page.locator('.government-office')).toHaveCount(0);

      // Ritorno a Forze: click reale, nessun `force`.
      await page.locator('.rail-btn[aria-label="Forze"]').click();
      await expect(page.locator('.forces-panel')).toBeVisible({ timeout: 15_000 });

      const back = await readLayout(page);
      if (viewport.mobile) {
        expect(back.desk.bottom).toBeLessThanOrEqual(back.rail.y + 1);
      }
    });

    test(`a ${viewport.label}px il desk aperto lascia cambiare modulo: Forze → Nazione → Forze`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await enterGame(page);

      await page.locator('.rail-btn[aria-label="Forze"]').click();
      await expect(page.locator('.forces-panel')).toBeVisible({ timeout: 15_000 });

      // Da desk aperto a desk aperto: nessun passaggio intermedio che chiuda la
      // scrivania, quindi il tocco deve arrivare alla rail con il desk montato.
      await page.locator('.rail-btn[aria-label="Nazione"]').click();
      await expect(page.locator('.nation-desk')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.game-shell.desk-open')).toHaveCount(1);

      const layout = await readLayout(page);
      if (viewport.mobile) {
        expect(layout.desk.bottom).toBeLessThanOrEqual(layout.rail.y + 1);
      }
      for (const hit of await railHitTargets(page)) {
        expect(hit.reachable, `«${hit.label}» coperto dopo il passaggio a Nazione`).toBe(true);
      }

      await page.locator('.rail-btn[aria-label="Forze"]').click();
      await expect(page.locator('.forces-panel')).toBeVisible({ timeout: 15_000 });
    });
  });
}
