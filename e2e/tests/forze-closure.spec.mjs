/**
 * P1 Forze — E2 browser: i conti chiusi a 390 e 1280.
 *
 * Fixture Italia-like mockata (nessun backend, nessuna rete): 230.000 uomini =
 * 224.160 terra + 5.840 equipaggi; 43 scafi in 6 flotte; 75 impianti (44 + 25 +
 * 6). L'industria inattiva è 524 libere su 524 con byKind a zero; la variante a
 * domanda reale mette 12 linee di manutenzione dentro le 12 usate (512 libere),
 * mentre gli scafi in manutenzione restano 7: stati diversi, numeri diversi.
 * Verifica che i numeri arrivino al DOM reale, non solo alla funzione di lettura.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_FORZE_ARSENAL, MOCK_FORZE_ARSENAL_DEMAND } from '../mock-api.mjs';

const VIEWPORTS = [
  { label: '390', width: 390, height: 844 },
  { label: '1280', width: 1280, height: 900 },
];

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

test.describe('P1 Forze E2 — riconciliazione visibile', () => {
  for (const viewport of VIEWPORTS) {
    test(`a ${viewport.label}px mostra i conti chiusi e non «industria al 0%»`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      installMockApi(page, { arsenal: MOCK_FORZE_ARSENAL });
      const panel = await enterForze(page);

      const closure = panel.locator('.forze-closure');
      await expect(closure).toBeVisible();
      await expect(closure).toContainText('I conti delle forze, chiusi');

      // Uomini e spesa si chiudono.
      await expect(closure).toContainText('230.000');
      await expect(closure).toContainText('224.160');
      await expect(closure).toContainText('5.840');
      await expect(closure).toContainText('1,910 mld');
      await expect(closure).toContainText('0,050 mld');

      // Prontezza osservabile distinta dalla dottrina.
      await expect(closure).toContainText('70,0% osservabile');
      await expect(closure).toContainText('80,0% di dottrina');

      // Conteggi reali.
      await expect(closure).toContainText('10 reparti in 10 armate');
      await expect(closure).toContainText('43 scafi in 6 flotte');
      await expect(closure).toContainText('75 impianti = 44 fabbriche + 25 cantieri + 6 centri di ricerca');

      // La scheda Industria usa gli stessi conteggi canonici e la tassonomia
      // reale degli impianti (steel_mill/arms_factory/… non «factory»).
      const industria = panel.locator('.obj-sector[aria-label="Industria"]');
      await expect(industria).toContainText('75 impianti');
      await industria.locator('.obj-open').click();
      const industriaDetail = panel.locator('.obj-detail');
      await expect(industriaDetail).toContainText('75 impianti');
      const industryFacts = industriaDetail.locator('dl.obj-facts.wide');
      await expect(industryFacts).toContainText('Fabbriche');
      await expect(industryFacts).toContainText('44');
      await expect(industryFacts).toContainText('Cantieri navali');
      await expect(industryFacts).toContainText('25');
      await expect(industryFacts).toContainText('Centri di ricerca');
      await expect(industryFacts).toContainText('6');
      await panel.locator('.obj-back').click();

      // Industria: 524 linee libere, non 0%; nessuna domanda di manutenzione
      // in una capacity davvero inattiva.
      const industriaCard = closure.locator('.forze-closure-card', { has: page.locator('h4', { hasText: 'Industria: capacità' }) });
      await expect(industriaCard).toContainText('524 linee libere su 524');
      await expect(industriaCard).toContainText('industria inattiva, non spenta');
      await expect(industriaCard).not.toContainText('Linee di manutenzione');
      await expect(closure).not.toContainText('INDUSTRIA AL 0%');

      // Manutenzione: lo stato osservato degli scafi resta distinto dalle linee.
      await expect(closure).toContainText('7 scafi in manutenzione');

      // Il riepilogo della sala operativa usa la stessa lettura.
      await expect(panel.locator('.obj-intro')).toContainText('524 linee libere su 524');
      await expect(panel.locator('.obj-intro')).not.toContainText('industria al 0%');

      // A 390px la scheda non deve allargare la pagina.
      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(overflow.scroll, `overflow orizzontale a ${viewport.label}px`).toBeLessThanOrEqual(overflow.client + 1);

      // I comandi non pubblicati dal motore sono spiegati, non finti.
      await panel.locator('.obj-sector', { hasText: 'Forze armate' }).locator('.obj-open').click();
      const unit = panel.locator('.obj-object[aria-label="1ª Brigata corazzata"]');
      await expect(unit).toBeVisible();
      await expect(unit.locator('.obj-unit-unsupported')).toContainText('Addestra');
      await expect(unit.locator('.obj-action-button', { hasText: 'Rinforza' })).toBeDisabled();
      await expect(unit.locator('.obj-blocked-hint')).toContainText('Organico già completo');
      await expect(unit.locator('.obj-action-button', { hasText: 'Trasferisci' })).toBeEnabled();
    });
  }

  test('con domanda reale le 12 linee di manutenzione sono dentro le usate', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    installMockApi(page, { arsenal: MOCK_FORZE_ARSENAL_DEMAND });
    const panel = await enterForze(page);
    const closure = panel.locator('.forze-closure');
    await expect(closure).toBeVisible();

    const industriaCard = closure.locator('.forze-closure-card', { has: page.locator('h4', { hasText: 'Industria: capacità' }) });
    await expect(industriaCard).toContainText('12 linee usate su 524');
    await expect(industriaCard).toContainText('Linee di manutenzione');
    await expect(industriaCard).toContainText('512');
    await expect(industriaCard).toContainText('concorre alle linee usate');

    // 7 scafi in manutenzione ≠ 12 linee richieste: stati diversi, numeri diversi.
    await expect(closure).toContainText('7 scafi in manutenzione');
    await expect(closure.locator('.forze-closure-card', { has: page.locator('h4', { hasText: 'Marina: scafi' }) })).toContainText('12');
  });
});
