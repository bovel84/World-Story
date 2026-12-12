/**
 * P1 Forze — E2 browser: Aeronautica dentro Forze, a 390 e 1280.
 *
 * Fixture Italia-like mockata (nessun backend, nessun provider, nessuna rete
 * esterna). Gli aeromobili sono nel **deposito esistente**; una quota è già
 * assegnata a un reparto di terra da un salvataggio precedente. La scheda deve
 * essere leggibile a entrambe le larghezze, dichiarare la provenienza dei
 * numeri e non offrire azioni che il motore non ha.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_FORZE_ARSENAL } from '../mock-api.mjs';

const VIEWPORTS = [
  { label: '390', width: 390, height: 844 },
  { label: '1280', width: 1280, height: 900 },
];

const AIR_ARSENAL = {
  ...MOCK_FORZE_ARSENAL,
  units: { ...MOCK_FORZE_ARSENAL.units, caccia_5: 12 },
  stockpile: { ...MOCK_FORZE_ARSENAL.stockpile, caccia_5: 10 },
  assigned: { ...MOCK_FORZE_ARSENAL.assigned, caccia_5: 2 },
};

async function enterForze(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
  await page.locator('.rail-btn[aria-label="Forze"]').click();
  const panel = page.locator('.forces-panel');
  await expect(panel).toBeVisible();
  return panel;
}

test.describe('P1 Forze E2 — Aeronautica in sola lettura', () => {
  for (const viewport of VIEWPORTS) {
    test(`a ${viewport.label}px la scheda legge deposito e assegnazioni legacy`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      installMockApi(page, { arsenal: AIR_ARSENAL });
      const panel = await enterForze(page);

      const sector = panel.locator('.obj-sector', { hasText: 'Aeronautica' });
      await expect(sector).toBeVisible();
      await expect(sector).toContainText('12 aeromobili');
      await sector.locator('.obj-open').click();

      const air = panel.locator('.air-arm-panel');
      await expect(air).toBeVisible();
      await expect(air).toContainText('Caccia di 5ª generazione');
      await expect(air).toContainText('Totale aeromobili');
      await expect(air).toContainText('12');
      await expect(air).toContainText('10');
      await expect(air).toContainText('2');
      await expect(air).toContainText('assegnati a reparti di terra');

      // Tabella leggibile: didascalia, intestazioni di colonna e di riga.
      const table = air.locator('table.air-arm-table');
      await expect(table).toBeVisible();
      await expect(table).toHaveAttribute('aria-describedby', 'air-arm-note');
      await expect(table.locator('caption')).toHaveText(/Aeromobili per tipo/);
      await expect(table.locator('th[scope="col"]')).toHaveCount(4);
      await expect(table.locator('th[scope="row"]')).toContainText('Caccia di 5ª generazione');

      // Nessuna azione finta e nessun dato inventato di squadriglie/personale/spesa.
      await expect(air.locator('button')).toHaveCount(0);
      await expect(air).not.toContainText(/squadrigl|personale|spesa/i);

      // La tabella non allarga la pagina a nessuna delle due larghezze.
      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(overflow.scroll, `overflow orizzontale a ${viewport.label}px`).toBeLessThanOrEqual(overflow.client + 1);
    });
  }
});
