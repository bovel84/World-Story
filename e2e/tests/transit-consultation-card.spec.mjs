/**
 * P3 — Task C: «Consultazione sui transiti» nella trattativa bilaterale.
 * ====================================================================
 *
 * La scheda vive NEL thread: termini del motore prima della replica della
 * controparte, conferma esattamente sui giorni sostenuti (o chiusura esplicita)
 * e un solo «Impegno registrato» ricavato dalla prova reale del Registro.
 *
 * Qui il browser attraversa soltanto `/api/games/:id/chats**`: nessun backend,
 * nessun provider LLM, nessuna rete esterna. Le rotte della consultazione sono
 * finte ma con il contratto JSON di B2b (più il futuro `decisionToken`), così i
 * test provano il client e non il motore.
 *
 * Porta univoca (isolata dalla 5173 del Consiglio):
 *   cd e2e && E2E_PORT=5506 node_modules/.bin/playwright test \
 *     tests/transit-consultation-card.spec.mjs
 */

import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME_ID } from '../mock-api.mjs';

const CHAT_ID = 'transiti';
const CHAT_B_ID = 'vertici';
const PLAYER_ID = 'ALPHA';
const ANCHOR = { branchId: 'branch-1', turn: 1, date: '1951-01-01', worldRevision: 1 };
const COMMAND_ANCHOR = { branchId: 'branch-1', turn: 1, worldRevision: 1 };
/** Tavolo del turno successivo: stesso ramo, ancora nuova. */
const ANCHOR_TURN_2 = { branchId: 'branch-1', turn: 2, date: '1951-02-01', worldRevision: 2 };
const COMMAND_ANCHOR_TURN_2 = { branchId: 'branch-1', turn: 2, worldRevision: 2 };

