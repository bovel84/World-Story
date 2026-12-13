/**
 * WS-CONSIGLIO-INTERFACCIA — la prima proposta del Tesoro nel vero Ufficio del
 * Governo, con il vero dialogo e il vero Registro degli atti.
 * =====================================================================
 * Non si monta un componente React con props finte: si arriva al Governo dal
 * landing, si cliccano i pulsanti reali e si controllano le richieste HTTP con
 * `page.route`. Il server mock è l'unica autorità: proposta, versione, ancora,
 * coda e risposte di firma vivono qui, non nella UI.
 *
 * Copre: apertura 1280 e 390, creazione idempotente, approvazione senza firma
 * né coda, modifica salvata, firma esplicita con l'ordine nel Registro,
 * riapertura senza duplicati, rifiuto, risposta di firma persa con riconcilia-
 * zione/retry esatto, cambio di turno durante una decisione e server vecchio
 * (404) che non rompe Consulente né Consiglio.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud, openGovernment } from './helpers/government.mjs';

const API = '/api';

const CONTENT = {
  title: 'Preparare un piano di rientro del debito',
  problem:
    'Il debito pubblico è al 48% del PIL e il saldo mensile è -1,2 miliardi di dollari: '
    + 'il Tesoro deve dire come intende rientrare senza vendere beni pubblici.',
  action:
    'Chiedere al Tesoro di preparare un piano di rientro del debito: elencare leve, tempi e '
    + 'vincoli di cassa senza vendere beni pubblici né impegnare nuove spese.',
  cost: null,
  expectedEffect: null,
  risk:
    'La preparazione non riduce il debito: senza una misura successiva approvata e coperta, '
    + 'i conti restano quelli misurati.',
};

const EDITED_ACTION =
  'Chiedere al Tesoro di preparare un piano di rientro del debito entro tre mesi, '
  + 'elencando leve, tempi e vincoli di cassa.';

const WORLD_RESULT = {
  type: 'world_advanced',
  simulationId: 'mock-simulation-2',
  revision: 2,
  newTurn: 2,
  newDate: '1951-02-01',
  result: {
    simulationId: 'mock-simulation-2',
    turn: 1,
    narration: 'Il periodo passa senza crisi: la Confederazione consolida le proprie posizioni.',
    events: ['Consolidamento interno'],
    eventDetails: [],
    periodStart: '1951-01-01',
    periodEnd: '1951-02-01',
  },
};

function makeProposal({ id, turn = 1, date = '1951-01-01', worldRevision = 1, status = 'proposed', version = 1 } = {}) {
  return {
    id,
    seat: 'tesoro',
    branchId: 'branch-1',
    intentKey: 'tesoro:preparazione-rientro:debito',
    content: { ...CONTENT },
    status,
    version,
    anchor: { turn, date, worldRevision },
    createdBy: 'Tesoro',
    createdDate: date,
    changedBy: 'Tesoro',
    changedDate: date,
    actionId: null,
    queueState: null,
    outcome: 'non_verificato',
  };
}

/**
 * Server mock della proposta + coda canonica. Va installato DOPO
 * `installMockApi`: l'ultima route registrata è quella che risponde.
 */
