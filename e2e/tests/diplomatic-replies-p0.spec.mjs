/**
 * P0.1a — Repliche diplomatiche leggibili e ripresa sicura.
 *
 * Mock solo il confine che il browser attraversa davvero: le chiamate
 * `/api/games/:id/chats**`. Il 424 riproduce il corpo tecnico del provider
 * (che la UI non deve mostrare); la nota del giocatore resta persistita dal
 * server finto, quindi «Riprova» deve chiedere una nuova replica senza
 * duplicare la nota.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME_ID } from '../mock-api.mjs';

for (const width of [1280, 390]) test(`P0.1a due repliche pulite e ripresa senza doppioni a ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  installMockApi(page);

  const participants = [
    { id: 'ALPHA', name: 'Italia', role: 'player', color: '#32644e' },
    { id: 'FRA', name: 'Francia', role: 'polity', color: '#335f91' },
  ];
  const messages = [
    { id: 'm1', role: 'polity', senderName: 'Francia', gameDate: '1951-02-01', seq: 1,
      content: 'Accettiamo i transiti civili. Attendiamo una proposta sulle verifiche.' },
  ];
  const chat = {
    id: 'transiti', subject: 'Accordo sui transiti commerciali',
    polityId: 'FRA', polityName: 'Francia', polityColor: '#335f91',
    participants, unread: 0, lastMessage: messages[0].content, lastMessageGameDate: '1951-02-01',
    lastMessageRole: 'polity',
  };
  let failNext = true;
  let playerNotes = 0;
  let providerBodies = 0;

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.method() === 'POST' ? (req.postDataJSON() || {}) : {};
    let status = 200;
    let result;

    if (path.endsWith('/messages') && req.method() === 'POST') {
      // Il server reale scrive la nota del giocatore PRIMA di chiedere la replica.
      const message = { id: `p${++playerNotes}`, role: 'player', content: body.content, gameDate: '1951-02-01', seq: messages.length + 1 };
      messages.push(message);
      if (failNext) {
        failNext = false;
        providerBodies += 1;
        status = 424;
        result = { error: 'LLM (openai): 500 upstream {"secret":"sk-live-should-not-appear"} at provider.generate' };
      } else {
        const reply = { id: `r${playerNotes}`, role: 'polity', senderName: 'Francia', gameDate: '1951-02-01', seq: messages.length + 1,
          content: 'Le verifiche congiunte sono accettabili: concordiamo i controlli al valico.' };
        messages.push(reply);
        result = { message, reply, replies: [reply] };
      }
    } else if (path.endsWith('/auto')) {
      // «Riprova» dopo una nota registrata: nessuna nuova nota del giocatore.
      const reply = { id: `r${playerNotes}-retry`, role: 'polity', senderName: 'Francia', gameDate: '1951-02-01', seq: messages.length + 1,
        content: 'Confermiamo la nostra disponibilità: attendiamo la data del vertice.' };
      messages.push(reply);
      result = { replies: [reply] };
    } else if (path.endsWith('/read')) {
      result = { ok: true };
    } else if (path.endsWith('/messages')) {
      result = { messages };
    } else if (!req.method() || req.method() === 'GET') {
      result = { chats: [{ ...chat, lastMessage: messages[messages.length - 1].content, lastMessageRole: messages[messages.length - 1].role }] };
    } else {
      result = { chat };
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(result) });
  });

  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await page.locator('.chat-item').first().click();
  await expect(page.locator('.chat-bubble')).toHaveCount(1);

  // Primo invio: la nota resta registrata, la replica no. Il corpo del
  // provider non deve arrivare a schermo.
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill('Riapriamo i transiti civili.');
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(2);
  const alert = page.locator('.chat-error').first();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/nota è stata registrata/i);
  const alertText = await alert.innerText();
  expect(alertText).not.toContain('LLM');
  expect(alertText).not.toContain('sk-live');
  expect(alertText).not.toContain('{');
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  expect(providerBodies).toBe(1);

  // «Riprova» usa la continuazione: nuova replica, nessuna nota doppia.
  await page.getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(3);
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  await expect(page.locator('.chat-bubble').last()).toContainText('attendiamo la data del vertice');
  await expect(page.locator('.chat-error')).toHaveCount(0);

  // Secondo invio sano: due repliche pulite in totale, nessun involucro JSON.
  await composer.fill('Confermate le condizioni di verifica?');
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(5);
  await expect(page.locator('.chat-bubble.polity')).toHaveCount(3);
  await expect(page.locator('.chat-bubble.player')).toHaveCount(2);
  for (const bubble of await page.locator('.chat-bubble').allInnerTexts()) {
    expect(bubble).not.toContain('{"message"');
    expect(bubble).not.toContain('\\n');
  }
  expect(await page.locator('.chats-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

// ── P0.1a fix round 1 ────────────────────────────────────────────────────────
// (1) «Prosegui dialogo» non espone il corpo del provider; (2) nell'elenco non
// esiste un «Riprova» senza chat attiva; (3) un esito ignoto viene riconciliato
// con testo e ID registrati, senza duplicare la nota e senza perdere un testo
// digitato in autonomia.

async function openDiplomaticChat(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await page.locator('.chat-item').first().click();
}

function diplomaticFixture() {
  const participants = [
    { id: 'ALPHA', name: 'Italia', role: 'player', color: '#32644e' },
    { id: 'FRA', name: 'Francia', role: 'polity', color: '#335f91' },
  ];
  const messages = [
    { id: 'm1', role: 'polity', senderName: 'Francia', gameDate: '1951-02-01', seq: 1,
      content: 'Accettiamo i transiti civili. Attendiamo una proposta sulle verifiche.' },
  ];
  const chat = {
    id: 'transiti', subject: 'Accordo sui transiti commerciali',
    polityId: 'FRA', polityName: 'Francia', polityColor: '#335f91',
    participants, unread: 0, lastMessage: messages[0].content, lastMessageGameDate: '1951-02-01',
    lastMessageRole: 'polity',
  };
  return { messages, chat };
}

const PROVIDER_BODY = 'LLM (openai): 500 upstream {"secret":"sk-live-should-not-appear"} at provider.generate';

test('P0.1a «Prosegui dialogo» fallito non espone il provider e riprova a proseguire', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();
  const autoBodies = [];
  let autoFailures = 1;

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const body = method === 'POST' ? (req.postDataJSON() || {}) : {};
    if (path.endsWith('/auto')) {
      autoBodies.push(body);
      if (autoFailures > 0) {
        autoFailures -= 1;
        await route.fulfill({ status: 424, contentType: 'application/json',
          body: JSON.stringify({ error: PROVIDER_BODY }) });
        return;
      }
      const reply = { id: 'r-auto', role: 'polity', senderName: 'Francia', gameDate: '1951-02-01',
        seq: messages.length + 1, content: 'Proseguiamo: proponiamo un vertice a Parigi.' };
      messages.push(reply);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ replies: [reply] }) });
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  await expect(page.locator('.chat-bubble')).toHaveCount(1);
  await page.getByRole('button', { name: 'Partecipanti e opzioni' }).click();
  await page.getByRole('button', { name: 'Prosegui dialogo' }).click();

  const alert = page.locator('.chat-error').first();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/nazioni non hanno completato il dialogo/i);
  const alertText = await alert.innerText();
  expect(alertText).not.toContain('LLM');
  expect(alertText).not.toContain('sk-live');
  expect(alertText).not.toContain('{');
  await expect(alert.getByRole('button', { name: 'Riprova' })).toBeVisible();

  await alert.getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(2);
  await expect(page.locator('.chat-bubble').last()).toContainText('vertice a Parigi');
  await expect(page.locator('.chat-error')).toHaveCount(0);
  expect(autoBodies).toHaveLength(2);
  expect(autoBodies[1].exchanges).toBe(1);
  expect(autoBodies[1].replyToLastPlayer).toBeFalsy();
});

test('P0.1a l’elenco chat non mostra un «Riprova» senza chat attiva', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.endsWith('/messages') && method === 'POST') {
      const body = req.postDataJSON() || {};
      messages.push({ id: 'p1', role: 'player', content: body.content, gameDate: '1951-02-01', seq: 2 });
      await route.fulfill({ status: 424, contentType: 'application/json',
        body: JSON.stringify({ error: PROVIDER_BODY }) });
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill('Riapriamo i transiti civili.');
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/nota è stata registrata/i);

  await page.getByRole('button', { name: 'Torna alle conversazioni' }).click();
  await expect(page.locator('.chats-list')).toBeVisible();
  await expect(page.locator('.chat-error')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Riprova' })).toHaveCount(0);
});

test('P0.1a esito ignoto: riconcilia la nota consegnata senza duplicarla e senza rispedire', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();
  const autoBodies = [];
  let postNotes = 0;
  let failNextGet = false;
  const note = 'Riapriamo i transiti civili.';

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.endsWith('/messages') && method === 'POST') {
      const body = req.postDataJSON() || {};
      postNotes += 1;
      // Il server reale scrive la nota PRIMA di chiedere la replica; il client
      // perde l'HTTP e non può sapere se è andata a buon fine.
      messages.push({ id: `p${postNotes}`, role: 'player', content: body.content,
        gameDate: '1951-02-01', seq: messages.length + 1 });
      failNextGet = true;
      await route.abort('failed');
      return;
    }
    if (path.endsWith('/auto')) {
      autoBodies.push(req.postDataJSON() || {});
      const reply = { id: 'r-retry', role: 'polity', senderName: 'Francia', gameDate: '1951-02-01',
        seq: messages.length + 1, content: 'Confermiamo la nostra disponibilità ai controlli congiunti.' };
      messages.push(reply);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ replies: [reply] }) });
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      if (failNextGet) {
        failNextGet = false;
        await route.fulfill({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ error: 'verifica temporaneamente non disponibile' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill(note);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();

  const alert = page.locator('.chat-error').first();
  await expect(alert).toContainText(/Esito non verificabile/i);
  await expect(composer).toHaveValue(note);
  await expect(page.getByRole('button', { name: 'Invia messaggio' })).toBeDisabled();
  expect(postNotes).toBe(1);

  // Riconciliazione: la nota è sul server, quindi si toglie solo quella bozza.
  await alert.getByRole('button', { name: 'Riprova' }).click();
  await expect(alert).toContainText(/nota è stata registrata/i);
  await expect(composer).toHaveValue('');
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  await expect(page.locator('.chat-bubble.player')).toHaveText(note);
  expect(postNotes).toBe(1);

  // Riprova = una sola replica sul testo esatto, nessuna nuova nota.
  await alert.getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(3);
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  await expect(page.locator('.chat-error')).toHaveCount(0);
  expect(postNotes).toBe(1);
  expect(autoBodies).toHaveLength(1);
  expect(autoBodies[0]).toMatchObject({ exchanges: 1, replyToLastPlayer: true });
});

test('P0.1a esito ignoto: un testo digitato in autonomia non viene cancellato', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();
  let postNotes = 0;
  let failNextGet = false;
  const note = 'Riapriamo i transiti civili.';

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.endsWith('/messages') && method === 'POST') {
      postNotes += 1;
      messages.push({ id: `p${postNotes}`, role: 'player', content: (req.postDataJSON() || {}).content,
        gameDate: '1951-02-01', seq: messages.length + 1 });
      failNextGet = true;
      await route.abort('failed');
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      if (failNextGet) {
        failNextGet = false;
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"retry"}' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill(note);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/Esito non verificabile/i);

  const independent = 'Preparo intanto una nota diversa.';
  await composer.fill(independent);
  await page.locator('.chat-error').first().getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-bubble.player')).toHaveText(note);
  await expect(composer).toHaveValue(independent);
  expect(postNotes).toBe(1);
});

test('P0.1a esito ignoto: una bozza confermata non inviata torna nel composer e si invia una sola volta', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();
  let postNotes = 0;
  let failNextGet = false;
  const note = 'Riapriamo i transiti civili.';

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.endsWith('/messages') && method === 'POST') {
      const body = req.postDataJSON() || {};
      postNotes += 1;
      // Primo tentativo: la nota NON viene accettata dal server.
      if (postNotes === 1) {
        failNextGet = true;
      await route.abort('failed');
        return;
      }
      const message = { id: `p${postNotes}`, role: 'player', content: body.content,
        gameDate: '1951-02-01', seq: messages.length + 1 };
      messages.push(message);
      const reply = { id: `r${postNotes}`, role: 'polity', senderName: 'Francia',
        gameDate: '1951-02-01', seq: messages.length + 1,
        content: 'Accettiamo i controlli congiunti al valico.' };
      messages.push(reply);
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ message, reply, replies: [reply] }) });
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      if (failNextGet) {
        failNextGet = false;
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"retry"}' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill(note);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/Esito non verificabile/i);

  await page.locator('.chat-error').first().getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/non inviato/i);
  await expect(composer).toHaveValue(note);

  await page.locator('.chat-error').first().getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-bubble')).toHaveCount(3);
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  await expect(page.locator('.chat-bubble.player')).toHaveText(note);
  await expect(page.locator('.chat-error')).toHaveCount(0);
  expect(postNotes).toBe(2);
});

test('P0.1a esito ignoto: un nuovo turno non sblocca il composer né duplica la nota', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const { messages, chat } = diplomaticFixture();
  const note = 'Riapriamo i transiti civili.';
  let postNotes = 0;
  let failNextGet = false;

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path.endsWith('/messages') && method === 'POST') {
      const body = req.postDataJSON() || {};
      postNotes += 1;
      // Come il server reale, la nota viene scritta prima della replica; qui
      // il client perde l'HTTP e anche il primo controllo della cronologia.
      messages.push({ id: `p${postNotes}`, role: 'player', content: body.content,
        gameDate: '1951-01-01', seq: messages.length + 1 });
      failNextGet = true;
      await route.abort('failed');
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      if (failNextGet) {
        failNextGet = false;
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"retry"}' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [{ ...chat, lastMessage: messages[messages.length - 1].content,
        lastMessageRole: messages[messages.length - 1].role }] }) });
  });

  await openDiplomaticChat(page);
  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill(note);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/Esito non verificabile/i);
  await expect(composer).toHaveValue(note);
  await expect(page.getByRole('button', { name: 'Invia messaggio' })).toBeDisabled();
  expect(postNotes).toBe(1);

  // Un nuovo turno avanza la generazione dei comandi mentre la chat resta
  // aperta: l'esito dell'invio è ancora ignoto, non è diventato «sicuro».
  await page.locator('.hud-advance-btn').click();
  await expect(page.locator('.time-desk-content')).toBeVisible();
  await page.locator('.time-desk-next').click();
  await expect(page.locator('.time-desk-content')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.hud-turn-badge')).toContainText('TURNO 2');

  // Il composer resta protetto: nessun invio alla cieca dopo il cambio turno.
  await expect(composer).toHaveValue(note);
  await expect(page.getByRole('button', { name: 'Invia messaggio' })).toBeDisabled();
  expect(postNotes).toBe(1);

  // «Riprova» interroga il thread autorevole: la nota era già registrata,
  // quindi esce dal composer e non viene mai rispedita.
  await page.locator('.chat-error').first().getByRole('button', { name: 'Riprova' }).click();
  await expect(page.locator('.chat-error').first()).toContainText(/nota è stata registrata/i);
  await expect(composer).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Invia messaggio' })).toBeDisabled();
  await expect(page.locator('.chat-bubble.player')).toHaveCount(1);
  expect(postNotes).toBe(1);
});

// ── P0.1a — fix finale: l'invio in corso resta della chat che lo ha avviato ──
// Un esito che arriva mentre il giocatore ha aperto un'altra conversazione non
// deve portare la bozza, l'avviso o il «Riprova» di A nel composer di B: il
// thread di A si aggiorna comunque, il guard irrisolto resta per chat e un
// clic su B spedisce solo il testo di B.
test('P0.1a il cambio chat durante un invio non porta la bozza di A nel composer di B', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);

  const participantsA = [
    { id: 'ALPHA', name: 'Italia', role: 'player', color: '#32644e' },
    { id: 'FRA', name: 'Francia', role: 'polity', color: '#335f91' },
  ];
  const participantsB = [
    { id: 'ALPHA', name: 'Italia', role: 'player', color: '#32644e' },
    { id: 'GBR', name: 'Regno Unito', role: 'polity', color: '#111111' },
  ];
  const messagesA = [
    { id: 'a1', role: 'polity', senderName: 'Francia', gameDate: '1951-02-01', seq: 1,
      content: 'Accettiamo i transiti civili. Attendiamo una proposta sulle verifiche.' },
  ];
  const messagesB = [
    { id: 'b1', role: 'polity', senderName: 'Regno Unito', gameDate: '1951-01-15', seq: 1,
      content: 'Il Regno Unito attende un chiarimento sui porti del Nord.' },
  ];
  const chatA = {
    id: 'transiti', subject: 'Accordo sui transiti commerciali',
    polityId: 'FRA', polityName: 'Francia', polityColor: '#335f91',
    participants: participantsA, unread: 0, lastMessage: messagesA[0].content,
    lastMessageGameDate: '1951-02-01', lastMessageRole: 'polity',
  };
  const chatB = {
    id: 'porti', subject: 'Chiarimento sui porti',
    polityId: 'GBR', polityName: 'Regno Unito', polityColor: '#111111',
    participants: participantsB, unread: 0, lastMessage: messagesB[0].content,
    lastMessageGameDate: '1951-01-15', lastMessageRole: 'polity',
  };

  const noteA = 'Riapriamo i transiti civili.';
  const noteB = 'Parliamo dei porti del Nord.';
  const posts = [];
  let sendStarted = false;
  let releaseSend;
  const sendGate = new Promise(resolve => { releaseSend = resolve; });
  let aReads = 0;
  let reconcileDone = false;

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const body = method === 'POST' ? (req.postDataJSON() || {}) : {};
    const chatId = path.includes('/chats/transiti/') ? 'transiti'
      : path.includes('/chats/porti/') ? 'porti' : null;

    if (path.endsWith('/messages') && method === 'POST') {
      posts.push({ chatId, content: body.content });
      if (chatId === 'porti') {
        const message = { id: 'bp1', role: 'player', content: body.content, gameDate: '1951-01-15', seq: messagesB.length + 1 };
        messagesB.push(message);
        const reply = { id: 'br1', role: 'polity', senderName: 'Regno Unito', gameDate: '1951-01-15', seq: messagesB.length + 1,
          content: 'I porti del Nord restano aperti alle verifiche congiunte.' };
        messagesB.push(reply);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ message, reply, replies: [reply] }) });
        return;
      }
      // A: la nota è registrata dal server, ma l'HTTP resta in volo finché il
      // giocatore non ha già aperto B. Poi l'esito si perde.
      messagesA.push({ id: 'ap1', role: 'player', content: body.content, gameDate: '1951-02-01', seq: messagesA.length + 1 });
      sendStarted = true;
      await sendGate;
      await route.abort('failed');
      return;
    }
    if (path.endsWith('/auto')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ replies: [] }) });
      return;
    }
    if (path.endsWith('/read')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (path.endsWith('/messages')) {
      if (chatId === 'porti') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: messagesB }) });
        return;
      }
      aReads += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: messagesA }) });
      if (aReads >= 2) reconcileDone = true;
      return;
    }
    const chatWithLast = chat => ({
      ...chat,
      lastMessage: (chat.id === 'transiti' ? messagesA : messagesB).at(-1).content,
      lastMessageRole: (chat.id === 'transiti' ? messagesA : messagesB).at(-1).role,
    });
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ chats: [chatWithLast(chatA), chatWithLast(chatB)] }) });
  });

  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible();
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await page.locator('.chat-item').first().click();
  await expect(page.locator('.chat-bubble')).toHaveCount(1);

  const composer = page.getByRole('textbox', { name: 'Messaggio diplomatico' });
  await composer.fill(noteA);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect.poll(() => sendStarted).toBe(true);

  // Il giocatore torna all'elenco e apre B mentre l'invio ad A è ancora in volo.
  await page.getByRole('button', { name: 'Torna alle conversazioni' }).click();
  await page.locator('.chat-item').filter({ hasText: 'Chiarimento sui porti' }).click();
  await expect(page.locator('.chat-thread-title')).toHaveText('Chiarimento sui porti');
  await expect(composer).toHaveValue('');
  await expect(composer).toBeEnabled();
  await expect(page.locator('.chat-error')).toHaveCount(0);

  releaseSend();
  await expect.poll(() => reconcileDone).toBe(true);

  // L'esito di A arriva dopo il cambio: B resta intatto.
  await expect(composer).toHaveValue('');
  await expect(composer).toBeEnabled();
  await expect(page.locator('.chat-error')).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ chatId: 'transiti', content: noteA });

  // Un clic su B spedisce il testo di B, mai quello di A.
  await composer.fill(noteB);
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await expect(page.locator('.chat-bubble.player')).toHaveText(noteB);
  await expect(page.locator('.chat-bubble')).toHaveCount(3);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({ chatId: 'porti', content: noteB });
  expect(posts.some(post => post.chatId === 'porti' && post.content === noteA)).toBe(false);

  // Il thread di A conserva la sua nota, senza averla mai prestata a B.
  await page.getByRole('button', { name: 'Torna alle conversazioni' }).click();
  await page.locator('.chat-item').filter({ hasText: 'Accordo sui transiti commerciali' }).click();
  await expect(page.locator('.chat-bubble.player')).toHaveText(noteA);
});