const PARTICIPANTS = [
  { id: PLAYER_ID, name: 'Italia', role: 'player', color: '#32644e' },
  { id: 'FRA', name: 'Francia', role: 'polity', color: '#335f91' },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

function message(id, role, content, seq, senderName = 'Francia') {
  return { id, role, senderName, content, turn: 1, gameDate: '1951-01-01', seq, createdAt: '2026-01-01T00:00:00Z' };
}

function chatFixture(id = CHAT_ID, subject = 'Accordo sui transiti commerciali', participants = PARTICIPANTS) {
  return {
    id, subject, polityId: 'FRA', polityName: 'Francia', polityColor: '#335f91',
    participants, unread: 0, archived: false,
    lastMessage: 'Siamo pronti a discutere i valichi.', lastMessageRole: 'polity',
    lastMessageGameDate: '1951-01-01', lastMessageAt: '2026-01-01T00:00:00Z',
  };
}

function readFixture({
  latest = null, history = [], canWrite = true, writeBlockedReason = null,
  anchor = ANCHOR, chatId = CHAT_ID,
} = {}) {
  return {
    chat: { id: chatId, counterpartyPolityId: 'FRA', counterpartyName: 'Francia' },
    playerPolityId: PLAYER_ID,
    anchor,
    canWrite,
    writeBlockedReason,
    latest,
    history,
    historyLimit: 20,
    materialEffect: false,
  };
}

function offerFixture(overrides = {}) {
  const requestedDays = overrides.requestedDays ?? 30;
  const decision = overrides.engineDecision
    ?? (overrides.state === 'countered' ? 'countered' : overrides.state === 'refused' ? 'refused' : 'accepted');
  const supportedDays = overrides.supportedDays !== undefined
    ? overrides.supportedDays
    : decision === 'refused' ? null : decision === 'countered' ? 30 : requestedDays;
  return {
    id: 'offer-1',
    state: 'offered',
    stateLabel: 'offerta',
    status: 'proposed',
    version: 1,
    requestedDays,
    supportedDays,
    selectedDays: null,
    engineDecision: decision,
    anchor: ANCHOR,
    stale: false,
    reply: {
      decision,
      requestedDays,
      supportedDays,
      reason: decision === 'refused'
        ? 'La controparte non accetta una consultazione in questa forma.'
        : `La controparte accetta ${supportedDays} giorni di consultazione.`,
    },
    commitmentId: null,
    commitment: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    decidedAt: null,
    ...overrides,
  };
}

/**
 * Mock completo del confine chat. `reads` è per chat (valore o funzione), i
 * comandi della consultazione passano dagli handler `onPropose/onConfirm/...`
 * così ogni test decide la risposta del motore. Ogni richiesta è registrata.
 */
async function installChatMock(page, options = {}) {
  const state = {
    chats: options.chats ?? [
      chatFixture(),
      chatFixture(CHAT_B_ID, 'Vertice sui valichi'),
    ],
    messages: options.messages ?? {
      [CHAT_ID]: [message('m1', 'polity', 'Siamo pronti a discutere i valichi.', 1)],
      [CHAT_B_ID]: [message('v1', 'polity', 'Il vertice resta aperto.', 1)],
    },
    reads: options.reads ?? {},
    getDelay: options.getDelay ?? {},
    onGet: options.onGet ?? null,
    onPropose: options.onPropose ?? null,
    onConfirm: options.onConfirm ?? null,
    onReject: options.onReject ?? null,
    requests: [],
  };

  await page.route(`**/games/${MOCK_GAME_ID}/chats**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body = null;
    if (method === 'POST') {
      try { body = request.postDataJSON(); } catch { body = null; }
    }
    state.requests.push({ method, path, body });

    const consultation = path.match(/\/chats\/([^/]+)\/consultation(?:\/([^/]+)\/(confirm|reject))?$/);
    if (consultation) {
      const [, chatId, offerId, verb] = consultation;
      if (!verb && method === 'GET') {
        if (state.onGet) await state.onGet({ chatId, state });
        const delay = state.getDelay[chatId];
        if (delay) await sleep(delay);
        const entry = state.reads[chatId] ?? readFixture({ chatId });
        const resolved = typeof entry === 'function' ? entry() : entry;
        if (resolved && typeof resolved.status === 'number') return json(route, resolved.body, resolved.status);
        return json(route, resolved);
      }
      const action = verb || 'propose';
      const handler = action === 'propose' ? state.onPropose
        : action === 'confirm' ? state.onConfirm : state.onReject;
      if (!handler) return json(route, { error: 'Comando non previsto dal test' }, 500);
      const result = await handler({ chatId, offerId, body, state });
      return json(route, result.body ?? result, result.status ?? 200);
    }

    const chatIdForPath = path.split('/chats/')[1]?.split('/')[0];
    if (path.endsWith('/messages') && method === 'POST') {
      const note = message(`p-${state.requests.length}`, 'player', body?.content ?? '', 90, undefined);
      const reply = message(`r-${state.requests.length}`, 'polity', 'Prendiamo nota della vostra posizione.', 91);
      state.messages[chatIdForPath] = [...(state.messages[chatIdForPath] ?? []), note, reply];
      return json(route, { message: note, reply, replies: [reply] });
    }
    if (path.endsWith('/messages')) return json(route, { messages: state.messages[chatIdForPath] ?? [] });
    if (path.endsWith('/read')) return json(route, { ok: true });
    if (path.endsWith('/auto')) return json(route, { replies: [] });
    if (path.endsWith('/archive')) {
      const chat = state.chats.find(c => c.id === chatIdForPath);
      if (chat) chat.archived = true;
      return json(route, { chat });
    }
    if (path.endsWith('/unarchive')) {
      const chat = state.chats.find(c => c.id === chatIdForPath);
      if (chat) chat.archived = false;
      return json(route, { chat });
    }
    if (method === 'GET') return json(route, { chats: state.chats });
    return json(route, { chat: state.chats[0] });
  });

  return state;
}

async function reachDiplomacy(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await expect(page.locator('.chat-item').first()).toBeVisible();
}

/** Come `reachDiplomacy`, ma apre anche la sezione Archivio (nessuna chat attiva). */
async function reachDiplomacyWithArchive(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await page.locator('.template-card').first().click();
  await page.locator('.country-list-item').first().click();
  await page.locator('.btn-play').click();
  await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await page.locator('.btn-toggle-archive').click();
  await expect(page.locator('.chat-item').first()).toBeVisible();
}

async function openThread(page, subject = 'Accordo sui transiti commerciali') {
  await page.locator('.chat-item').filter({ has: page.locator('.chat-item-name', { hasText: subject }) }).click();
  await expect(page.locator('.chat-bubble').first()).toBeVisible();
}

const card = (page) => page.locator('.consultation-card');

const consultationRequests = (state) => state.requests
  .filter(r => /\/consultation(\/|$)/.test(r.path));

const postsTo = (state, suffix) => state.requests
  .filter(r => r.method === 'POST' && r.path.endsWith(suffix));

// ── 1. Proposta, conferma esatta e prova reale ────────────────────────────

for (const width of [1280, 390]) {
  test(`proposta 30 giorni, conferma esatta e un solo «Impegno registrato» (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);
    const state = await installChatMock(page, {
      onPropose: ({ body }) => ({
        offer: offerFixture({ version: 1, requestedDays: body.requestedDays, supportedDays: body.requestedDays }),
        replayed: false,
        materialEffect: false,
      }),
      onConfirm: ({ body }) => {
        const confirmed = offerFixture({
          state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 2,
          requestedDays: 30, supportedDays: 30, selectedDays: body.selectedDays,
          commitmentId: 'commit-1',
          commitment: { id: 'commit-1', deadline: '1952-01-01', status: 'in vigore', materialEffect: false },
          decidedAt: '2026-01-02T00:00:00Z',
        });
        state.reads[CHAT_ID] = readFixture({ latest: confirmed });
        return { offer: confirmed, replayed: false, materialEffect: false };
      },
    });
    state.reads[CHAT_ID] = readFixture();

    await reachDiplomacy(page);
    await openThread(page);

    await expect(card(page)).toHaveAttribute('data-state', 'none');
    await expect(card(page).locator('.consultation-title')).toHaveText('Consultazione sui transiti');
    for (const days of ['30 giorni', '60 giorni', '90 giorni']) {
      await expect(page.getByRole('radio', { name: days })).toBeVisible();
    }

    await page.getByRole('radio', { name: '30 giorni' }).check();
    await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
    await expect(card(page)).toHaveAttribute('data-state', 'offered');
    await expect(card(page).locator('.consultation-state')).toHaveText('offerta');

    const proposes = postsTo(state, '/consultation');
    expect(proposes).toHaveLength(1);
    expect(proposes[0].body.requestedDays).toBe(30);
    expect(typeof proposes[0].body.token).toBe('string');
    expect(proposes[0].body.token.length).toBeGreaterThan(7);
    // Il client non decide controparte, esito o impegno: solo termini, token e
    // l'ancora server della lettura.
    expect(Object.keys(proposes[0].body).sort()).toEqual(['anchor', 'requestedDays', 'token']);
    expect(proposes[0].body.anchor).toEqual(COMMAND_ANCHOR);

    // Termini prima della replica della controparte, dentro la stessa scheda.
    const cardText = await card(page).innerText();
    expect(cardText.indexOf('30 giorni')).toBeLessThan(cardText.indexOf('La controparte accetta'));

    // La risposta del POST non porta `decisionToken`: il ripiego è il token
    // spedito, ammesso solo dopo aver verificato id e ancora dell'offerta.
    await page.getByRole('button', { name: /Conferma l'intesa/ }).click();
    await expect(card(page)).toHaveAttribute('data-state', 'confirmed');

    const confirms = postsTo(state, '/consultation/offer-1/confirm');
    expect(confirms).toHaveLength(1);
    expect(confirms[0].body).toEqual({
      token: proposes[0].body.token,
      version: 1,
      selectedDays: 30,
      anchor: COMMAND_ANCHOR,
    });

    await expect(page.getByText('Impegno registrato', { exact: true })).toHaveCount(1);
    await expect(card(page).locator('.consultation-receipt')).toContainText('1 gen 1952');
    await expect(card(page).locator('.consultation-receipt')).toContainText('nessun effetto materiale automatico');

    // Nessun messaggio inventato, nessun provider, nessun secondo invio.
    await expect(page.locator('.chat-bubble')).toHaveCount(1);
    expect(postsTo(state, '/messages')).toHaveLength(0);
    expect(postsTo(state, '/auto')).toHaveLength(0);
    expect(consultationRequests(state).filter(r => r.method === 'POST')).toHaveLength(2);
    await page.waitForTimeout(300);
    expect(postsTo(state, '/consultation/offer-1/confirm')).toHaveLength(1);

    if (width === 390) {
      expect(await page.locator('.chats-panel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  });
}

// ── 2. Riapertura: il token è del server, non del client ──────────────────

test('riapertura: la conferma usa il decisionToken del server sulla versione letta', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({ version: 4, decisionToken: 'tok-server-9f2' }),
      }),
    },
    onConfirm: () => ({ offer: offerFixture({ state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 5 }), replayed: false, materialEffect: false }),
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page)).toHaveAttribute('data-state', 'offered');

  await page.getByRole('button', { name: /Conferma l'intesa/ }).click();

  const confirms = postsTo(state, '/consultation/offer-1/confirm');
  expect(confirms).toHaveLength(1);
  expect(confirms[0].body.token).toBe('tok-server-9f2');
  expect(confirms[0].body.version).toBe(4);
  expect(confirms[0].body.selectedDays).toBe(30);
  // Nessuna proposta inviata da questa sessione.
  expect(postsTo(state, '/consultation')).toHaveLength(0);
});

test('riapertura senza decisionToken: nessuna conferma e nessun POST', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: { [CHAT_ID]: readFixture({ latest: offerFixture({ version: 3 }) }) },
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page)).toHaveAttribute('data-state', 'offered');

  // Senza token non si può confermare né rifiutare: il client non inventa un
  // token e non tocca la versione.
  await expect(page.getByRole('button', { name: /Conferma l'intesa/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Rifiuta' })).toBeDisabled();
  await expect(card(page).locator('.consultation-token-note')).toContainText('token');
  // Una via d'uscita onesta: riproporre i termini (nuovo token dal server).
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toBeVisible();
  expect(consultationRequests(state).filter(r => r.method === 'POST')).toHaveLength(0);
});