function installCouncilServer(page, { legacy = false, seed = true } = {}) {
  const server = {
    turn: 1,
    date: '1951-01-01',
    worldRevision: 1,
    branchId: 'branch-1',
    queueVersion: 0,
    proposal: null,
    creates: 0,
    createBodies: [],
    reads: 0,
    decisions: [],
    signs: [],
    queuePosts: 0,
    queueReads: 0,
    orders: [],
    byId: new Map(),
    failSignOnce: false,
    failReadOnce: false,
    onSignBeforeReply: null,
    decisionGate: null,
    // La POST di firma è arrivata ma la risposta è trattenuta: la scheda può
    // essere smontata mentre la richiesta è ancora in volo.
    signGate: null,
    lastReadContext: null,
    // Una lettura trattenuta risponde con un'istantanea fissata: è così che si
    // riproduce una GET partita prima della firma e arrivata dopo.
    readGate: null,
    heldReads: 0,
    // La POST di firma parte ma non tocca ancora il registro (risposta persa e
    // commit rimandato): la lettura di riconciliazione trova ancora la bozza.
    deferNextSign: false,
    deferredSign: null,
  };

  /**
   * La base del vecchio server: una preparazione già registrata. Il preventivo
   * misurato e le prove del Tesoro non esistono in questa risposta — il test
   * legacy difende la lettura, non un'implicita creazione.
   */
  if (seed) {
    server.proposal = makeProposal({ id: 'proposal-turn-1' });
    server.byId.set(server.proposal.id, server.proposal);
  }

  /** Il commit «in ritardo» della POST di firma rimandata dal test. */
  server.commitDeferredSign = () => {
    const deferred = server.deferredSign;
    server.deferredSign = null;
    if (!deferred) return null;
    const proposal = server.byId.get(deferred.id);
    if (!proposal) return null;
    if (proposal.status === 'signed' && deferred.body.version === proposal.version - 1) return proposal;
    if (proposal.status !== 'approved' || deferred.body.version !== proposal.version) return null;
    server.queueVersion += 1;
    proposal.status = 'signed';
    proposal.version += 1;
    proposal.actionId = `mock-order-${server.orders.length + 1}`;
    proposal.queueState = 'pending';
    proposal.outcome = 'in_coda';
    proposal.changedDate = server.date;
    server.orders.push({ id: proposal.actionId, text: proposal.content.action });
    return proposal;
  };

  const context = () => ({
    seat: 'tesoro',
    branchId: server.branchId,
    turn: server.turn,
    date: server.date,
    worldRevision: server.worldRevision,
    queueVersion: server.queueVersion,
    proposals: server.proposal ? [server.proposal] : [],
  });

  // Collezione: solo POST di creazione. Registrata PRIMA della lettura con
  // query, che Playwright controlla per prima (ordine inverso).
  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals`, async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ status: 404, json: { error: 'Not found' } });
    const body = JSON.parse(route.request().postData() || '{}');
    server.creates += 1;
    server.createBodies.push(body);
    if (!server.proposal) {
      server.proposal = makeProposal({ id: `proposal-turn-${server.turn}`, turn: server.turn, date: server.date, worldRevision: server.worldRevision });
      server.byId.set(server.proposal.id, server.proposal);
    }
    return route.fulfill({ json: { proposal: server.proposal, created: true, queueVersion: server.queueVersion } });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals?seat=tesoro`, async route => {
    server.reads += 1;
    if (server.failReadOnce) {
      server.failReadOnce = false;
      return route.abort('failed');
    }
    server.lastReadContext = context();
    const gate = server.readGate;
    server.readGate = null;
    if (gate) {
      server.heldReads += 1;
      await gate.promise;
      return route.fulfill({ json: gate.snapshot });
    }
    return route.fulfill({ json: context() });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals/*/decision`, async route => {
    const id = route.request().url().split('/').slice(-2)[0];
    const body = JSON.parse(route.request().postData() || '{}');
    server.decisions.push(body);
    if (server.decisionGate) await server.decisionGate;
    // Il comando è ancorato al mondo in cui è partito: dopo l'avanzamento del
    // turno il server reale lo rifiuta, non lo applica al nuovo scope.
    if (body.turn !== server.turn || body.worldRevision !== server.worldRevision) {
      return route.fulfill({ status: 409, json: { error: 'Il turno o la revisione sono cambiati.', code: 'stale_anchor' } });
    }
    const proposal = server.byId.get(id);
    if (!proposal) return route.fulfill({ status: 404, json: { error: 'Proposta non trovata.', code: 'not_found' } });
    if (body.version !== proposal.version) return route.fulfill({ status: 409, json: { error: 'La proposta è cambiata: ricarica e riprova.', code: 'stale_version' } });
    if (body.decision === 'modify') {
      if (proposal.status !== 'proposed' && proposal.status !== 'approved') return route.fulfill({ status: 409, json: { error: 'Stato non compatibile', code: 'invalid_transition' } });
      proposal.content = { ...proposal.content, action: String(body.actionText) };
    } else if (body.decision === 'approve') {
      if (proposal.status !== 'proposed') return route.fulfill({ status: 409, json: { error: 'Stato non compatibile', code: 'invalid_transition' } });
      proposal.status = 'approved';
    } else {
      if (proposal.status !== 'proposed' && proposal.status !== 'approved') return route.fulfill({ status: 409, json: { error: 'Stato non compatibile', code: 'invalid_transition' } });
      proposal.status = 'rejected';
    }
    proposal.version += 1;
    proposal.changedDate = server.date;
    return route.fulfill({ json: { proposal: { ...proposal }, queueVersion: server.queueVersion } });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals/*/sign`, async route => {
    const id = route.request().url().split('/').slice(-2)[0];
    const body = JSON.parse(route.request().postData() || '{}');
    server.signs.push(body);
    const proposal = server.byId.get(id);
    if (!proposal) return route.fulfill({ status: 404, json: { error: 'Proposta non trovata.', code: 'not_found' } });
    // Istantanea della lettura PRIMA che il server applichi questa firma.
    const preSignSnapshot = JSON.parse(JSON.stringify(context()));
    // La risposta può essere trattenuta: la scheda viene smontata mentre la
    // POST è in volo (home ↔ seduta), come nel browser reale.
    if (server.signGate) await server.signGate;
    if (server.deferNextSign) {
      // Risposta persa con commit rimandato: il registro non è ancora firmato.
      server.deferNextSign = false;
      server.deferredSign = { id, body };
      return route.abort('failed');
    }
    // Replay esatto: stessa versione pre-firma, già firmata → stesso ordine.
    if (proposal.status === 'signed' && body.version === proposal.version - 1) {
      return route.fulfill({ json: { proposal: { ...proposal }, actionId: proposal.actionId, replayed: true, queueVersion: server.queueVersion } });
    }
    if (proposal.status !== 'approved') return route.fulfill({ status: 409, json: { error: 'La proposta non è in uno stato compatibile con questa azione.', code: 'invalid_transition' } });
    if (body.version !== proposal.version) return route.fulfill({ status: 409, json: { error: 'La proposta è cambiata: ricarica e riprova.', code: 'stale_version' } });
    // Il server applica PRIMA di rispondere: è il caso «risposta persa».
    server.queueVersion += 1;
    proposal.status = 'signed';
    proposal.version += 1;
    proposal.actionId = `mock-order-${server.orders.length + 1}`;
    proposal.queueState = 'pending';
    proposal.outcome = 'in_coda';
    proposal.changedDate = server.date;
    server.orders.push({ id: proposal.actionId, text: proposal.content.action });
    server.onSignBeforeReply?.(preSignSnapshot);
    if (server.failSignOnce) {
      server.failSignOnce = false;
      return route.abort('failed');
    }
    return route.fulfill({ json: { proposal: { ...proposal }, actionId: proposal.actionId, replayed: false, queueVersion: server.queueVersion } });
  });

  // Coda canonica della partita: la stessa che alimenta il Registro degli atti.
  // La firma NON passa da qui (nessun POST): il server mock la accoda da sé.
  page.route(`**${API}/games/${MOCK_GAME_ID}/actions/queue`, async route => {
    if (route.request().method() !== 'GET') {
      server.queuePosts += 1;
      return route.fulfill({ status: 409, json: { error: 'La scheda non deve accodare dal client', code: 'unexpected_queue_post' } });
    }
    server.queueReads += 1;
    return route.fulfill({ json: { pendingActions: server.orders } });
  });

  // Il turno avanza dal vero pulsante «Avanza». Lo stesso ramo conserva la
  // proposta già nel journal: il nuovo scope la rilegge, non la ricrea. Un
  // archivio vuoto è un caso separato, con mock diretto.
  // La lettura della partita riflette lo stesso turno: il mock condiviso non
  // conosce questo risultato e altrimenti riporterebbe la UI al turno 1.
  page.route(`**${API}/games/${MOCK_GAME_ID}`, route => route.fulfill({
    json: { ...MOCK_GAME, currentTurn: server.turn, currentDate: server.date, worldRevision: server.worldRevision },
  }));

  page.route(`**${API}/games/${MOCK_GAME_ID}/simulation-jobs/mock-advance-job/result`, async route => {
    server.turn = 2;
    server.date = '1951-02-01';
    server.worldRevision = 2;
    return route.fulfill({ json: WORLD_RESULT });
  });

  if (legacy) {
    // Server precedente al registro: la lettura non esiste.
    page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals?seat=tesoro`, route =>
      route.fulfill({ status: 404, json: { error: 'Not found' } }));
  }

  return server;
}

