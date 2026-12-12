/**
 * Task D2 — la misura del Tesoro nel Governo, con HTTP mockato.
 * ============================================================
 * Non si monta React con props finte: si arriva dal landing, si aprono i
 * pulsanti veri e il server mock è l'unica autorità su preventivo, proposta,
 * coda e ricevuta. Copre 1280 e 390, la creazione esplicita
 * `kind: 'debt_retirement'`, i sei campi, «Perché?», la modifica al centesimo
 * con la virgola, Approva ≠ Firma, il Registro con «In coda»/«Applicato»
 * /«Non applicato» e l'apertura del Tesoro nella seduta senza duplicare la
 * scheda. La compatibilità con un server senza preventivo non crea la vecchia
 * preparazione.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud, openGovernment } from './helpers/government.mjs';

const API = '/api';

const MEASURE = {
  kind: 'debt_retirement',
  amountMld: 1,
  maxAmountMld: 1,
  earliestDate: '1951-01-02',
  explanation:
    'L\'importo è il più basso fra il tetto di 1,00 mld, il 5% della cassa positiva (1,14) '
    + 'e l\'1% dei titoli eleggibili (12,49), arrotondato per difetto al centesimo: 1,00 mld. '
    + 'Dalla prima chiusura utile dal 2 gennaio 1951 la cassa scende a 21,92 e il debito lordo '
    + 'a 1.248,14; il netto non cambia.',
  maxExplanation:
    'Il tetto di 1,00 mld è il più basso fra il limite di 1,00 mld, il 5% della cassa positiva '
    + '(1,14) e l\'1% dei titoli eleggibili (12,49), arrotondato per difetto al centesimo.',
  cashBeforeMld: 22.92,
  cashAfterMld: 21.92,
  grossDebtBeforeMld: 1249.14,
  grossDebtAfterMld: 1248.14,
  netDebtBeforeMld: 1226.22,
  netDebtAfterMld: 1226.22,
  annualSavingMld: 0.05,
};

const RECEIPT = {
  actionId: 'act-1',
  polityId: 'ALPHA',
  signedDate: '1951-01-01',
  appliedDate: '1951-01-02',
  amountMld: 0.5,
  cashBeforeMld: 22.92,
  cashAfterMld: 22.42,
  grossDebtBeforeMld: 1249.14,
  grossDebtAfterMld: 1248.64,
  netDebtBeforeMld: 1226.22,
  netDebtAfterMld: 1226.22,
  annualInterestBeforeMld: 0.2,
  annualInterestAfterMld: 0.175,
  annualSavingMld: 0.025,
  retired: [{ id: 't1', label: 'Titolo 1', principalRetiredMld: 0.5, annualRatePct: 5 }],
};

function formatMld(value) {
  const [whole, fraction] = value.toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
}

const OPENING_CASH = 22.92;
const OPENING_GROSS_DEBT = 1249.14;

function contentFor(amountMld) {
  const amount = formatMld(amountMld);
  const cashAfter = OPENING_CASH - amountMld;
  const grossAfter = OPENING_GROSS_DEBT - amountMld;
  return {
    title: 'Rimborsare titoli di Stato dalla cassa',
    problem:
      `Il debito lordo misurato è ${formatMld(OPENING_GROSS_DEBT)} mld: la cassa può estinguerne `
      + 'una parte al valore nominale, senza ridurre il debito netto.',
    action:
      `Il Tesoro rimborsa ${amount} miliardi di dollari di titoli di Stato al valore nominale, `
      + 'prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto.',
    cost: `Cassa impegnata: ${amount} mld (da ${formatMld(OPENING_CASH)} a ${formatMld(cashAfter)}).`,
    expectedEffect:
      `Debito lordo da ${formatMld(OPENING_GROSS_DEBT)} a ${formatMld(grossAfter)} mld: -${amount}, pari alla cassa. `
      + `Il netto non cambia; prima chiusura utile dal 2 gennaio 1951.`,
    risk:
      'La cassa impegnata non sarà disponibile per altre spese e il rimborso non garantisce '
      + 'una riduzione del debito netto.',
  };
}

function makeProposal({ id = 'proposal-retirement-1', turn = 1, date = '1951-01-01', worldRevision = 1, status = 'proposed', version = 1, amountMld = 1 } = {}) {
  return {
    id,
    seat: 'tesoro',
    branchId: 'branch-1',
    intentKey: 'tesoro rimborso nominale',
    content: contentFor(amountMld),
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
    execution: {
      state: 'planned', actionId: null, amountMld: null, signedDate: null, appliedDate: null, receipt: null,
    },
  };
}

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

/**
 * Il server mock del Tesoro: preventivo, journal, coda e ricevuta sono lo
 * stesso stato. `omitted` riproduce un server precedente al preventivo: la
 * risposta non contiene né `measure` né `treasuryActs`.
 */