// ── 3. Controfferta, rifiuto, scadenza ────────────────────────────────────

test('controfferta: si conferma esattamente la durata sostenuta', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({
          state: 'countered', stateLabel: 'controfferta', version: 3,
          requestedDays: 60, supportedDays: 30, decisionToken: 'tok-counter-3',
        }),
      }),
    },
    onConfirm: () => ({ offer: offerFixture({ state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 4 }), replayed: false, materialEffect: false }),
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page).locator('.consultation-state')).toHaveText('controfferta');
  await expect(card(page).locator('.consultation-terms')).toContainText('60');
  await expect(card(page).locator('.consultation-terms')).toContainText('30');
  // Con una controfferta pendente non si apre una seconda proposta.
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);

  await page.getByRole('button', { name: /Conferma l'intesa/ }).click();
  const confirms = postsTo(state, '/consultation/offer-1/confirm');
  expect(confirms).toHaveLength(1);
  expect(confirms[0].body).toEqual({
    token: 'tok-counter-3', version: 3, selectedDays: 30, anchor: COMMAND_ANCHOR,
  });
});

test('rifiutata: nessuna conferma, si può riproporre', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({
          state: 'refused', stateLabel: 'rifiutata', version: 2,
          requestedDays: 60, engineDecision: 'refused', supportedDays: null,
        }),
      }),
    },
    onPropose: () => ({ offer: offerFixture({ id: 'offer-2', version: 1 }), replayed: false, materialEffect: false }),
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page).locator('.consultation-state')).toHaveText('rifiutata');
  await expect(page.getByRole('button', { name: /Conferma l'intesa/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rifiuta' })).toHaveCount(0);

  await page.getByRole('radio', { name: '30 giorni' }).check();
  await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
  const proposes = postsTo(state, '/consultation');
  expect(proposes).toHaveLength(1);
  // Una nuova proposta porta un token nuovo, mai quello dell'offerta rifiutata.
  expect(proposes[0].body.token).not.toBe('offer-1');
  await expect(card(page)).toHaveAttribute('data-state', 'offered');
});