async function openGovernmentWithProposal(page, options = {}) {
  installMockApi(page);
  const server = installCouncilServer(page, options);
  await reachHud(page);
  await openGovernment(page);
  return server;
}

const card = page => page.locator('.council-proposal-card');

test.describe('Governo 1280 — proposta collegata, firma separata', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('apre la prima proposta, approva senza firmare, salva, firma e la ritrova dopo la riapertura', async ({ page }) => {
    const server = await openGovernmentWithProposal(page);

    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-proposal-id', 'proposal-turn-1');
    await expect(proposal.locator('.council-proposal-title')).toHaveText(CONTENT.title);
    await expect(proposal).toContainText(CONTENT.problem);
    await expect(proposal).toContainText(CONTENT.action);
    await expect(proposal).toContainText(CONTENT.risk);

    // Costo ed effetto non misurati: la scheda lo dice, non inventa lo zero.
    const unknown = proposal.locator('.council-proposal-facts dd[data-unknown="true"]');
    await expect(unknown).toHaveCount(2);
    await expect(unknown.nth(0)).toHaveText('Non misurato: la proposta non dichiara un costo.');
    await expect(unknown.nth(1)).toHaveText('Non misurato: la proposta non dichiara un effetto atteso.');

    // La preparazione già registrata resta leggibile: il client non crea la
    // vecchia proposta implicita quando il server non espone il preventivo.
    expect(server.creates).toBe(0);
    expect(server.createBodies).toEqual([]);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta in attesa');
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance'))
      .toHaveText('Favorevole — proposta il 01/01/1951');
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"]')).toHaveAttribute('data-proposal-status', 'proposed');

    // Approva: compare la bozza modificabile. NIENTE firma, NIENTE coda.
    const queuePostsBefore = server.queuePosts;
    const queueReadsBefore = server.queueReads;
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.locator('#council-proposal-action')).toBeVisible();
    await expect(proposal.locator('#council-proposal-action')).toHaveValue(CONTENT.action);
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0]).toMatchObject({ seat: 'tesoro', turn: 1, worldRevision: 1, version: 1, decision: 'approve' });
    expect(server.signs).toHaveLength(0);
    expect(server.orders).toHaveLength(0);
    expect(server.queuePosts).toBe(queuePostsBefore);
    expect(server.queueReads).toBe(queueReadsBefore);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('bozza approvata');
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance'))
      .toHaveText('Favorevole — proposta il 01/01/1951');

    // Modifica esplicita e salvataggio: la firma userà la versione salvata.
    await proposal.locator('#council-proposal-action').fill(EDITED_ACTION);
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeDisabled();
    await proposal.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-version', '3');
    expect(server.decisions[1]).toMatchObject({ decision: 'modify', version: 2, actionText: EDITED_ACTION });
    expect(server.signs).toHaveLength(0);

    // Firma separata: invia l'id, la versione e l'ancora del server, e il
    // Registro degli atti (la vera coda) mostra l'ordine.
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.signs).toHaveLength(1);
    expect(server.signs[0]).toEqual({ seat: 'tesoro', branchId: 'branch-1', turn: 1, worldRevision: 1, version: 3 });
    expect(server.orders).toHaveLength(1);
    const register = page.locator('.order-register');
    await expect(register).toContainText(EDITED_ACTION);
    await expect(register.locator('.order-register-list li')).toHaveCount(1);
    expect(server.queuePosts).toBe(0);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta firmata');
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance'))
      .toHaveText('Favorevole — atto firmato il 01/01/1951');
    await expect(proposal).toContainText('ordine collegato');

    // Riapertura: si rilegge la stessa proposta, non se ne crea un'altra.
    const createsBefore = server.creates;
    const readsBefore = server.reads;
    await page.getByRole('button', { name: 'Chiudi il Governo', exact: true }).click();
    await openGovernment(page);
    await expect(card(page)).toHaveAttribute('data-proposal-id', 'proposal-turn-1');
    await expect(card(page)).toHaveAttribute('data-status', 'signed');
    await expect(card(page)).toHaveAttribute('data-version', '4');
    expect(server.creates).toBe(createsBefore);
    expect(server.reads).toBeGreaterThan(readsBefore);
    await expect(page.locator('.order-register')).toContainText(EDITED_ACTION);
    expect(server.orders).toHaveLength(1);
  });

  test('rifiutare chiude la proposta e impedisce la firma', async ({ page }) => {
    const server = await openGovernmentWithProposal(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    await proposal.getByRole('button', { name: 'Rifiuta la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);
    await expect(proposal).toContainText('non può essere firmata');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0].decision).toBe('reject');
    expect(server.signs).toHaveLength(0);
    expect(server.orders).toHaveLength(0);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta respinta');
    const stance = page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance');
    await expect(stance).toHaveText('Favorevole — proposta respinta dal Presidente il 01/01/1951');
    // Il rifiuto è del Presidente: il ministro non diventa «contrario».
    await expect(stance).not.toHaveText(/contrari|ostile/i);
  });
});

