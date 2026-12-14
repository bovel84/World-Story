/**
 * Studio scenari — archiviare, ripristinare e tornare all'originale (390/1280).
 * Offline: API mockate. Il catalogo di gioco mostra solo gli attivi; lo Studio
 * mostra anche gli archiviati. Le azioni rischiose chiedono conferma e
 * «Annulla» non invia nulla. Il salvataggio dell'editor porta la revisione letta.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_TEMPLATE } from '../mock-api.mjs';

const ARCHIVED = {
  id: 'scenario_archiviato', name: 'Scenario archiviato', description: 'Variante messa da parte.',
  start_date: '1936-01-01', country_count: 2, source: 'preset', has_rules: false, has_map: false, flags_count: 0,
};

async function setup(page, calls) {
  await installMockApi(page);
  const state = { active: { archived: false, canRestoreOriginal: true, revisionId: 'rev-1' }, archived: true };
  const card = (template, entry) => ({
    ...template, country_count: 2, source: 'preset', has_rules: false, has_map: false, flags_count: 0, ...entry,
  });
  await page.route(/\/templates(\?studio=1)?$/, route => {
    const studio = route.request().url().endsWith('?studio=1');
    const rows = [];
    if (!state.active.archived || studio) rows.push(card(MOCK_TEMPLATE, studio ? state.active : {}));
    if (studio) rows.push({ ...ARCHIVED, archived: state.archived, canRestoreOriginal: false, revisionId: 'rev-a' });
    else if (!state.archived) rows.push(ARCHIVED);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ templates: rows }) });
  });
  await page.route(/\/templates\/[a-z_]+\/publication$/, async route => {
    const id = route.request().url().split('/templates/')[1].split('/')[0];
    const { action } = route.request().postDataJSON();
    calls.push({ id, action });
    if (id === ARCHIVED.id) state.archived = action === 'archive';
    else if (action === 'archive' || action === 'restore') state.active.archived = action === 'archive';
    else state.active.canRestoreOriginal = false;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, archived: false }) });
  });
  await page.route(new RegExp(`/templates/${MOCK_TEMPLATE.id}/edit$`), route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...MOCK_TEMPLATE, revisionId: 'rev-1', archived: false, map_geojson: null }),
  }));
  await page.route(new RegExp(`/templates/${MOCK_TEMPLATE.id}$`), route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    calls.push({ id: MOCK_TEMPLATE.id, put: route.request().postDataJSON() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ template: MOCK_TEMPLATE }) });
  });
}

for (const width of [390, 1280]) {
  test(`Studio: archivia, ripristina e versione originale con conferma (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const calls = [];
    await setup(page, calls);
    await page.goto('/');
    await page.locator('.landing-cta').click();

    // Catalogo di gioco: l'archiviato non c'è.
    await expect(page.locator('.template-card')).toHaveCount(1);
    await page.locator('.btn-studio-toggle').click();
    await expect(page.getByText(/valgono per le nuove partite/i)).toBeVisible();

    // Archiviati: ripristino diretto, senza conferma.
    await page.getByRole('tab', { name: /Archiviati/ }).click();
    const archivedCard = page.locator('.template-card', { hasText: ARCHIVED.name });
    await expect(archivedCard.getByRole('button', { name: `Apri scenario ${ARCHIVED.name}` })).toBeDisabled();
    await archivedCard.getByRole('button', { name: /Ripristina nel catalogo/ }).click();
    await expect.poll(() => calls.at(-1)).toEqual({ id: ARCHIVED.id, action: 'restore' });

    // Attivi: archiviare chiede conferma; Annulla non invia nulla.
    await page.getByRole('tab', { name: /Attivi/ }).click();
    const activeCard = page.locator('.template-card', { hasText: MOCK_TEMPLATE.name });
    const archive = activeCard.getByRole('button', { name: `Archivia ${MOCK_TEMPLATE.name}`, exact: true });
    const box = await archive.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width && box.height >= 32).toBeTruthy();
    await archive.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Annulla' }).click();
    expect(calls).toHaveLength(1);
    await archive.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Archivia' }).click();
    await expect.poll(() => calls.at(-1)).toEqual({ id: MOCK_TEMPLATE.id, action: 'archive' });

    await page.getByRole('tab', { name: /Archiviati/ }).click();
    const restored = page.locator('.template-card', { hasText: MOCK_TEMPLATE.name });
    await restored.getByRole('button', { name: /Versione originale/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Ripristina originale' }).click();
    await expect.poll(() => calls.at(-1)).toEqual({ id: MOCK_TEMPLATE.id, action: 'original' });
  });
}

test('l’editor salva indicando la revisione che ha letto', async ({ page }) => {
  const calls = [];
  await setup(page, calls);
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.btn-studio-toggle').click();
  await page.getByRole('button', { name: `Modifica preset ${MOCK_TEMPLATE.name}` }).click();
  await page.getByLabel('Nome scenario').fill('Mondo di prova rivisto');
  await page.getByRole('button', { name: /Salva/ }).click();
  await expect.poll(() => calls.find(call => call.put)?.put?.expected_revision_id).toBe('rev-1');
  expect(calls.find(call => call.put).put.name).toBe('Mondo di prova rivisto');
});
