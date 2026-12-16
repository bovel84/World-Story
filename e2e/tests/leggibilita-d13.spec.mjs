/**
 * Prova del 13/12 — leggibilità a 390 px (HTTP mockati, nessun backend reale).
 * Nessun pulsante o contenuto finale resta sotto una barra fissa: si scorre
 * fino in fondo e si controlla cosa c'è davvero sotto il centro dell'elemento.
 */
import { test, expect } from 'playwright/test';
import { installMockApi } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

test.use({ locale: 'it-IT' });

/** Vero se il centro dell'elemento è proprio l'elemento (o un suo figlio). */
async function uncovered(locator) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate(el => {
    // Fino in fondo al contenitore scorrevole: è lì che una barra fissa copre.
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight) { p.scrollTop = p.scrollHeight; break; }
    }
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 1));
    return { ok: Boolean(top && (top === el || el.contains(top))), by: top ? `${top.tagName}.${top.className}` : 'nulla' };
  });
}

for (const height of [844, 664]) {
test(`scheda paese: «Punti di forza» e «Sfide iniziali» non restano sotto la barra di conferma (390×${height})`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height });
  installMockApi(page);
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  for (const selector of ['.country-dossier-strengths', '.country-dossier-challenges']) {
    const result = await uncovered(page.locator(selector));
    expect(result.ok, `${selector} coperto da ${result.by}`).toBe(true);
  }
});

test(`Diplomazia: «Apri trattativa» resta toccabile e il conteggio è al singolare (390×${height})`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height });
  installMockApi(page);
  await reachHud(page);
  try { await page.getByRole('button', { name: 'Salta il rapporto' }).click({ timeout: 2_000 }); } catch { /* assente */ }
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await page.locator('.btn-new-chat').click();
  await page.locator('#diplomatic-subject').fill('Accordo sui transiti');
  await page.locator('.polity-pick-item').first().click();
  await expect(page.locator('label[for="diplomatic-country-search"]')).toContainText('1 selezionata');
  const submit = page.locator('.btn-create-group-chat');
  await expect(submit).toContainText('Apri trattativa · 1 nazione');
  const result = await uncovered(submit);
  expect(result.ok, `Apri trattativa coperto da ${result.by}`).toBe(true);
});
}