test.describe('Governo 390 — prima scheda leggibile e comandabile', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('approva, modifica e firma senza controlli fuori schermo', async ({ page }) => {
    const server = await openGovernmentWithProposal(page);
    const proposal = card(page);
    await expect(proposal).toBeVisible();
    await expect(proposal.locator('.council-proposal-title')).toHaveText(CONTENT.title);

    const office = page.locator('.government-office');
    expect(await office.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    // P1 — a 390 px la posizione del ministro è accanto allo stato, più
    // defilata e libera di andare a capo: non allarga la sedia né il desk.
    const stance = page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance');
    await expect(stance).toHaveText('Favorevole — proposta il 01/01/1951');
    const wrapping = await stance.evaluate(el => {
      const style = getComputedStyle(el);
      const line = parseFloat(style.lineHeight) || 0;
      return {
        whiteSpace: style.whiteSpace,
        overflowWrap: style.overflowWrap,
        lines: line > 0 ? el.getBoundingClientRect().height / line : 0,
        fits: el.scrollWidth <= el.clientWidth + 1,
      };
    });
    expect(wrapping.whiteSpace).toBe('normal');
    expect(wrapping.overflowWrap).toBe('anywhere');
    expect(wrapping.lines).toBeGreaterThan(1.4);
    expect(wrapping.fits).toBe(true);

    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await proposal.locator('#council-proposal-action').fill(EDITED_ACTION);
    const sign = proposal.getByRole('button', { name: 'Firma la bozza', exact: true });
    await expect(sign).toBeDisabled();
    await proposal.getByRole('button', { name: 'Salva modifica', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-version', '3');
    for (const name of ['Firma la bozza', 'Annulla modifiche', 'Rileggi']) {
      const control = proposal.getByRole('button', { name, exact: true });
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport();
    }
    await sign.scrollIntoViewIfNeeded();
    await sign.click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.orders).toHaveLength(1);
    expect(server.signs[0]).toMatchObject({ version: 3 });
    expect(await office.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  });
});

test.describe('Firma con esito incerto', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('la risposta persa resta non confermata; il retry esatto non duplica l’ordine', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.failSignOnce = true;
    // La riconciliazione immediata cade anche lei: lo stato resta «non
    // confermato» finché il giocatore non riprova o rilegge.
    server.onSignBeforeReply = () => { server.failReadOnce = true; };
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();

    // Il server ha applicato la firma, ma la risposta non è arrivata: nessun
    // successo locale, richiesta esatta ancora disponibile.
    await expect(proposal.locator('.council-proposal-uncertain')).toBeVisible();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeVisible();
    await expect(page.locator('.order-register')).toContainText(CONTENT.action);
    expect(server.orders).toHaveLength(1);
    expect(server.signs).toHaveLength(1);

    // Retry ESATTO: stesso id, versione e ancora. Il server riconosce il replay.
    await proposal.getByRole('button', { name: 'Riprova la stessa firma', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.signs).toHaveLength(2);
    expect(server.signs[1]).toEqual(server.signs[0]);
    expect(server.orders).toHaveLength(1);
    expect(server.queuePosts).toBe(0);
    await expect(page.locator('.order-register-list li')).toHaveCount(1);
  });
});

test.describe('Cambio di turno durante una decisione', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('la risposta del vecchio turno non viene applicata al nuovo scope', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    let releaseDecision;
    server.decisionGate = new Promise(resolve => { releaseDecision = resolve; });
    await reachHud(page);
    await openGovernment(page);

    const first = card(page);
    await expect(first).toHaveAttribute('data-proposal-id', 'proposal-turn-1');
    await first.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    // La richiesta parte e resta in volo mentre il mondo avanza.
    await expect.poll(() => server.decisions.length).toBe(1);

    await page.evaluate(() => {
      const advance = document.querySelector('.hud-advance-btn');
      if (advance instanceof HTMLElement) advance.click();
    });
    await expect(page.locator('.time-desk-content')).toBeVisible();
    await page.evaluate(() => {
      const next = document.querySelector('.time-desk-next');
      if (next instanceof HTMLElement) next.click();
    });

    // Lo stesso ramo conserva la proposta del journal: il nuovo scope la
    // rilegge con la sua ancora reale, senza crearne una nuova.
    const second = card(page);
    await expect(second).toHaveAttribute('data-proposal-id', 'proposal-turn-1', { timeout: 25_000 });
    await expect(second).toHaveAttribute('data-status', 'proposed');
    await expect(second).toHaveAttribute('data-version', '1');

    // Ora la risposta del vecchio turno arriva: il server la rifiuta come
    // ancora vecchia e la scheda nuova non cambia.
    releaseDecision();
    await page.waitForTimeout(400);
    await expect(card(page)).toHaveAttribute('data-proposal-id', 'proposal-turn-1');
    await expect(card(page)).toHaveAttribute('data-status', 'proposed');
    await expect(card(page)).toHaveAttribute('data-version', '1');
    expect(server.creates).toBe(0);
    expect(server.proposal.id).toBe('proposal-turn-1');
    expect(await page.locator('.government-roster-seat[data-seat="tesoro"]').getAttribute('data-proposal-status')).toBe('proposed');
  });

  test('un archivio vuoto non inventa una proposta né la crea', async ({ page }) => {
    // Mock diretto del caso «journal senza proposte»: la scheda dichiara
    // l’assenza e non chiede al server una proposta che non esiste.
    installMockApi(page);
    const server = installCouncilServer(page, { seed: false });
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-proposal-id', '');
    await expect(proposal).toContainText('non espone il preventivo misurato');
    await expect(proposal.getByRole('button', { name: 'Prepara la misura', exact: true })).toHaveCount(0);
    expect(server.creates).toBe(0);
    expect(server.proposal).toBeNull();
  });
});