test('scaduta: nessuna conferma sulla vecchia versione, nuova proposta con token nuovo', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({
          state: 'stale', stateLabel: 'scaduta', version: 6, stale: true, decisionToken: 'tok-old-6',
        }),
      }),
    },
    onPropose: () => ({ offer: offerFixture({ id: 'offer-7', version: 1 }), replayed: false, materialEffect: false }),
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page).locator('.consultation-state')).toHaveText('scaduta');
  await expect(page.getByRole('button', { name: /Conferma l'intesa/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rifiuta' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
  const proposes = postsTo(state, '/consultation');
  expect(proposes).toHaveLength(1);
  expect(proposes[0].body.token).not.toBe('tok-old-6');
  expect(proposes[0].body.anchor).toEqual(COMMAND_ANCHOR);
});

// ── 4. Prova reale o assente: mai uno stato dedotto ──────────────────────

test('prova assente: niente «Impegno registrato», etichetta esplicita', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({
          state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 2,
          selectedDays: 30, commitmentId: 'commit-ghost', commitment: 'unknown',
        }),
      }),
    },
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page)).toHaveAttribute('data-state', 'confirmed');
  await expect(page.getByText('Impegno registrato', { exact: true })).toHaveCount(0);
  await expect(card(page).locator('.consultation-receipt')).toContainText(/Prova dell.?impegno non disponibile/);
  await expect(card(page).locator('.consultation-receipt')).toContainText('nessun effetto materiale automatico');
  // Senza prova non si deduce né la scadenza né una nuova proposta.
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);
});

