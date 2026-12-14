/**
 * La proposta arriva firmabile — rilievo dell'autore, 2026-12-14
 * =============================================================
 * «le proposte devono terminare con una proposta da firmare; adesso ci vogliono
 * troppe discussioni prima che il modello generi la proposta».
 *
 * Percorso verificato a 390 px (dove il problema si vede di più):
 *   Consulente → «Discuti questa azione» → la seduta si apre con la mossa già
 *   nella Tavola e l'atto da firmare; l'intervento del ministro aggiunge la sua
 *   misura alla STESSA bozza, senza «Prepara bozza comune» e senza una fase di
 *   redazione in più. Solo la firma inserisce l'atto nel registro.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud, openGovernment, openBoard, ask, waitSignEnabled } from './helpers/government.mjs';

test.use({ viewport: { width: 390, height: 844 }, trace: 'off', screenshot: 'off', video: 'off' });

const move = {
  title: 'Convogli scortati',
  content: 'Finanziare convogli scortati verso i porti del nord con la copertura già stanziata.',
};

test('la mossa del Consulente apre una seduta con l’atto già da firmare', async ({ page }) => {
  const requests = [];
  installMockApi(page);
  // Un Consulente con una mossa concreta: è il caso in cui il Presidente ha già
  // scelto la direzione e non deve discutere per farla comparire.
  await page.route(`**/api/games/${MOCK_GAME_ID}/advisor/context`, route => route.fulfill({ json: {
    reply: 'Presidente, la copertura alimentare è di 0,8 mesi: è il dato che richiede più attenzione oggi.',
    issues: [{
      id: 'issue-food-1', title: 'Approvvigionamento alimentare',
      question: 'Come garantiamo l’approvvigionamento nei prossimi mesi?',
      options: [move],
      verifiedFacts: [], suggestedMinisters: ['interno', 'tesoro'], origin: 'advisor',
      sourceRefs: [], createdDate: '1951-03-01',
    }],
    situations: [],
  } }));
  const minister = `**/api/games/${MOCK_GAME_ID}/government/minister/`;
  await page.route(`${minister}*/opening`, route => route.fulfill({ json: {
    reply: 'Presidente, la questione è sul tavolo: dica come procedere.', seat: 'interno',
  } }));
  await page.route(`${minister}*/stream`, route => {
    const body = route.request().postDataJSON();
    const seat = /minister\/([^/]+)\/stream/.exec(route.request().url())[1];
    requests.push({ seat, phase: body.council?.phase });
    // Il ministro chiude con la PROPRIA misura: la bozza deve accoglierla da
    // sola, accanto all'articolo della mossa scelta dal Presidente.
    return route.fulfill({ status: 200, contentType: 'text/plain', body:
      'Presidente, aggiungo una misura: prima di nuove spese leggiamo i depositi esistenti.\n'
      + '```decision\n{"op":"update-proposal","changes":[{"label":"Depositi esistenti","value":"ricognizione dei depositi prima di nuove spese","source":"minister"}]}\n```',
    });
  });

  await reachHud(page);
  await openGovernment(page);
  // La questione è una card compatta: si apre, poi si sceglie la mossa.
  await page.getByRole('region', { name: 'Questione: Approvvigionamento alimentare' }).getByRole('group').click();
  await page.getByRole('button', { name: 'Discuti al Consiglio: Convogli scortati' }).click();

  const room = page.locator('.council-room');
  await expect(room).toBeVisible({ timeout: 10_000 });
  await expect(room.locator('.council-room-topic')).toHaveText('Approvvigionamento alimentare');

  // [1] La bozza c'è SUBITO: nessun clic su «Prepara bozza comune».
  await openBoard(page);
  const draft = page.locator('.act-draft');
  await expect(draft).toBeVisible();
  await expect(draft).toContainText('Art. 1');
  await expect(draft).toContainText('Convogli scortati');
  await expect(draft).toContainText('porti del nord');
  await expect(draft).not.toContainText('si definirà in seduta');
  await waitSignEnabled(page);
  // Il foglio mobile copre il composer: si torna al Consiglio per intervenire.
  await page.keyboard.press('Escape');
  await expect(page.locator('.council-room-board')).toHaveCount(0);

  // [2] L'intervento del ministro entra nella STESSA bozza, senza redazione.
  await ask(page, 'Come procediamo con l’approvvigionamento?');
  await openBoard(page);
  await expect(draft).toContainText('Art. 2');
  await expect(draft).toContainText('Depositi esistenti');
  await expect(draft).toContainText('Convogli scortati');
  expect(requests.filter(request => request.phase === 'drafting')).toEqual([]);

  // [3] Solo la firma del Presidente registra l'atto.
  await waitSignEnabled(page);
  await page.getByRole('button', { name: 'Firma l’atto', exact: true }).click();
  await expect(draft).toHaveAttribute('data-state', 'queued');
});