test.describe('Server vecchio senza registro', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('il 404 della scheda non rompe Consulente, roster e Consiglio', async ({ page }) => {
    await openGovernmentWithProposal(page, { legacy: true });

    const proposal = card(page);
    await expect(proposal).toContainText('non è disponibile su questo server');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);

    // Le vie legacy restano intatte: si apre la seduta dalla stessa scheda
    // ministeriale, senza richiudere e riaprire il Governo.
    await expect(page.getByText('IL PRIMO CONSULENTE', { exact: true })).toBeVisible();
    await expect(page.locator('.government-roster-seat')).toHaveCount(7);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('disponibile');
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    await expect(page.locator('.council-room')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.council-room-message.assistant:not(.council-room-stream)').first()).toBeVisible({ timeout: 15_000 });
  });
});

/**
 * Le letture di riconciliazione possono sovrapporsi: quella partita prima della
 * firma non deve riscrivere una proposta già firmata (né riabilitare la firma),
 * e una GET che trova ancora la bozza non deve cancellare la richiesta esatta.
 */
test.describe('Riconciliazioni sovrapposte', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('una lettura partita prima non retrocede la firma già confermata', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.failSignOnce = true;

    let releaseStaleRead;
    const staleGate = new Promise(resolve => { releaseStaleRead = resolve; });
    // La riconciliazione che segue la firma persa resta in volo e risponderà con
    // l'istantanea di PRIMA della firma (bozza approvata, versione 2).
    server.onSignBeforeReply = snapshot => {
      server.readGate = { promise: staleGate, snapshot };
    };

    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal).toHaveAttribute('data-version', '2');

    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal.locator('.council-proposal-uncertain')).toBeVisible();
    await expect.poll(() => server.heldReads).toBe(1);
    expect(server.signs).toHaveLength(1);

    // Retry ESATTO mentre la vecchia GET è ancora in volo: la firma è confermata.
    await proposal.getByRole('button', { name: 'Riprova la stessa firma', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    await expect(proposal).toHaveAttribute('data-version', '3');
    expect(server.signs).toHaveLength(2);
    expect(server.orders).toHaveLength(1);

    // Ora arriva la lettura vecchia: non deve riportare la scheda alla bozza
    // approvata, non deve cambiare l'ancora di firma e non deve riabilitare la
    // firma (sarebbe una seconda firma sulla stessa proposta).
    releaseStaleRead();
    await page.waitForTimeout(600);
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    await expect(proposal).toHaveAttribute('data-version', '3');
    await expect(proposal).toContainText('Firmata');
    await expect(proposal.locator('.council-proposal-uncertain')).toHaveCount(0);
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);
    await expect(proposal.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toHaveCount(0);
    expect(server.signs).toHaveLength(2);
    expect(server.orders).toHaveLength(1);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta firmata');

    // Rileggere non riporta indietro nulla: il server è l'autorità.
    await proposal.getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    await expect(proposal).toHaveAttribute('data-version', '3');
    expect(server.orders).toHaveLength(1);
  });

  test('una GET che trova la bozza non cancella la richiesta esatta; solo la firma la risolve', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    // La POST di firma parte ma il commit è in ritardo: la risposta al client è
    // persa e la lettura di riconciliazione trova ancora la bozza approvata.
    server.deferNextSign = true;

    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();

    // Nessun successo locale: la richiesta esatta resta, e la scheda dice che il
    // registro mostra ANCORA la bozza, e che il retry esatto non duplica.
    const uncertain = proposal.locator('.council-proposal-uncertain');
    await expect(uncertain).toBeVisible();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(uncertain).toContainText('bozza approvata');
    await expect(uncertain).toContainText('secondo ordine');
    await expect(proposal.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeVisible();
    await expect(proposal.getByRole('button', { name: 'Esci senza riprovare', exact: true })).toBeVisible();
    expect(server.orders).toHaveLength(0);
    expect(server.signs).toHaveLength(1);

    // Una verifica che trova ancora la bozza non promuove né cancella nulla.
    await proposal.getByRole('button', { name: 'Verifica la firma', exact: true }).click();
    await expect(uncertain).toBeVisible();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(uncertain).toContainText('bozza approvata');

    // Il commit in ritardo arriva: la stessa verifica trova la firma e la
    // richiesta esatta si risolve senza rimandare nulla.
    server.commitDeferredSign();
    await proposal.getByRole('button', { name: 'Verifica la firma', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    await expect(proposal).toHaveAttribute('data-version', '3');
    await expect(proposal.locator('.council-proposal-uncertain')).toHaveCount(0);
    expect(server.orders).toHaveLength(1);
    expect(server.signs).toHaveLength(1);
    expect(server.byId.get('proposal-turn-1').actionId).toBeTruthy();
  });

  test('si può uscire dalla verifica senza riprovare, senza promuovere la firma', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.deferNextSign = true;

    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal.locator('.council-proposal-uncertain')).toBeVisible();

    await proposal.getByRole('button', { name: 'Esci senza riprovare', exact: true }).click();
    await expect(proposal.locator('.council-proposal-uncertain')).toHaveCount(0);
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal).toContainText('bozza approvata');
    expect(server.signs).toHaveLength(1);
    expect(server.orders).toHaveLength(0);

    // La proposta resta comandabile: la scheda non è bloccata dalla verifica.
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    await expect(proposal.getByRole('button', { name: 'Rileggi', exact: true })).toBeEnabled();
  });
});

