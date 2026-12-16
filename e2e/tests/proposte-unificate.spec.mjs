/**
 * Proposte unificate — 390 px, API simulate.
 * ----------------------------------------
 * Sostituisce le vecchie spec della scheda esclusiva del Tesoro: quel binario
 * non esiste più. Qui si verifica ciò che l'ha sostituito — un registro unico
 * per tutte le sedie, la stessa proposta in elenco, seduta e Tavola, e la
 * firma del rimborso con preventivo e coda esatti.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud, openGovernment } from './helpers/government.mjs';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'it-IT' });

const quote = { fingerprint: 'quote-1', cost: '1,00 mld USD', duration: '20 giorni', effect: 'Una fase finanziata' };
const proposal = (over = {}) => ({
  id: 'proposal-sanita', seat: 'sanita', branchId: 'branch-1', intentKey: 'agenda:health_condition',
  content: { title: 'Rivedere il sostegno mirato', problem: 'La stabilità è scesa a 34/100.',
    action: 'Aumentare il sostegno mirato', cost: '1,00 mld USD', expectedEffect: 'Il sostegno potrebbe crescere', risk: 'Margine ridotto' },
  status: 'proposed', version: 1, anchor: { turn: 1, date: '2000-01-01', worldRevision: 1 },
  createdBy: 'sanita', createdDate: '2000-01-01', changedBy: 'sanita', changedDate: '2000-01-01',
  actionId: null, queueState: null, outcome: 'non_verificato',
  review: { origin: 'spontaneous', priority: 2, evaluatedAt: '2000-01-01', evidence: ['Stabilità 34/100'],
    disposition: 'current', reason: 'La stabilità è scesa sotto soglia.', quote, policyVersion: 1 },
  ...over,
});

function office(proposals) {
  return { branchId: 'branch-1', turn: 1, date: '2000-01-01', worldRevision: 1, queueVersion: 2,
    pendingCount: proposals.filter(p => p.review?.disposition !== 'unverified' && (p.status === 'proposed' || p.status === 'approved')).length,
    proposals, treasuryActs: [], measure: null, rule: 'Dopo ogni avanzamento tutti i ministri rivalutano le misure sui dati attuali.',
    assessments: [{ seat: 'sanita', reason: 'Stabilità scesa sotto la soglia sociale.' },
      { seat: 'guerra', reason: 'Nessuna nuova misura sostenuta dai dati attuali.' }] };
}

async function openDocket(page, proposals) {
  const state = { proposals, decisions: [], signs: [] };
  installMockApi(page);
  await page.route(`**/api/games/${MOCK_GAME_ID}/government/council-proposals`, route =>
    route.fulfill({ json: office(state.proposals) }));
  await page.route(`**/api/games/${MOCK_GAME_ID}/government/council-proposals/*/decision`, async route => {
    const body = route.request().postDataJSON();
    state.decisions.push(body);
    const target = state.proposals.find(p => route.request().url().includes(p.id));
    const updated = { ...target, status: body.decision === 'approve' ? 'approved' : target.status,
      version: target.version + 1 };
    state.proposals = state.proposals.map(p => p.id === target.id ? updated : p);
    return route.fulfill({ json: { proposal: updated, queueVersion: 2 } });
  });
  await page.route(`**/api/games/${MOCK_GAME_ID}/government/council-proposals/*/sign`, route => {
    state.signs.push(route.request().postDataJSON());
    return route.fulfill({ json: { proposal: { ...state.proposals[0], status: 'signed', actionId: 'action-1' }, actionId: 'action-1', replayed: false, queueVersion: 2 } });
  });
  await reachHud(page);
  await openGovernment(page);
  return state;
}

test('la proposta di un ministro non-Tesoro è in elenco, in seduta e in Tavola con lo stesso ID', async ({ page }) => {
  await openDocket(page, [proposal()]);
  const row = page.locator('.council-docket-row', { hasText: 'Rivedere il sostegno mirato' });
  await expect(row).toBeVisible();
  await expect(page.locator('.council-docket-chip').first()).toHaveText('1 in attesa');
  await row.click();
  await expect(page.locator('.council-room')).toBeVisible();
  await page.locator('.council-room-board-toggle').click();
  const card = page.locator('[aria-label="PROPOSTA ATTUALE"] .council-docket-card');
  await expect(card).toHaveAttribute('data-proposal-id', 'proposal-sanita');
  await expect(card).toContainText('Ministro della Sanità');
  await expect(card).toContainText('1,00 mld USD');
  await expect(card.locator('button', { hasText: 'Approva' })).toBeEnabled();
  expect(await page.locator('.council-docket-card').filter({ hasText: 'PROPOSTA DEL TESORO' }).count()).toBe(0);
});

test('il rimborso del Tesoro si approva e si firma con preventivo e coda esatti', async ({ page }) => {
  const retirement = proposal({ id: 'proposal-tesoro', seat: 'tesoro', intentKey: 'tesoro rimborso nominale',
    content: { ...proposal().content, title: 'Rimborsare titoli di Stato', cost: '1,00 mld USD' },
    review: { ...proposal().review, origin: 'requested', quote: { ...quote, duration: 'Prima chiusura utile dal 31 gennaio 2000' } } });
  const state = await openDocket(page, [retirement]);
  await page.locator('.council-docket-row', { hasText: 'Rimborsare titoli di Stato' }).click();
  await page.locator('.council-room-board-toggle').click();
  const card = page.locator('.council-docket-card', { hasText: 'Rimborsare titoli di Stato' }).last();
  await card.locator('button', { hasText: 'Approva' }).click();
  await expect(card.locator('button', { hasText: 'Firma' })).toBeEnabled();
  await card.locator('button', { hasText: 'Firma' }).click();
  expect(state.signs[0]).toMatchObject({ seat: 'tesoro', queueVersion: 2, quoteFingerprint: 'quote-1' });
  await expect(page.getByRole('status').filter({ hasText: 'Atto firmato' })).toBeVisible();
});