// ── 5. Archiviato, server vecchio, gruppo, strict ────────────────────────

test('thread archiviato durante la lettura: la consultazione diventa sola lettura', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: { [CHAT_ID]: readFixture() },
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toBeVisible();

  await page.locator('.chat-thread-details summary').click();
  await page.locator('.btn-chat-archive').click();
  await expect(page.locator('.chat-archived-banner')).toBeVisible();

  await expect(card(page).locator('.consultation-blocked')).toContainText('archiviata');
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '30 giorni' })).toHaveCount(0);
  // Nessun comando è stato inviato dalla scheda.
  expect(consultationRequests(state).filter(r => r.method === 'POST')).toHaveLength(0);
});

test('thread già archiviato: la storia confermata resta leggibile, senza comandi', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);
  const confirmed = offerFixture({
    state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 2,
    selectedDays: 30, commitmentId: 'commit-archived', decisionToken: null,
    commitment: { id: 'commit-archived', deadline: '1952-01-01', status: 'in vigore', materialEffect: false },
  });
  const state = await installChatMock(page, {
    chats: [chatFixture(CHAT_ID, 'Accordo sui transiti commerciali', PARTICIPANTS)],
    reads: {
      [CHAT_ID]: readFixture({
        latest: confirmed, canWrite: false, writeBlockedReason: 'chat_archived',
      }),
    },
  });
  state.chats[0].archived = true;

  await reachDiplomacyWithArchive(page);
  await openThread(page);

  await expect(card(page)).toHaveAttribute('data-state', 'confirmed');
  // La prova reale resta visibile: l'archivio non cancella la storia.
  await expect(page.getByText('Impegno registrato', { exact: true })).toHaveCount(1);
  await expect(card(page).locator('.consultation-blocked')).toContainText('archiviata');
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Conferma l'intesa/ })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '30 giorni' })).toHaveCount(0);
  // La lettura calda è avvenuta davvero, una volta sola.
  expect(consultationRequests(state)).toHaveLength(1);
  expect(consultationRequests(state)[0].method).toBe('GET');
  expect(consultationRequests(state).filter(r => r.method === 'POST')).toHaveLength(0);
});

test('server precedente: avviso cortese, nessuna scheda e nessuna proposta', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const state = await installChatMock(page, {
    reads: { [CHAT_ID]: { status: 404, body: { error: 'Not found' } } },
  });

  await reachDiplomacy(page);
  await openThread(page);

  await expect(page.locator('.consultation-unavailable')).toContainText('versione del server');
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);
  expect(consultationRequests(state).filter(r => r.method === 'POST')).toHaveLength(0);
});