test.describe('La firma esatta non si perde quando lo schermo cambia', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('una lettura vuota con la stessa ancora non cancella la scheda da verificare', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.deferNextSign = true;
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    const uncertain = proposal.locator('.council-proposal-uncertain');
    await expect(uncertain.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeVisible();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal).toHaveAttribute('data-version', '2');

    // Il journal scoped non restituisce nulla, ma l'ancora è la stessa: la
    // lettura non è una prova che la proposta sia sparita.
    server.proposal = null;
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room [data-opening="tesoro-measure"] .council-proposal-card');
    await expect(opening).toBeVisible();

    await expect(opening).toHaveAttribute('data-proposal-id', 'proposal-turn-1');
    await expect(opening).toHaveAttribute('data-status', 'approved');
    await expect(opening).toHaveAttribute('data-version', '2');
    await expect(opening.locator('.council-proposal-uncertain')).toBeVisible();
    const alert = opening.locator('.council-proposal-uncertain [role="alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('NON confermato');

    // La stessa firma, quando il journal la ritrova, si verifica senza
    // promuovere nulla d'ufficio: il pending si risolve solo con la prova.
    server.proposal = server.byId.get('proposal-turn-1');
    await opening.getByRole('button', { name: 'Verifica la firma', exact: true }).click();
    await expect(alert).toHaveCount(0);
    await expect(opening).toHaveAttribute('data-status', 'approved');

    server.commitDeferredSign();
    await opening.getByRole('button', { name: 'Verifica la firma', exact: true }).click();
    await expect(opening).toHaveAttribute('data-status', 'signed');
    await expect(opening.locator('.council-proposal-uncertain')).toHaveCount(0);
  });

  test('se l’ancora è cambiata la scheda si svuota ma la richiesta esatta resta comandabile', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.deferNextSign = true;
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal.locator('.council-proposal-uncertain')).toBeVisible();

    // Il mondo è avanzato mentre la firma era sospesa: la lettura della nuova
    // ancora è autorevole e può svuotare la scheda, ma i tre comandi della
    // richiesta esatta restano fuori dal blocco della sola proposta.
    server.proposal = null;
    server.worldRevision = 2;
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room [data-opening="tesoro-measure"] .council-proposal-card');
    await expect(opening).toBeVisible();

    await expect(opening).toHaveAttribute('data-proposal-id', '');
    const uncertain = opening.locator('.council-proposal-uncertain');
    await expect(uncertain).toBeVisible();
    await expect(uncertain.getByRole('button', { name: 'Verifica la firma', exact: true })).toBeVisible();
    await expect(uncertain.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeVisible();
    await expect(uncertain.getByRole('button', { name: 'Esci senza riprovare', exact: true })).toBeVisible();
    await expect(uncertain.locator('[role="alert"]')).toContainText('NON confermato');
  });

  test('la firma in volo non perde il corpo esatto quando la scheda cambia posto', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.deferNextSign = true;
    let releaseSign;
    server.signGate = new Promise(resolve => { releaseSign = resolve; });
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect.poll(() => server.signs.length, { timeout: 10_000 }).toBe(1);

    // La scheda cambia posto mentre la POST è ancora in volo: la richiesta
    // esatta è già catturata e non dipende da una risposta che non arriverà.
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room [data-opening="tesoro-measure"] .council-proposal-card');
    await expect(opening).toBeVisible();
    const uncertain = opening.locator('.council-proposal-uncertain');
    await expect(uncertain.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeVisible();
    await expect(opening).toContainText('bozza approvata');
    await expect(opening.getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);

    releaseSign();
    await page.waitForTimeout(300);
    await expect(opening.locator('.council-proposal-uncertain')).toBeVisible();

    await opening.getByRole('button', { name: 'Riprova la stessa firma', exact: true }).click();
    await expect(opening).toHaveAttribute('data-status', 'signed', { timeout: 25_000 });
    expect(server.signs).toHaveLength(2);
    expect(server.signs[1]).toEqual(server.signs[0]);
    expect(server.orders).toHaveLength(1);
  });

  test('la richiesta esatta non attraversa un cambio di scope', async ({ page }) => {
    installMockApi(page);
    const server = installCouncilServer(page);
    server.deferNextSign = true;
    await reachHud(page);
    await openGovernment(page);

    const first = card(page);
    await first.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await first.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(first.locator('.council-proposal-uncertain')).toBeVisible();

    await page.evaluate(() => {
      const advance = document.querySelector('.hud-advance-btn');
      if (advance instanceof HTMLElement) advance.click();
    });
    await expect(page.locator('.time-desk-content')).toBeVisible();
    await page.evaluate(() => {
      const next = document.querySelector('.time-desk-next');
      if (next instanceof HTMLElement) next.click();
    });

    // La memoria è per scope: il nuovo turno rilegge la proposta del journal
    // (stessa scheda, ancora vecchia) ma non eredita la richiesta esatta del
    // turno precedente.
    const second = card(page);
    await expect(second).toHaveAttribute('data-proposal-id', 'proposal-turn-1', { timeout: 25_000 });
    await expect(second).toHaveAttribute('data-status', 'approved');
    await expect(second.locator('.council-proposal-uncertain')).toHaveCount(0);
    await expect(second.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeVisible();
    expect(server.signs).toHaveLength(1);
    expect(server.orders).toHaveLength(0);
  });

  test('una modifica non salvata resta quando la scheda cambia posto', async ({ page }) => {
    installMockApi(page);
    installCouncilServer(page);
    await reachHud(page);
    await openGovernment(page);

    const proposal = card(page);
    const edited = 'Chiedo al Tesoro di rimborsare il debito breve con una nota non salvata.';
    await proposal.locator('#council-proposal-action').fill(edited);
    await expect(proposal.getByRole('button', { name: 'Approva la proposta', exact: true })).toBeDisabled();

    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room [data-opening="tesoro-measure"] .council-proposal-card');
    await expect(opening).toBeVisible();
    await expect(opening.locator('#council-proposal-action')).toHaveValue(edited);
    await expect(opening.getByRole('button', { name: 'Approva la proposta', exact: true })).toBeDisabled();
  });
});