function installTreasuryServer(page, { omitMeasureFields = false, measure = MEASURE, seedProposal = false } = {}) {
  const server = {
    turn: 1,
    date: '1951-01-01',
    worldRevision: 1,
    branchId: 'branch-1',
    queueVersion: 0,
    measure,
    omitMeasureFields,
    proposal: null,
    byId: new Map(),
    treasuryActs: [],
    orders: [],
    creates: 0,
    createBodies: [],
    decisions: [],
    signs: [],
    reads: 0,
    queuePosts: 0,
    queueReads: 0,
    deferNextSign: false,
    deferredSign: null,
    readGate: null,
    heldReads: 0,
  };
  if (seedProposal) {
    server.proposal = makeProposal();
    server.byId.set(server.proposal.id, server.proposal);
  }

  const context = () => ({
    seat: 'tesoro',
    branchId: server.branchId,
    turn: server.turn,
    date: server.date,
    worldRevision: server.worldRevision,
    queueVersion: server.queueVersion,
    ...(server.omitMeasureFields ? {} : {
      polityId: 'ALPHA',
      strict: false,
      measure: server.measure,
      treasuryActs: server.treasuryActs,
    }),
    proposals: server.proposal ? [server.proposal] : [],
  });

  /** Istantanea profonda: riproduce una GET partita prima di una mutazione. */
  server.snapshot = () => JSON.parse(JSON.stringify(context()));

  server.applyReceipt = () => {
    const proposal = server.proposal;
    if (!proposal?.actionId) return;
    const amountMld = Number(proposal.content.action.match(/rimborsa (\d+),(\d{2})/)[1]) + Number(proposal.content.action.match(/rimborsa (\d+),(\d{2})/)[2]) / 100;
    proposal.execution = {
      state: 'applied',
      actionId: proposal.actionId,
      amountMld,
      signedDate: '1951-01-01',
      appliedDate: '1951-01-02',
      receipt: { ...RECEIPT, actionId: proposal.actionId, amountMld },
    };
    server.treasuryActs = [proposal.execution];
    server.orders = [];
    server.date = '1951-01-02';
  };

  server.skipReceipt = () => {
    const proposal = server.proposal;
    if (!proposal?.actionId) return;
    proposal.execution = {
      state: 'skipped',
      actionId: proposal.actionId,
      amountMld: null,
      signedDate: '1951-01-01',
      appliedDate: null,
      receipt: null,
    };
    server.treasuryActs = [proposal.execution];
    server.orders = [];
  };

  server.withdraw = () => {
    server.orders = [];
    server.queueVersion += 1;
  };

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals`, async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ status: 404, json: { error: 'Not found' } });
    const body = JSON.parse(route.request().postData() || '{}');
    server.creates += 1;
    server.createBodies.push(body);
    if (body.kind !== 'debt_retirement') {
      return route.fulfill({ status: 400, json: { error: 'Solo la misura esplicita è attesa.', code: 'invalid_body' } });
    }
    if (!server.measure || body.turn !== server.turn || body.worldRevision !== server.worldRevision) {
      return route.fulfill({ status: 409, json: { error: 'Preventivo non disponibile.', code: 'retirement_unavailable' } });
    }
    if (!server.proposal) {
      server.proposal = makeProposal({ id: 'proposal-retirement-1', turn: server.turn, date: server.date, worldRevision: server.worldRevision });
      server.byId.set(server.proposal.id, server.proposal);
    }
    return route.fulfill({ json: { proposal: server.proposal, created: true, queueVersion: server.queueVersion, measure: server.measure } });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals?seat=tesoro`, async route => {
    server.reads += 1;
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
    const proposal = server.byId.get(id);
    if (!proposal) return route.fulfill({ status: 404, json: { error: 'Proposta non trovata.', code: 'not_found' } });
    if (body.version !== proposal.version) return route.fulfill({ status: 409, json: { error: 'La proposta è cambiata.', code: 'stale_version' } });
    if (body.decision === 'approve') {
      if (proposal.status !== 'proposed') return route.fulfill({ status: 409, json: { error: 'Stato non compatibile', code: 'invalid_transition' } });
      proposal.status = 'approved';
    } else if (body.decision === 'reject') {
      proposal.status = 'rejected';
    } else {
      if (body.actionText !== undefined) {
        return route.fulfill({ status: 400, json: { error: 'Il testo non si modifica per questa misura.', code: 'content_not_allowed' } });
      }
      if (typeof body.amountMld !== 'number') {
        return route.fulfill({ status: 400, json: { error: 'Importo mancante.', code: 'invalid_body' } });
      }
      const cents = Math.round(body.amountMld * 100);
      if (cents < 1) return route.fulfill({ status: 400, json: { error: 'Importo non valido.', code: 'invalid_amount' } });
      if (cents > Math.round(server.measure.maxAmountMld * 100)) {
        return route.fulfill({ status: 409, json: { error: 'Sopra il preventivo.', code: 'amount_above_quote' } });
      }
      proposal.content = contentFor(cents / 100);
    }
    proposal.version += 1;
    proposal.changedDate = server.date;
    proposal.changedBy = body.decision === 'modify' ? 'tesoro' : 'presidente';
    return route.fulfill({ json: { proposal: { ...proposal }, queueVersion: server.queueVersion } });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/government/council-proposals/*/sign`, async route => {
    const id = route.request().url().split('/').slice(-2)[0];
    const body = JSON.parse(route.request().postData() || '{}');
    server.signs.push(body);
    const proposal = server.byId.get(id);
    if (!proposal) return route.fulfill({ status: 404, json: { error: 'Proposta non trovata.', code: 'not_found' } });
    if (proposal.status === 'signed' && body.version === proposal.version - 1) {
      return route.fulfill({ json: { proposal: { ...proposal }, actionId: proposal.actionId, replayed: true, queueVersion: server.queueVersion } });
    }
    if (proposal.status !== 'approved') return route.fulfill({ status: 409, json: { error: 'Stato non compatibile', code: 'invalid_transition' } });
    if (body.version !== proposal.version) return route.fulfill({ status: 409, json: { error: 'La proposta è cambiata.', code: 'stale_version' } });
    if (server.deferNextSign) {
      // Risposta persa con commit rimandato: il registro resta la bozza.
      server.deferNextSign = false;
      server.deferredSign = { id, body };
      return route.abort('failed');
    }
    server.queueVersion += 1;
    proposal.status = 'signed';
    proposal.version += 1;
    proposal.actionId = 'act-1';
    proposal.queueState = 'pending';
    proposal.outcome = 'in_coda';
    proposal.changedDate = server.date;
    proposal.changedBy = 'presidente';
    proposal.execution = {
      state: 'queued',
      actionId: proposal.actionId,
      amountMld: Number(proposal.content.action.match(/rimborsa (\d+),(\d{2})/)[1]) + Number(proposal.content.action.match(/rimborsa (\d+),(\d{2})/)[2]) / 100,
      signedDate: server.date,
      appliedDate: null,
      receipt: null,
    };
    server.treasuryActs = [proposal.execution];
    server.orders = [{ id: proposal.actionId, text: proposal.content.action }];
    return route.fulfill({ json: { proposal: { ...proposal }, actionId: proposal.actionId, replayed: false, queueVersion: server.queueVersion } });
  });

  page.route(`**${API}/games/${MOCK_GAME_ID}/actions/queue`, route => {
    if (route.request().method() !== 'GET') {
      server.queuePosts += 1;
      return route.fulfill({ status: 409, json: { error: 'La scheda non accoda dal client', code: 'unexpected_queue_post' } });
    }
    server.queueReads += 1;
    return route.fulfill({ json: { pendingActions: server.orders } });
  });

  // Il ritiro reale passa dal motore; il server mock toglie solo la coda e
  // lascia intatta la prova tipizzata già registrata.
  page.route(`**${API}/games/${MOCK_GAME_ID}/actions/queue/*`, route => {
    if (route.request().method() !== 'DELETE') return route.fulfill({ status: 405, json: { error: 'Metodo non previsto' } });
    const id = route.request().url().split('/').pop();
    server.orders = server.orders.filter(order => order.id !== id);
    server.queueVersion += 1;
    return route.fulfill({ json: { removed: true } });
  });

  // Il turno avanza dal vero pulsante: il nuovo scope NON crea una proposta
  // ricorrente (politica fuori da D2), ma le ricevute reali dello stesso ramo
  // restano storia leggibile. Nessun falso «nuovo turno, nuova proposta».
  page.route(`**${API}/games/${MOCK_GAME_ID}`, route => route.fulfill({
    json: { ...MOCK_GAME, currentTurn: server.turn, currentDate: server.date, worldRevision: server.worldRevision },
  }));
  page.route(`**${API}/games/${MOCK_GAME_ID}/simulation-jobs/mock-advance-job/result`, route => {
    server.turn = 2;
    server.date = '1951-02-01';
    server.worldRevision = 2;
    return route.fulfill({ json: WORLD_RESULT });
  });

  return server;
}

async function openWithServer(page, options = {}) {
  installMockApi(page);
  const server = installTreasuryServer(page, options);
  await reachHud(page);
  await openGovernment(page);
  return server;
}

const card = page => page.locator('.council-proposal-card');
const register = page => page.locator('.order-register');

async function approveAndSign(page, amount) {
  await card(page).getByRole('button', { name: 'Approva la proposta', exact: true }).click();
  await expect(card(page)).toHaveAttribute('data-status', 'approved');
  const input = card(page).locator('#council-proposal-amount');
  await expect(input).toBeVisible();
  if (amount !== undefined) {
    await input.fill(amount);
    await card(page).getByRole('button', { name: 'Salva importo', exact: true }).click();
  }
  await card(page).getByRole('button', { name: 'Firma la bozza', exact: true }).click();
  await expect(card(page)).toHaveAttribute('data-status', 'signed');
}

async function advanceTurn(page) {
  await page.evaluate(() => {
    const advance = document.querySelector('.hud-advance-btn');
    if (advance instanceof HTMLElement) advance.click();
  });
  await expect(page.locator('.time-desk-content')).toBeVisible();
  await page.evaluate(() => {
    const next = document.querySelector('.time-desk-next');
    if (next instanceof HTMLElement) next.click();
  });
}

test.describe('Tesoro 1280 — misura esplicita, approvazione, importo e firma', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('i sei campi, Perché?, la modifica al centesimo e una sola firma', async ({ page }) => {
    const server = await openWithServer(page);
    const proposal = card(page);

    await expect(proposal).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    // Una sola richiesta esplicita: il client non crea la preparazione vecchia.
    expect(server.creates).toBe(1);
    expect(server.createBodies[0]).toMatchObject({
      seat: 'tesoro', branchId: 'branch-1', turn: 1, worldRevision: 1, queueVersion: 0, kind: 'debt_retirement',
    });

    // I sei campi pubblicati dal server, con costo/effetto numerici.
    await expect(proposal.locator('.council-proposal-title')).toHaveText('Rimborsare titoli di Stato dalla cassa');
    await expect(proposal).toContainText('Il debito lordo misurato è 1.249,14 mld');
    await expect(proposal).toContainText('Il Tesoro rimborsa 1,00 miliardi');
    await expect(proposal).toContainText('Cassa impegnata: 1,00 mld');
    await expect(proposal).toContainText('Debito lordo da 1.249,14 a 1.248,14 mld');
    await expect(proposal).toContainText('non garantisce una riduzione del debito netto');
    await expect(proposal.locator('.council-proposal-facts dd[data-unknown="true"]')).toHaveCount(0);
    await expect(proposal).toContainText('2 gennaio 1951');

    // Il criterio del tetto è un blocco separato, chiuso finché non lo si
    // chiede, e parla SOLO del massimo: nessun saldo previsto.
    const cap = proposal.locator('.council-proposal-cap');
    await expect(cap).toHaveCount(1);
    await expect(cap.locator('p')).toBeHidden();
    await cap.locator('summary').click();
    await expect(cap.locator('p')).toBeVisible();
    await expect(cap.locator('p')).toContainText('5%');
    await expect(cap.locator('p')).toContainText('1%');
    await expect(cap.locator('p')).toContainText('1,00 mld');
    await expect(cap.locator('p')).not.toContainText('21,92');
    await expect(cap.locator('p')).not.toContainText('1.248,14');
    await expect(cap.locator('p')).not.toContainText('cassa scende');

    // «Perché?» è chiuso finché non lo si chiede; la spiegazione è ≤ 80 parole
    // e parla della PROPOSTA, non dei saldi del preventivo massimo corrente.
    const why = proposal.locator('.council-proposal-why');
    await expect(why.locator('p')).toBeHidden();
    await why.locator('summary').click();
    await expect(why.locator('p')).toBeVisible();
    await expect(why.locator('p')).toContainText('1,00');
    await expect(why.locator('p')).toContainText('solo se la cassa');
    await expect(why.locator('p')).toContainText('netto resta invariato');
    await expect(why.locator('p')).not.toContainText('21,92');
    await expect(why.locator('p')).not.toContainText('1.248,14');
    const words = (await why.locator('p').innerText()).trim().split(/\s+/).length;
    expect(words).toBeLessThanOrEqual(80);

    // L'editor dell'importo è già nella bozza: Approva non usa un valore digitato.
    await expect(proposal.locator('#council-proposal-amount')).toBeVisible();
    await expect(proposal.locator('#council-proposal-amount')).toHaveValue('1,00');

    // La scheda è prima del Primo Consulente.
    const cardBox = await proposal.boundingBox();
    const advisorBox = await page.locator('.government-advisor').boundingBox();
    expect(cardBox.y).toBeLessThan(advisorBox.y);
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta in attesa');

    // Approva non firma e non accoda.
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.locator('#council-proposal-amount')).toHaveValue('1,00');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0]).toMatchObject({ decision: 'approve', version: 1 });
    expect(server.signs).toHaveLength(0);
    expect(server.orders).toHaveLength(0);
    expect(server.queuePosts).toBe(0);

    // Vincoli della modifica: sopra il tetto e terzo decimale sono rifiutati.
    const amount = proposal.locator('#council-proposal-amount');
    const save = proposal.getByRole('button', { name: 'Salva importo', exact: true });
    await amount.fill('1,01');
    await expect(save).toBeDisabled();
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeDisabled();
    await expect(proposal.locator('#council-proposal-amount-error')).toBeVisible();
    // Annulla riporta al valore registrato e sblocca la firma: il testo
    // invalido non resta intrappolato nell'input.
    await proposal.getByRole('button', { name: 'Annulla modifica', exact: true }).click();
    await expect(amount).toHaveValue('1,00');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    await amount.fill('0,005');
    await expect(save).toBeDisabled();
    // La virgola del telefono: 0,50 diventa l'importo firmabile, stesso ID.
    await amount.fill('0,50');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(proposal).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    await expect(proposal).toHaveAttribute('data-version', '3');
    expect(server.decisions[1]).toMatchObject({ decision: 'modify', version: 2, amountMld: 0.5 });
    expect(server.decisions[1].actionText).toBeUndefined();
    await expect(proposal).toContainText('Il Tesoro rimborsa 0,50 miliardi');
    expect(server.signs).toHaveLength(0);
    expect(server.orders).toHaveLength(0);
    expect(server.queuePosts).toBe(0);

    // Firma esplicita: una sola richiesta, un solo ordine, nessun POST alla coda.
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.signs).toHaveLength(1);
    expect(server.orders).toHaveLength(1);
    expect(server.queuePosts).toBe(0);
    await expect(proposal).toContainText('In coda');
    // Una proposta firmata è già decisa: la data è quella registrata, non la
    // prima chiusura utile del preventivo corrente, e nessun saldo previsto
    // viene mostrato come se fosse storico.
    await expect(proposal).toContainText('Già decisa: firmata dal Presidente il 1 gennaio 1951');
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-why')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-cap')).toHaveCount(0);
    await expect(proposal).not.toContainText('Tetto corrente');
    await expect(proposal).not.toContainText('Prima chiusura utile');
    await expect(register(page)).toContainText('Il Tesoro rimborsa 0,50 miliardi');
    await expect(register(page)).toContainText('In coda');
    await expect(register(page)).not.toContainText('Applicato il');
    await expect(page.locator('.government-roster-seat[data-seat="tesoro"] .government-roster-state')).toHaveText('proposta firmata');

    // La ricevuta reale è l'unica fonte dell'eseguito e dei movimenti.
    server.applyReceipt();
    await proposal.getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(proposal.locator('.council-proposal-signed')).toContainText('Applicato il 2 gennaio 1951');
    await expect(register(page)).toContainText('Applicato il 02/01/1951');
    await expect(register(page)).toContainText('−0,50 mld');
    await expect(register(page)).toContainText('22,42');
    await expect(register(page)).toContainText('1.248,64');
    await expect(register(page)).toContainText('1.226,22');
    await expect(register(page).locator('[data-execution-state="applied"]')).toHaveCount(1);
    await expect(register(page)).not.toContainText('In coda');
    expect(server.signs).toHaveLength(1);
    expect(server.queuePosts).toBe(0);
  });

  test('un rifiuto economico reale è «Non applicato», senza numeri inventati', async ({ page }) => {
    const server = await openWithServer(page);
    await approveAndSign(page, '0,50');
    server.skipReceipt();
    await card(page).getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(card(page).locator('.council-proposal-signed')).toContainText('Non applicato');
    await expect(register(page)).toContainText('Non applicato');
    await expect(register(page)).not.toContainText('Applicato il');
    await expect(register(page)).not.toContainText('Cassa');
    await expect(register(page)).not.toContainText('Debito lordo');
    expect(server.signs).toHaveLength(1);
  });

  test('una proposta respinta è «Già decisa» e non mostra il preventivo corrente', async ({ page }) => {
    const server = await openWithServer(page);
    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Rifiuta la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    // La data è quella registrata della decisione, non la prima chiusura utile
    // del preventivo corrente: nessuna cifra di quella simulazione.
    await expect(proposal).toContainText('Già decisa: respinta dal Presidente il 1 gennaio 1951');
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-why')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-cap')).toHaveCount(0);
    await expect(proposal.locator('#council-proposal-amount')).toHaveCount(0);
    await expect(proposal).not.toContainText('Tetto corrente');
    await expect(proposal).not.toContainText('Prima chiusura utile');
    expect(server.signs).toHaveLength(0);
  });

  test('senza preventivo corrente il rimborso non si dice modificabile né firmabile', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { measure: null, seedProposal: true });
    server.proposal.status = 'approved';
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal.locator('#council-proposal-amount')).toBeVisible();
    await expect(proposal.locator('#council-proposal-amount')).toBeDisabled();
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeDisabled();
    await expect(proposal).toContainText('Il preventivo corrente non è disponibile');
    await expect(proposal).not.toContainText('modificabile al centesimo');
    await expect(proposal).not.toContainText('firmabile');
    // La bozza non è un vicolo cieco: il rifiuto è la via d'uscita esplicita.
    const withdraw = proposal.getByRole('button', { name: 'Rifiuta la bozza', exact: true });
    await expect(withdraw).toBeEnabled();
    await expect(proposal).toContainText('si può rifiutare');
    await withdraw.click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    await expect(proposal).toContainText('Già decisa: respinta dal Presidente il 1 gennaio 1951');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0].decision).toBe('reject');
    // Nessuna creazione: la scheda già registrata resta leggibile.
    expect(server.creates).toBe(0);
  });

  test('senza preventivo corrente una proposta non si approva ma si può respingere', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { measure: null, seedProposal: true });
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    // Approvare senza tetto corrente aprirebbe una bozza non firmabile: non si
    // offre proprio. Il rifiuto resta, così la scheda non è un vicolo cieco.
    await expect(proposal.getByRole('button', { name: 'Approva la proposta', exact: true })).toHaveCount(0);
    await expect(proposal).toContainText('non può essere approvata');
    const reject = proposal.getByRole('button', { name: 'Rifiuta la proposta', exact: true });
    await expect(reject).toBeEnabled();
    await reject.click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    await expect(proposal).toContainText('Già decisa: respinta dal Presidente il 1 gennaio 1951');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0].decision).toBe('reject');
  });

  test('la bozza senza preventivo si rifiuta anche con un importo svuotato', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    server.proposal.status = 'approved';
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    const input = proposal.locator('#council-proposal-amount');
    await expect(input).toBeEnabled();
    await input.fill('');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeDisabled();
    // Il preventivo sparisce mentre l'importo è svuotato: il rifiuto non è
    // bloccato dai controlli dell'importo, che riguardano solo modifica/firma.
    server.measure = null;
    await proposal.getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(input).toBeDisabled();
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeDisabled();
    // La copia è onesta: senza preventivo non esiste un salvataggio che
    // riabiliti la firma; l'unica uscita dichiarata è il rifiuto.
    await expect(proposal).toContainText('senza preventivo corrente non si salva');
    const withdraw = proposal.getByRole('button', { name: 'Rifiuta la bozza', exact: true });
    await expect(withdraw).toBeEnabled();
    await withdraw.click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0].decision).toBe('reject');
  });

  test('il retry esatto della firma resta disponibile senza preventivo corrente', async ({ page }) => {
    const server = await openWithServer(page);
    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    server.deferNextSign = true;
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    const uncertain = proposal.locator('.council-proposal-uncertain');
    await expect(uncertain).toBeVisible();
    const retry = uncertain.getByRole('button', { name: 'Riprova la stessa firma', exact: true });
    await expect(retry).toBeEnabled();
    // La verifica rilegge ora una bozza senza preventivo: i controlli
    // dell'importo e la firma nuova si bloccano, ma la richiesta esatta già
    // partita resta ritentabile (non è un secondo ordine).
    server.measure = null;
    await uncertain.getByRole('button', { name: 'Verifica la firma', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.locator('#council-proposal-amount')).toBeDisabled();
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);
    await expect(uncertain.getByRole('button', { name: 'Riprova la stessa firma', exact: true })).toBeEnabled();
    expect(server.signs).toHaveLength(1);
  });

  test('il ritiro di un atto del Tesoro non trasforma la prova in un eseguito', async ({ page }) => {
    const server = await openWithServer(page);
    await approveAndSign(page, '0,50');
    await expect(register(page)).toContainText('In coda');
    const readsBefore = server.queueReads;
    await register(page).getByRole('button', { name: /^Ritira l/ }).click();
    await expect(register(page)).toContainText('Prove degli atti del Tesoro');
    // La prova non è più in coda: NON si dichiara «In coda» e non si deduce
    // un ritiro esplicito dalla sola sparizione dell'ordine.
    await expect(register(page)).toContainText('Non risulta più in coda: esecuzione non verificata');
    await expect(register(page)).not.toContainText('In coda');
    await expect(register(page)).toContainText('non se ne deduce un ritiro esplicito');
    await expect(register(page)).not.toContainText('Applicato il');
    await expect.poll(() => server.queueReads).toBeGreaterThan(readsBefore);
    expect(server.orders).toHaveLength(0);
  });

  test('l’apertura del Tesoro è la stessa scheda, non una copia in attesa', async ({ page }) => {
    const server = await openWithServer(page);
    await expect(card(page)).toHaveAttribute('data-status', 'proposed');
    const createsBefore = server.creates;
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    await expect(page.locator('.council-room')).toBeVisible({ timeout: 10_000 });
    const opening = page.locator('.council-room [data-opening="tesoro-measure"] .council-proposal-card');
    await expect(opening).toBeVisible();
    await expect(opening).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    await expect(page.locator('.council-proposal-card')).toHaveCount(1);
    await expect(page.locator('.council-room')).not.toContainText('Preparazione della misura misurata');
    expect(server.creates).toBe(createsBefore);
  });

  test('il cambio di turno non inventa una proposta e conserva la ricevuta dello stesso ramo', async ({ page }) => {
    const server = await openWithServer(page);
    await approveAndSign(page, '0,50');
    server.applyReceipt();
    await card(page).getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(register(page)).toContainText('Applicato il 02/01/1951');
    const createsBefore = server.creates;
    const readsBefore = server.reads;

    await advanceTurn(page);
    await expect.poll(() => server.reads).toBeGreaterThan(readsBefore, { timeout: 25_000 });

    // Nessuna proposta ricorrente creata dal client o dal mock: resta la
    // proposta storica con la sua ricevuta reale dello stesso ramo.
    await expect(card(page)).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    await expect(card(page)).toHaveAttribute('data-status', 'signed');
    await expect(card(page).locator('.council-proposal-signed')).toContainText('Applicato il 2 gennaio 1951');
    await expect(register(page)).toContainText('Applicato il 02/01/1951');
    await expect(register(page)).toContainText('1.248,64');
    await expect(register(page)).toContainText('1.226,22');
    expect(server.creates).toBe(createsBefore);
    expect(server.proposal.id).toBe('proposal-retirement-1');
  });

  test('si modifica l’importo prima dell’approvazione: solo il valore salvato conta', async ({ page }) => {
    const server = await openWithServer(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    const input = proposal.locator('#council-proposal-amount');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('1,00');

    const modify = proposal.getByRole('button', { name: 'Modifica', exact: true });
    const approve = proposal.getByRole('button', { name: 'Approva la proposta', exact: true });

    await input.fill('1,01');
    await expect(modify).toBeDisabled();
    await expect(approve).toBeDisabled();
    await expect(proposal.locator('#council-proposal-amount-error')).toContainText('non superare');
    await input.fill('0,005');
    await expect(modify).toBeDisabled();
    await expect(approve).toBeDisabled();
    await expect(proposal.locator('#council-proposal-amount-error')).toContainText('centesimo');

    await input.fill('0,50');
    await expect(modify).toBeEnabled();
    await expect(approve).toBeDisabled();
    await modify.click();
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    await expect(proposal).toHaveAttribute('data-version', '2');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0]).toMatchObject({ decision: 'modify', amountMld: 0.5 });
    expect(server.signs).toHaveLength(0);

    const why = proposal.locator('.council-proposal-why');
    await why.locator('summary').click();
    await expect(why.locator('p')).toContainText('0,50');
    await expect(why.locator('p')).toContainText('solo se la cassa');
    await expect(why.locator('p')).toContainText('netto resta invariato');
    await expect(why.locator('p')).not.toContainText('21,92');
    await expect(why.locator('p')).not.toContainText('1.248,14');

    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.signs).toHaveLength(1);
    expect(server.signs[0].amountMld).toBeUndefined();
  });

  test('una scheda vecchia non prende il tetto del preventivo come importo', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    server.proposal.intentKey = 'tesoro rimborso nominale';
    server.proposal.status = 'approved';
    server.proposal.content = {
      ...server.proposal.content,
      action: 'Rimborsare titoli di Stato senza importo pubblicato.',
    };
    server.proposal.execution = {
      state: 'planned', actionId: null, amountMld: null, signedDate: null, appliedDate: null, receipt: null,
    };
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    const input = proposal.locator('#council-proposal-amount');
    await expect(input).toHaveValue('');
    await expect(input).not.toHaveValue('1,00');
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    await expect(proposal.locator('.council-proposal-why p')).toContainText('non pubblica un importo');
    await expect(proposal.locator('.council-proposal-why p')).not.toContainText('1,00');
  });

  test('la prova tipizzata D1 fornisce l’importo quando il testo non lo pubblica', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    server.proposal.intentKey = 'tesoro rimborso nominale';
    server.proposal.status = 'signed';
    server.proposal.changedBy = 'presidente';
    server.proposal.actionId = 'act-1';
    server.proposal.queueState = 'pending';
    server.proposal.content = {
      ...server.proposal.content,
      action: 'Rimborso già registrato dal Tesoro.',
    };
    server.proposal.execution = {
      state: 'queued', actionId: 'act-1', amountMld: 0.5,
      signedDate: '1951-01-01', appliedDate: null, receipt: null,
    };
    server.treasuryActs = [server.proposal.execution];
    server.orders = [{ id: 'act-1', text: server.proposal.content.action }];
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    await expect(proposal.locator('.council-proposal-signed')).toContainText('Importo registrato: 0,50 mld');
    // «Già decisa» è un solo blocco condiviso da firmata e respinta.
    await expect(proposal.locator('.council-proposal-decided')).toContainText('Già decisa: firmata dal Presidente il 1 gennaio 1951');
    // La proposta chiusa non riapre il preventivo corrente né il suo «Perché?»:
    // l'importo proviene dalla prova tipizzata dell'atto, non dal tetto.
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-why')).toHaveCount(0);
    await expect(proposal.locator('#council-proposal-amount')).toHaveCount(0);
    expect(server.creates).toBe(0);
  });

  test('la firma in attesa sopravvive all’apertura del Tesoro e si ritenta esatta', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    server.deferNextSign = true;
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal).toContainText('bozza approvata');
    await expect(proposal).toContainText('Riprova la stessa firma');
    expect(server.orders).toHaveLength(0);
    expect(server.signs).toHaveLength(1);

    // Cambia il posto della scheda, non lo scope: la firma esatta non si perde.
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room-opening');
    await expect(opening.locator('.council-proposal-card')).toContainText('bozza approvata');
    const retry = opening.getByRole('button', { name: 'Riprova la stessa firma', exact: true });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(opening.locator('.council-proposal-card')).toHaveAttribute('data-status', 'signed');
    await expect(opening.locator('.council-proposal-card')).toContainText('Il registro del Consiglio conferma la firma');
    expect(server.orders).toHaveLength(1);
    expect(server.signs).toHaveLength(2);
    expect(server.signs[1]).toEqual(server.signs[0]);
  });

  test('una lettura vecchia non riporta indietro la scheda quando si apre il Tesoro', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'approved');

    // La fotografia è precedente alla firma: una lettura che la consegna dopo
    // non deve regalare alla scheda uno stato più vecchio.
    const stale = server.snapshot();
    await proposal.getByRole('button', { name: 'Firma la bozza', exact: true }).click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    expect(server.orders).toHaveLength(1);
    await page.waitForTimeout(300);

    let release = () => {};
    const gate = new Promise(resolve => { release = resolve; });
    server.readGate = { promise: gate, snapshot: stale };
    await page.locator('.cabinet-pick[data-seat="tesoro"]').click();
    const opening = page.locator('.council-room-opening');
    await expect(opening.locator('.council-proposal-card')).toHaveAttribute('data-status', 'signed');
    await expect.poll(() => server.heldReads).toBeGreaterThan(0);
    release();
    await page.waitForTimeout(300);
    await expect(opening.locator('.council-proposal-card')).toHaveAttribute('data-status', 'signed');
    await expect(opening.locator('.council-proposal-card')).toHaveAttribute('data-version', '3');
    await expect(opening.locator('.council-proposal-card').getByRole('button', { name: 'Firma la bozza', exact: true })).toHaveCount(0);
    await expect(opening.locator('.council-proposal-card')).not.toContainText('Esito non confermato');
    expect(server.orders).toHaveLength(1);
  });

  test('una lettura partita prima della ricevuta non cancella l’applicato dalla scheda', async ({ page }) => {
    const server = await openWithServer(page);
    await approveAndSign(page, '0,50');
    await expect(card(page).locator('.council-proposal-signed')).toContainText('In coda');

    // La fotografia è PRIMA della ricevuta: la proposta ha la stessa versione
    // (l'applicazione non firma), ma l'esecuzione è ancora «in coda».
    const stale = server.snapshot();
    server.applyReceipt();
    await card(page).getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect(card(page).locator('.council-proposal-signed')).toContainText('Applicato il 2 gennaio 1951');

    // Una seconda lettura consegna l'istantanea vecchia: non deve riportare
    // indietro l'esecuzione né cancellare la ricevuta già visibile.
    let release = () => {};
    const gate = new Promise(resolve => { release = resolve; });
    server.readGate = { promise: gate, snapshot: stale };
    await card(page).getByRole('button', { name: 'Rileggi', exact: true }).click();
    await expect.poll(() => server.heldReads).toBeGreaterThan(0);
    release();
    await page.waitForTimeout(500);

    await expect(card(page)).toHaveAttribute('data-status', 'signed');
    await expect(card(page).locator('.council-proposal-signed')).toContainText('Applicato il 2 gennaio 1951');
    await expect(card(page).locator('.council-proposal-signed')).toContainText('Importo registrato: 0,50 mld');
  });
});

test.describe('Tesoro 390 — importo con la virgola e comandi raggiungibili', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('approva, modifica l’importo e firma senza controlli fuori schermo', async ({ page }) => {
    const server = await openWithServer(page);
    const proposal = card(page);
    await expect(proposal.locator('.council-proposal-title')).toBeVisible();
    await expect(proposal).toContainText('Il debito lordo misurato è 1.249,14 mld');
    const office = page.locator('.government-office');
    expect(await office.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    await proposal.getByRole('button', { name: 'Approva la proposta', exact: true }).click();
    const amount = proposal.locator('#council-proposal-amount');
    await amount.scrollIntoViewIfNeeded();
    await expect(amount).toBeVisible();
    await expect(amount).toHaveAttribute('inputmode', 'decimal');
    await amount.fill('0,50');
    const save = proposal.getByRole('button', { name: 'Salva importo', exact: true });
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeEnabled();
    await save.click();
    const sign = proposal.getByRole('button', { name: 'Firma la bozza', exact: true });
    await sign.scrollIntoViewIfNeeded();
    await expect(sign).toBeEnabled();
    await sign.click();
    await expect(proposal).toHaveAttribute('data-status', 'signed');
    // Anche a 390 la proposta chiusa mostra la data decisa, non il preventivo
    // corrente con i suoi saldi previsti.
    await expect(proposal).toContainText('Già decisa: firmata dal Presidente il 1 gennaio 1951');
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal).not.toContainText('Tetto corrente');
    await expect(proposal).not.toContainText('Prima chiusura utile');
    expect(server.orders).toHaveLength(1);
    expect(await office.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    // Il Registro impila numero/testo, stato e ritiro: niente riga schiacciata.
    const act = register(page).locator('.order-register-act').first();
    await expect(act).toBeVisible();
    const layout = await act.evaluate(el => {
      const text = el.querySelector('.order-register-text').getBoundingClientRect();
      const state = el.querySelector('.order-register-state').getBoundingClientRect();
      const withdraw = el.querySelector('.order-register-withdraw').getBoundingClientRect();
      return {
        wrap: getComputedStyle(el).flexWrap,
        stateBelow: state.top >= text.top + text.height - 1,
        withdrawBelow: withdraw.top >= text.top + text.height - 1,
      };
    });
    expect(layout.wrap).toBe('wrap');
    expect(layout.stateBelow).toBe(true);
    expect(layout.withdrawBelow).toBe(true);
  });
});

test.describe('Compatibilità senza preventivo misurato', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('un preventivo precedente senza criterio del tetto resta leggibile', async ({ page }) => {
    installMockApi(page);
    const oldMeasure = { ...MEASURE };
    delete oldMeasure.maxExplanation;
    const server = installTreasuryServer(page, { measure: oldMeasure });
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    // Il «Perché?» decisionale resta; il blocco del solo tetto non esiste
    // perché il vecchio server non lo pubblica.
    await expect(proposal.locator('.council-proposal-why')).toHaveCount(1);
    await expect(proposal.locator('.council-proposal-cap')).toHaveCount(0);
    await expect(proposal).not.toContainText('Il tetto di 1,00 mld');
    expect(server.creates).toBe(1);
  });

  test('un server senza measure non crea la vecchia preparazione', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { omitMeasureFields: true, measure: null });
    await reachHud(page);
    await openGovernment(page);
    await expect(card(page)).toContainText('non espone il preventivo misurato');
    await expect(card(page).getByRole('button', { name: 'Prepara la misura', exact: true })).toHaveCount(0);
    expect(server.creates).toBe(0);
    expect(server.createBodies).toEqual([]);
  });

  test('una preparazione già registrata resta leggibile e firmabile senza preventivo', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { omitMeasureFields: true, measure: null, seedProposal: true });
    server.proposal.intentKey = 'tesoro preparazione rientro debito';
    server.proposal.content = {
      title: 'Preparare un piano di rientro del debito',
      problem: 'Il debito pubblico è al 48% del PIL.',
      action: 'Chiedere al Tesoro di preparare un piano di rientro del debito.',
      cost: null,
      expectedEffect: null,
      risk: 'La preparazione non riduce il debito.',
    };
    server.proposal.status = 'approved';
    await reachHud(page);
    await openGovernment(page);
    await expect(card(page)).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    await expect(card(page).locator('#council-proposal-action')).toBeVisible();
    await expect(card(page)).toContainText('Non misurato');
    await expect(card(page).locator('.council-proposal-why')).toHaveCount(0);
    // La registrazione legacy non è un rimborso tipizzato: il protocollo
    // precedente continua a firmare senza preventivo.
    await expect(card(page).getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    expect(server.creates).toBe(0);
  });

  test('un rimborso tipizzato su un server senza preventivo non si approva e si può respingere', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { omitMeasureFields: true, measure: null, seedProposal: true });
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-status', 'proposed');
    await expect(proposal).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    // Un server precedente non pubblica la misura: lo si dice per quello che
    // è (nessun preventivo esposto), senza fingere un tetto corrente.
    await expect(proposal).toContainText('Questo server non espone il preventivo misurato');
    await expect(proposal.getByRole('button', { name: 'Approva la proposta', exact: true })).toHaveCount(0);
    const reject = proposal.getByRole('button', { name: 'Rifiuta la proposta', exact: true });
    await expect(reject).toBeEnabled();
    await reject.click();
    await expect(proposal).toHaveAttribute('data-status', 'rejected');
    expect(server.decisions).toHaveLength(1);
    expect(server.decisions[0].decision).toBe('reject');
  });

  test('una preparazione storica con preventivo fresco non mostra il blocco del rimborso', async ({ page }) => {
    installMockApi(page);
    const server = installTreasuryServer(page, { seedProposal: true });
    server.proposal.intentKey = 'tesoro preparazione rientro debito';
    server.proposal.status = 'approved';
    server.proposal.content = {
      title: 'Preparare un piano di rientro del debito',
      problem: 'Il debito pubblico è al 48% del PIL.',
      action: 'Chiedere al Tesoro di preparare un piano di rientro del debito.',
      cost: null,
      expectedEffect: null,
      risk: 'La preparazione non riduce il debito.',
    };
    server.proposal.execution = {
      state: 'planned', actionId: null, amountMld: null, signedDate: null, appliedDate: null, receipt: null,
    };
    await reachHud(page);
    await openGovernment(page);
    const proposal = card(page);
    await expect(proposal).toHaveAttribute('data-proposal-id', 'proposal-retirement-1');
    // C'è un preventivo fresco, ma la proposta NON è un rimborso: nessun blocco
    // del rimborso, nessun «Perché?» preso dal preventivo massimo.
    await expect(proposal.locator('.council-proposal-measure')).toHaveCount(0);
    await expect(proposal.locator('.council-proposal-why')).toHaveCount(0);
    await expect(proposal.locator('#council-proposal-amount')).toHaveCount(0);
    await expect(proposal.locator('#council-proposal-action')).toBeVisible();
    await expect(proposal.getByRole('button', { name: 'Firma la bozza', exact: true })).toBeEnabled();
    expect(server.creates).toBe(0);
  });
});