test('chat di gruppo: avviso cortese e nessuna lettura della consultazione', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);
  const groupParticipants = [
    { id: PLAYER_ID, name: 'Italia', role: 'player', color: '#32644e' },
    { id: 'FRA', name: 'Francia', role: 'polity', color: '#335f91' },
    { id: 'DEU', name: 'Germania', role: 'polity', color: '#111111' },
  ];
  const state = await installChatMock(page, {
    chats: [chatFixture(CHAT_ID, 'Accordo sui transiti commerciali', groupParticipants)],
  });

  await reachDiplomacy(page);
  await openThread(page);

  await expect(page.locator('.consultation-unavailable')).toContainText('due nazioni');
  await expect(card(page)).toHaveCount(0);
  expect(consultationRequests(state)).toHaveLength(0);
});

test('mondo strict: la storia reale resta leggibile, senza comandi', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  const confirmed = offerFixture({
    state: 'confirmed', stateLabel: 'confermata', status: 'confirmed', version: 2,
    selectedDays: 30, commitmentId: 'commit-strict',
    commitment: { id: 'commit-strict', deadline: '1952-01-01', status: 'in vigore', materialEffect: false },
  });
  await installChatMock(page, {
    reads: { [CHAT_ID]: readFixture({ latest: confirmed, canWrite: false, writeBlockedReason: 'strict_world' }) },
  });

  await reachDiplomacy(page);
  await openThread(page);

  await expect(card(page)).toHaveAttribute('data-state', 'confirmed');
  await expect(page.getByText('Impegno registrato', { exact: true })).toHaveCount(1);
  await expect(card(page).locator('.consultation-blocked')).toContainText('strict');
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '30 giorni' })).toHaveCount(0);
});

// ── 6. Esito ignoto: retry esatto, mai un secondo invio diverso ──────────

test('esito ignoto: «Riprova» rimanda lo stesso token, una volta sola', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  let attempts = 0;
  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture(),
      [CHAT_B_ID]: readFixture({ chatId: CHAT_B_ID }),
    },
    onPropose: ({ body }) => {
      attempts += 1;
      if (attempts === 1) return { status: 500, body: { error: 'Errore interno non mostrabile' } };
      return {
        offer: offerFixture({ id: 'offer-replayed', version: 1, requestedDays: body.requestedDays }),
        replayed: true,
        materialEffect: false,
      };
    },
  });

  await reachDiplomacy(page);
  await openThread(page);
  await page.getByRole('button', { name: 'Proponi la consultazione' }).click();

  const first = postsTo(state, '/consultation');
  expect(first).toHaveLength(1);
  const token = first[0].body.token;
  const error = page.locator('.consultation-error');
  await expect(error).toContainText('Esito non verificato');
  expect(await error.innerText()).not.toContain('{');
  // Con un tentativo irrisolto la scheda non offre una seconda proposta.
  await expect(page.getByRole('button', { name: 'Proponi la consultazione' })).toHaveCount(0);

  // Il tentativo appartiene a QUESTA conversazione: un altro thread non lo mostra.
  await page.locator('.btn-chat-back').click();
  await openThread(page, 'Vertice sui valichi');
  await expect(page.locator('.consultation-error')).toHaveCount(0);
  await page.locator('.btn-chat-back').click();
  await openThread(page);
  await expect(page.locator('.consultation-error')).toContainText('Esito non verificato');

  await page.getByRole('button', { name: 'Riprova' }).click();
  await expect(card(page)).toHaveAttribute('data-state', 'offered');

  const posts = postsTo(state, '/consultation');
  expect(posts).toHaveLength(2);
  expect(posts[1].body).toEqual(first[0].body);
  await page.waitForTimeout(400);
  expect(postsTo(state, '/consultation')).toHaveLength(2);
  await expect(page.locator('.chat-bubble')).toHaveCount(1);
  expect(postsTo(state, '/messages')).toHaveLength(0);
});

// ── 7. Letture in ritardo: vince il thread aperto ────────────────────────