/**
 * Prova del 13/12 — una risposta del ministro è UNA voce della seduta, e la
 * posizione del Tesoro è la stessa nella scheda (journal) e nella Tavola.
 * La lettura per tecnologie assistive conta come lettura: l'albero accessibile
 * non deve ripetere la stessa prosa due volte.
 */
const TESORO_REPLY = [
  'Titolo: Rimborso di 1,00 mld di titoli.',
  'Problema: il debito vale 1.249,14 mld e gli interessi assorbono il 15% delle entrate.',
  'Azione: rimborsare 1,00 mld al valore nominale dalla cassa disponibile, senza nuove emissioni.',
  'Costo: 1,00 mld di cassa, che scende da 22,92 a 21,92 mld.',
  'Effetto atteso: debito lordo a 1.248,14 mld e interessi annui più bassi sui titoli più cari.',
  'Rischio: meno margine di cassa per spese impreviste nel trimestre.',
].join('\n');

for (const width of [390, 1280]) {
  test.describe(`Seduta del Tesoro ${width} — una risposta, una posizione`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test('la risposta compare una sola volta e la Tavola legge la posizione del journal', async ({ page }) => {
      await openGovernmentWithProposal(page);
      const rosterStance = page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-stance');
      await expect(rosterStance).toHaveText('Favorevole — proposta il 01/01/1951');
      await page.route('**/government/minister/tesoro/stream', route =>
        route.fulfill({ status: 200, contentType: 'text/plain', body: TESORO_REPLY }));
      await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
      const room = page.locator('.council-room');
      await expect(room).toBeVisible();
      const replies = room.locator('.council-room-message.assistant:not(.council-room-stream)');
      await expect(replies.first()).toBeVisible({ timeout: 15_000 });
      const before = await replies.count();
      const compose = room.locator('.council-room-compose');
      await compose.locator('textarea').fill('Quanto possiamo rimborsare senza toccare la spesa corrente?');
      await compose.getByRole('button', { name: 'Invia', exact: true }).click();
      await expect(replies).toHaveCount(before + 1, { timeout: 20_000 });
      await expect(compose.locator('textarea')).toBeEnabled();

      const needle = 'Effetto atteso: debito lordo a 1.248,14 mld';
      const text = await page.locator('body').innerText();
      expect(text.split(needle).length - 1).toBe(1);
      const tree = await page.locator('body').ariaSnapshot();
      expect(tree.split(needle).length - 1).toBe(1);

      await page.locator('.council-room-board-toggle').click();
      const position = page.locator('.council-board-position[data-seat="tesoro"]');
      await expect(position).toHaveAttribute('data-status', 'support');
      await expect(position.locator('.council-board-position-status')).toHaveText('Favorevole');
      await expect(position).toContainText('Favorevole — proposta il 01/01/1951');
      await expect(position).not.toContainText('Non ha ancora dichiarato');
    });
  });
}
