/**
 * P0.1b — Il confine della risposta del Governo, verificato nel browser.
 * =====================================================================
 * Il server rifiuta una risposta che è solo materiale tecnico con un 502
 * `minister_unavailable` (ragione `unusable_reply`) e non salva nulla. Qui si
 * verifica il contratto visibile della Sala del Consiglio a desktop e 390 px:
 *  - nessun dettaglio tecnico o corpo del provider arriva a schermo;
 *  - «Riprova» riprende SOLO la sedia fallita, senza duplicare il messaggio del
 *    Presidente e senza perdere gli interventi già conclusi;
 *  - la risposta sana successiva — prosa nativa con un blocco `decision` valido —
 *    resta leggibile e la direttiva arriva alla Tavola.
 *
 * La rotta è mockata (nessun backend, nessun provider), come nel resto della
 * suite E2E; la normalizzazione dell'involucro è verificata nella rotta vera in
 * `backend-nest/tests/minister-reply-envelope.test.ts`.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME_ID } from '../mock-api.mjs';
import {
  reachHud, openCouncilRoom, replies, presidentMessages, send, waitIdle, openBoard,
} from './helpers/government.mjs';

const ministerPath = `/api/games/${MOCK_GAME_ID}/government/minister/`;
const greeting = 'La cassa regge, ma il margine si assottiglia.';
const prose = 'Il Tesoro è prudente sull’avanzo. Prima di spenderlo guarderei il debito: terrei un margine per domani.';

/** Prosa nativa + direttiva valida: deve restare identica e aggiornare la Tavola. */
function decision(source) {
  return `\n\`\`\`decision\n${JSON.stringify({
    op: 'update-proposal',
    objective: 'Usare l’avanzo',
    changes: ['Debito', 'Investimenti'].map(label => ({
      label, kind: 'allocation', sharePct: 50, source,
    })),
    unresolvedQuestions: ['Quali investimenti?'],
  })}\n\`\`\``;
}

/** Chiude la Tavola su desktop (drawer) e a 390 px (bottom sheet). */
async function dismissBoard(page) {
  if (await page.locator('.council-room-sheet-back').count()) await page.locator('.council-room-sheet-back').click();
  else if (await page.locator('.council-room-drawer-close').count()) await page.locator('.council-room-drawer-close').click();
  else await page.locator('.council-room-board-toggle').click();
  await expect(page.locator('.council-room-board')).toHaveCount(0);
}

for (const width of [1280, 390]) {
  test(`P0.1b risposta illeggibile: errore italiano e ripresa senza doppioni a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);

    let attempts = 0;
    const bodies = [];
    await page.route(`**${ministerPath}*/opening`, route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        reply: greeting, seat: 'tesoro', narrativeOnly: true, persistMemory: false, allowDirectives: false,
      }),
    }));
    await page.route(`**${ministerPath}*/stream`, async route => {
      attempts += 1;
      bodies.push(route.request().postDataJSON());
      if (attempts === 1) {
        // Il confine ha rifiutato la risposta: nessun testo, nessuna direttiva.
        await route.fulfill({
          status: 502, contentType: 'application/json',
          body: JSON.stringify({ error: 'minister_unavailable', reason: 'unusable_reply', seat: 'tesoro' }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'text/plain', body: prose + decision('minister') });
    });

    await reachHud(page);
    await openCouncilRoom(page, 'tesoro');
    await expect(replies(page)).toHaveCount(1);
    expect(attempts).toBe(0);

    await send(page, 'Possiamo spendere l’avanzo?');
    await waitIdle(page);

    // 1. Errore operativo italiano, senza corpo del provider né dettagli tecnici.
    const failure = page.locator('.council-room-failure');
    await expect(failure).toBeVisible();
    await expect(failure).toContainText(/non riesce a intervenire/i);
    const failureText = await failure.innerText();
    for (const technical of ['minister_unavailable', 'unusable_reply', '{"message"', 'LLM', 'provider', '{', '}']) {
      expect(failureText).not.toContain(technical);
    }

    // 2. Un intervento fallito non diventa un intervento: nessuna bolla vuota,
    //    nessun messaggio del Presidente duplicato.
    await expect(replies(page)).toHaveCount(1);
    await expect(presidentMessages(page)).toHaveCount(1);

    // 3. «Riprova» chiede di nuovo solo la sedia fallita.
    await failure.getByRole('button', { name: /Riprova/i }).click();
    await expect(replies(page)).toHaveCount(2);
    await waitIdle(page);
    await expect(page.locator('.council-room-failure')).toHaveCount(0);
    await expect(presidentMessages(page)).toHaveCount(1);
    expect(attempts).toBe(2);
    // Il retry non rimanda la domanda del Presidente: stesso testo, nessun doppione.
    expect(bodies[1].message).toBe(bodies[0].message);

    // 4. La prosa resta naturale: nessun involucro, nessun blocco tecnico a schermo.
    const reply = replies(page).last();
    await expect(reply).toContainText('Il Tesoro è prudente sull’avanzo.');
    const replyText = await reply.innerText();
    for (const technical of ['{"message"', '```decision', 'sharePct', 'unusable_reply']) {
      expect(replyText).not.toContain(technical);
    }

    // 5. La direttiva valida della risposta sana arriva alla Tavola.
    await openBoard(page);
    await expect(page.locator('.council-board-measure[data-source="minister"]')).toHaveCount(2);
    await dismissBoard(page);

    // 6. A 390 px il filo non sfonda in orizzontale.
    expect(await page.locator('.council-room').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });
}