test('letture in ritardo scartate: la scheda resta quella del thread aperto', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);
  await installChatMock(page, {
    reads: {
      [CHAT_ID]: readFixture({
        latest: offerFixture({ state: 'refused', stateLabel: 'rifiutata', engineDecision: 'refused', supportedDays: null }),
      }),
      [CHAT_B_ID]: readFixture({
        chatId: CHAT_B_ID,
        latest: offerFixture({ id: 'offer-b', state: 'countered', stateLabel: 'controfferta', requestedDays: 60, supportedDays: 30 }),
      }),
    },
    getDelay: { [CHAT_ID]: 900 },
  });

  await reachDiplomacy(page);
  // Apre la prima chat e torna indietro prima che la lettura lenta risponda.
  await page.locator('.chat-item').filter({ has: page.locator('.chat-item-name', { hasText: 'Accordo sui transiti commerciali' }) }).click();
  await expect(page.locator('.chat-bubble').first()).toBeVisible();
  await page.locator('.btn-chat-back').click();
  await openThread(page, 'Vertice sui valichi');

  await expect(card(page)).toHaveAttribute('data-state', 'countered');
  await page.waitForTimeout(1300);
  // La lettura della chat precedente è arrivata in ritardo: non contamina il
  // thread aperto né fa comparire la sua scheda.
  await expect(card(page)).toHaveAttribute('data-state', 'countered');
  await expect(card(page).locator('.consultation-state')).toHaveText('controfferta');
  await expect(card(page)).toHaveCount(1);
});

// ── 8. Turno avanzato dopo un esito ignoto: nuovo tavolo, niente old retry ─

for (const width of [1280, 390]) {
  test(`esito ignoto e turno avanzato: nuovo scope scrivibile, nessun retry del vecchio tavolo (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    installMockApi(page);
    let advanced = false;
    let proposals = 0;
    const state = await installChatMock(page, {
      reads: {
        // La lettura calda segue il tavolo reale: solo dopo l'avanzamento il
        // server espone l'ancora del turno 2.
        [CHAT_ID]: () => readFixture({ anchor: advanced ? ANCHOR_TURN_2 : ANCHOR }),
      },
      onPropose: async ({ body }) => {
        proposals += 1;
        if (proposals === 1) {
          // Pubblicazione lenta che fallisce: l'esito resta ignoto al client.
          await sleep(700);
          return { status: 500, body: { error: 'Errore interno non mostrabile' } };
        }
        return {
          offer: offerFixture({
            id: 'offer-2', anchor: ANCHOR_TURN_2,
            requestedDays: body.requestedDays, supportedDays: body.requestedDays,
          }),
          replayed: false,
          materialEffect: false,
        };
      },
    });

    await reachDiplomacy(page);
    await openThread(page);
    await expect(card(page)).toHaveAttribute('data-state', 'none');

    await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
    await expect(page.locator('.consultation-error')).toContainText('Esito non verificato');
    const before = postsTo(state, '/consultation');
    expect(before).toHaveLength(1);
    expect(before[0].body.anchor).toEqual(COMMAND_ANCHOR);
    const oldToken = before[0].body.token;

    // Il turno avanza mentre la richiesta è ancora irrisolta: la scheda non
    // deve restare bloccata sul vecchio tentativo.
    await page.locator('.hud-advance-btn').click();
    await expect(page.locator('.time-desk-content')).toBeVisible();
    advanced = true;
    await page.locator('.time-desk-next').click();

    // Nuovo tavolo scrivibile: si propone di nuovo e il vecchio retry non c'è.
    await expect(page.getByRole('button', { name: 'Proponi la consultazione' }))
      .toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.consultation-notice')).toContainText('non è verificabile');
    await expect(page.locator('.consultation-error')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Riprova' })).toHaveCount(0);
    // Nessun secondo invio automatico della richiesta precedente.
    expect(postsTo(state, '/consultation')).toHaveLength(1);

    // La nuova proposta appartiene al nuovo scope, con un token nuovo.
    await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
    await expect(card(page)).toHaveAttribute('data-state', 'offered');

    const after = postsTo(state, '/consultation');
    expect(after).toHaveLength(2);
    expect(after[1].body.anchor).toEqual(COMMAND_ANCHOR_TURN_2);
    expect(after[1].body.token).not.toBe(oldToken);
    await page.waitForTimeout(300);
    expect(postsTo(state, '/consultation')).toHaveLength(2);
  });
}

// ── 9. POST in volo durante l'avanzamento: l'avviso resta dopo la GET ───

test('conferma in volo mentre il turno avanza: l’avviso non verificabile resta dopo la rilettura, anche con errore', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  installMockApi(page);

  let advanced = false;
  let forcedReadFails = false;
  let confirmInFlight = 0;
  let releaseConfirm;
  const confirmGate = new Promise((resolve) => { releaseConfirm = resolve; });
  // GET della consultazione trattenute dal test: la prima lettura è immediata,
  // quelle del nuovo tavolo restano in volo finché il test non decide.
  const getGates = [];
  let getCount = 0;

  const state = await installChatMock(page, {
    reads: {
      [CHAT_ID]: () => (forcedReadFails
        ? { status: 500, body: { error: 'Payload non valido', code: 'invalid_payload' } }
        : readFixture({
          anchor: advanced ? ANCHOR_TURN_2 : ANCHOR,
          latest: advanced ? null : offerFixture({ version: 1, decisionToken: 'tok-turno-1' }),
        })),
    },
    onGet: async () => {
      getCount += 1;
      if (getCount <= 1) return;
      await new Promise((resolve) => { getGates.push(resolve); });
    },
    onConfirm: async () => {
      confirmInFlight += 1;
      await confirmGate;
      // Pubblicazione lenta che fallisce: l'esito resta ignoto al client.
      return { status: 500, body: { error: 'Errore interno non mostrabile' } };
    },
    onPropose: ({ body }) => ({
      offer: offerFixture({
        id: 'offer-2', anchor: ANCHOR_TURN_2,
        requestedDays: body.requestedDays, supportedDays: body.requestedDays,
      }),
      replayed: false,
      materialEffect: false,
    }),
  });

  await reachDiplomacy(page);
  await openThread(page);
  await expect(card(page)).toHaveAttribute('data-state', 'offered');

  // La conferma è REALE e in volo: l'handler trattiene la risposta del server.
  await page.getByRole('button', { name: /Conferma l'intesa/ }).click();
  await expect.poll(() => postsTo(state, '/consultation/offer-1/confirm').length).toBe(1);
  expect(confirmInFlight).toBe(1);

  // Il turno avanza mentre il POST è ancora in volo: l'ancora cambia e la
  // lettura del nuovo tavolo parte (trattenuta dal gate).
  await page.locator('.hud-advance-btn').click();
  await expect(page.locator('.time-desk-content')).toBeVisible();
  advanced = true;
  await page.locator('.time-desk-next').click();
  await expect(page.locator('.hud-turn-badge')).toContainText('2', { timeout: 20_000 });
  await expect.poll(() => getGates.length).toBeGreaterThanOrEqual(1);

  // Il POST si risolve adesso: scope cambiato → avviso + rilettura forzata.
  releaseConfirm();
  await expect.poll(() => getGates.length).toBeGreaterThanOrEqual(2);
  const total = getGates.length;

  // Le letture del nuovo tavolo arrivano in ordine: la prima tornata ritira il
  // tentativo con l'avviso onesto; l'ultima (forzata) rinnova la proiezione e
  // fallisce.
  for (let index = 0; index < total - 1; index += 1) {
    getGates[index]();
    await page.waitForTimeout(120);
  }
  await expect(page.locator('.consultation-notice')).toContainText('non è verificabile');
  forcedReadFails = true;
  getGates[total - 1]();

  // L'avviso del tentativo ritirato resta visibile anche accanto all'errore
  // della rilettura forzata: nessuna GET successiva lo cancella.
  await expect(page.locator('.consultation-error')).toContainText('Dati della consultazione non validi');
  await expect(page.locator('.consultation-notice')).toContainText('non è verificabile');
  await page.waitForTimeout(400);
  await expect(page.locator('.consultation-notice')).toContainText('non è verificabile');
  // Il vecchio payload non è mai stato rimandato.
  expect(postsTo(state, '/consultation/offer-1/confirm')).toHaveLength(1);

  // Un comando esplicito azzera l'avviso del vecchio tentativo.
  await page.getByRole('button', { name: 'Proponi la consultazione' }).click();
  await expect(page.locator('.consultation-notice')).toHaveCount(0);
  await expect(card(page)).toHaveAttribute('data-state', 'offered');
});
