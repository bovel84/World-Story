/**
 * P1 Task C2b — esecuzione canonica dell'atto del Tesoro nei due percorsi.
 * =======================================================================
 *
 * L'atto tipizzato (`tesoro:rimborso-nominale`) esiste due volte: alla firma
 * (nessuna cassa mossa) e alla **chiusura** di un avanzamento che ha trascorso
 * tempo. Questo test verifica che entrambi i confini canonici — il turno
 * ordinario (`TurnPipelineService`) e la chiusura del playback in pausa
 * (`PlaybackService` via `GameSession`) — eseguano l'atto **una volta sola**:
 *
 *  - dentro la transazione del completamento, prima della pulizia della coda
 *    (l'ordine reale è ancora in `pending_actions`) e prima dello snapshot
 *    durevole (cassa, ricevuta e stato dell'atto nello stesso commit);
 *  - con l'importo **firmato** e solo quello: nessuna stima percentuale
 *    generica può gravare su un atto tipizzato, e una prosa che somiglia al
 *    comando non esenta nulla senza la prova del server;
 *  - con la regola della data in un solo posto: una firma senza giorno di gioco
 *    non si liquida, resta in coda per la prima chiusura utile;
 *  - con il rollback completo: un errore nella transazione annulla cassa,
 *    ricevuta e cache RAM insieme.
 *
 * SQLite temporaneo, `GameSession` reale con provider finto, nessuna rete,
 * nessun DB live.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as material from '../src/core/simulation/MaterialEconomy';
import type { ResourceStock } from '../src/core/simulation/MaterialEconomy';

const TEST_DB = path.join(
  os.tmpdir(),
  `world-story-treasury-exec-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let repos: any;
let registry: any;
let acts: any;
let proposals: any;
let gameRepository: any;

const WORLD_ID = 'c2b_treasury_execution_world';
const REGION_ID = `${WORLD_ID}_ITA`;
const ITALY_2000_WORLD = 'd13_italy_2000';
const ITALY_2000_HOME = `${ITALY_2000_WORLD}_pax-736`;
const START_DATE = '2000-01-01';
/** Chiusura del primo salto di 30 giorni. */
const FIRST_CLOSE = '2000-01-31';
const SECOND_CLOSE = '2000-03-01';

interface GameFixture {
  gameId: string;
  session: any;
  branchId: string;
  polityId: string;
}

/** Il caso della scheda: cassa 22,92 mld e 1.249,14 mld di titoli. */
function goldenStock(over: Partial<ResourceStock> = {}): ResourceStock {
  return {
    money: 22.92,
    debts: [
      {
        id: 'debt-a', label: 'Titolo 10 anni', principal: 900, annualRatePct: 4.5,
        issuedDate: '1998-01-01', maturityDate: '2012-01-01', termYears: 10,
      },
      {
        id: 'debt-b', label: 'Titolo 15 anni', principal: 349.14, annualRatePct: 2,
        issuedDate: '1998-01-01', maturityDate: '2015-01-01', termYears: 15,
      },
    ],
    food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [],
    ...over,
  };
}

function stockOf(fixture: GameFixture): ResourceStock {
  return repos.resourceRepository.get(fixture.gameId, fixture.polityId)!.stock;
}

function effectsOf(fixture: GameFixture): any[] {
  return db.prepare(
    'SELECT * FROM council_treasury_effects WHERE game_id = ? ORDER BY action_id ASC',
  ).all(fixture.gameId);
}

function effectOf(fixture: GameFixture, actionId: string): any {
  return db.prepare(
    'SELECT * FROM council_treasury_effects WHERE game_id = ? AND action_id = ?',
  ).get(fixture.gameId, actionId);
}

function queueRow(gameId: string, actionId: string): any {
  return db.prepare('SELECT * FROM pending_actions WHERE game_id = ? AND id = ?')
    .get(gameId, actionId);
}

function readSave(saveId: string): any {
  return JSON.parse(
    (db.prepare('SELECT data FROM saves WHERE id = ?').get(saveId) as any).data,
  );
}

function setStock(fixture: GameFixture, stock: ResourceStock): void {
  repos.resourceRepository.upsert(fixture.gameId, fixture.polityId, stock, 1, fixture.session.getCurrentDate());
  fixture.session.nationState.invalidateResourceStock(fixture.polityId);
}

/**
 * Firma **vera** del Tesoro con l'ordine reale in coda: stessa sequenza di
 * C1/C2a (proposta → approvazione → firma che accoda), poi la registrazione
 * dell'effetto. Il test non inventa né un ID né un testo.
 */
function signAct(
  fixture: GameFixture,
  options: { amountMld?: number; anchorDate?: string; branchId?: string } = {},
): { actionId: string; text: string } {
  const amount = options.amountMld ?? 1;
  const anchorDate = options.anchorDate ?? START_DATE;
  const scope = {
    gameId: fixture.gameId,
    branchId: options.branchId ?? fixture.branchId,
    seat: 'tesoro' as const,
    mandate: `tesoro@${fixture.polityId}:governo`,
  };
  const text = acts.formatTreasuryRetirementActionText(amount);
  const created = proposals.create({
    scope: scope as any,
    anchor: { turn: 1, date: anchorDate, worldRevision: 7 },
    intentKey: acts.TESORO_RETIREMENT_INTENT_KEY,
    content: {
      title: 'Rimborso del debito',
      problem: 'Il debito costa interessi ogni anno e la cassa può ridurlo.',
      action: text,
      cost: null,
      expectedEffect: null,
      risk: 'La cassa impegnata non sarà disponibile per altre spese.',
    },
    actor: 'tesoro',
  });
  const approved = proposals.decide({
    scope: scope as any,
    id: created.proposal.id,
    version: created.proposal.version,
    anchor: { turn: 1, date: anchorDate, worldRevision: 7 },
    decision: 'approve',
    actor: 'presidente',
  });
  const signed = proposals.sign(
    {
      scope: scope as any,
      id: created.proposal.id,
      version: approved.version,
      anchor: { turn: 1, date: anchorDate, worldRevision: 7 },
    },
    (queuedText: string) => {
      const queued = fixture.session.queueAction(queuedText);
      return { id: queued.id };
    },
  );
  acts.register({
    gameId: fixture.gameId,
    branchId: options.branchId ?? fixture.branchId,
    polityId: fixture.polityId,
    actionId: signed.actionId,
    amountMld: amount,
  });
  return { actionId: signed.actionId, text };
}

function newGame(): GameFixture {
  // Ogni partita riparte dal proprio stato: nessun esito o numero di eventi
  // del test precedente può sopravvivere alla fixture.
  eventsPerJump = 1;
  outcomeForActionId = null;
  const created = registry.createSession(WORLD_ID, 'Player', REGION_ID, '#FF0000');
  const polityId = created.region.polityId as string;
  const branchId = gameRepository.getHeadBranch(created.gameId)
    || gameRepository.ensureMainBranch(created.gameId);
  const fixture: GameFixture = { gameId: created.gameId, session: created.session, branchId, polityId };
  setStock(fixture, goldenStock());
  return fixture;
}

// ── Provider finto: eventi e esiti dichiarati dal test ────────────────────
let eventsPerJump = 1;
let ordinaryEventDate = '2000-01-15';
/** Esiti per azione: il test decide se l'atto è «accettato» dal modello. */
let outcomeForActionId: string | null = null;

/**
 * Cassa dopo un avanzamento **solo ordinario**: stesso periodo, stessa economia,
 * nessun atto tipizzato da pagare o rifiutare. Il confronto della cassa non è
 * mai «assoluto»: l'economia deterministica muove la cassa anche senza ordini.
 */
async function ordinaryOnlyCash(opts: {
  stock?: ResourceStock;
  playback?: boolean;
  jumps?: number;
} = {}): Promise<number> {
  const baseline = newGame();
  if (opts.stock) setStock(baseline, opts.stock);
  // Un ordine ordinario senza esito non paga la stima generica, ma tiene la
  // coda reale del playback non vuota (stesso percorso, stessa economia).
  baseline.session.queueAction('Osservare la situazione senza spendere');
  outcomeForActionId = null;
  eventsPerJump = opts.playback ? 2 : 1;
  let result: any = await baseline.session.processAllPendingActions(30);
  let guard = 0;
  while (result?.paused && guard++ < 5) {
    result = await baseline.session.continueSimulation(result.simulationId);
  }
  if ((opts.jumps ?? 1) > 1) {
    eventsPerJump = 1;
    await baseline.session.processAllPendingActions(30);
  }
  eventsPerJump = 1;
  return stockOf(baseline).money;
}

function provider() {
  return {
    consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
    async generate(mechanic: string) {
      if (mechanic === 'converter') {
        return { content: JSON.stringify({ type: 'action', text: 'ordine convertito' }) };
      }
      return { content: JSON.stringify({ type: 'develop', description: '', priority: 1 }) };
    },
    async stream(mechanic: string, _system: string, _user: string, onToken: (n: number) => void) {
      if (mechanic !== 'jump') throw new Error(`Unexpected streamed mechanic: ${mechanic}`);
      const events = eventsPerJump >= 2
        ? [
          { headline: 'Prima svolta', description: 'Primo evento del periodo.', date: '2000-01-15', mapChanges: [] },
          { headline: 'Seconda svolta', description: 'Secondo evento del periodo.', date: '2000-01-25', mapChanges: [] },
        ]
        : [
          { headline: 'Svolta del periodo', description: 'Evento del percorso ordinario.', date: ordinaryEventDate, mapChanges: [] },
        ];
      const content = JSON.stringify({
        events,
        narration: 'Fixture',
        worldChanges: { regionOwners: {}, regionColors: {} },
        voided: [],
        startChat: [],
        relationshipChanges: [],
        actionOutcomes: outcomeForActionId
          ? [{ actionId: outcomeForActionId, status: 'accepted', summary: 'Il Tesoro procede come firmato.' }]
          : [],
      });
      onToken(content.length);
      return { content };
    },
    clearCache() {},
  };
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.42);
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  repos = await import('../src/repositories');
  const actsModule = await import('../src/repositories/council-treasury-act.repository');
  acts = { ...actsModule, ...actsModule.councilTreasuryActRepository };
  proposals = (await import('../src/repositories/council-proposal.repository')).councilProposalRepository;
  gameRepository = repos.gameRepository;
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(provider() as any);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'C2b Treasury Execution', description: '', startDate: START_DATE,
      basePrompt: 'Test', historicalAccuracy: 0.8,
    },
    [{
      id: REGION_ID, name: 'Italia', color: '#FF0000', owner: 'ITA',
      population: 59_000_000, gdp: 2300, militaryPower: 110, flag: 'ITA', coastal: true,
      borders: [], objects: [],
    }],
  );
  const { openingIdentityMetadata } = await import('../src/scenario/world-naming');
  const metadata = openingIdentityMetadata({ presetId: 'millennium_dawn', asOf: START_DATE, schemaVersion: 1 });
  repos.worldRepository.createWithRegions(
    { id: ITALY_2000_WORLD, templateId: 'millennium_dawn', name: 'Millennium Dawn — Italia 2000', startDate: START_DATE, basePrompt: 'Fixture isolata' },
    [
      { id: ITALY_2000_HOME, name: 'Roma', owner: 'ITA', flag: 'ITA', population: 40_000_000, gdp: 800, militaryPower: 70, geojson: '{"type":"Feature","properties":{"surface_type":"Coastal"},"geometry":null}', metadata: { ...metadata, isCapitalProvince: true }, objects: [{ type: 'factory', level: 44 }] },
      { id: `${ITALY_2000_WORLD}_north`, name: 'Provincia del Nord', owner: 'ITA', flag: 'ITA', population: 17_000_000, gdp: 346, militaryPower: 25, metadata: { ...metadata, isCapitalProvince: false } },
    ],
  );
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* fixture temporanea */ }
});

describe('D13 — Italia 2000, due mesi e rimborso separato dal bilancio', () => {
  it('due aperture uguali, cassa riconciliata e un solo rimborso alla data firmata', async () => {
    eventsPerJump = 1;
    outcomeForActionId = null;
    const make = async (label: string): Promise<GameFixture> => {
      const created = registry.createSession(ITALY_2000_WORLD, label, ITALY_2000_HOME, '#008C45');
      await created.ready;
      return { gameId: created.gameId, session: created.session,
        branchId: gameRepository.getHeadBranch(created.gameId) || gameRepository.ensureMainBranch(created.gameId), polityId: 'ITA' };
    };
    const ordinary = await make('Senza ordini');
    const signed = await make('Con rimborso');
    const initial = ordinary.session.getOpeningSnapshot();
    expect(initial).toMatchObject({ date: START_DATE, turn: 1, account: {
      population: 62_825_532, nominalGdpUsdBillions: 1_146, gdpPerCapitaUsd: 18_241, money: 22.92, debt: 1249.14,
      monthlyRevenue: 9.88, monthlyExpenses: 6.25, monthlyBalance: 3.63,
    } });
    expect(signed.session.getOpeningSnapshot()).toEqual(initial);
    expect(ordinary.session.getCountryInitialProfile()?.openingPolicy).toBe('italy-millennium-2000-v1');
    const spy = vi.spyOn(material, 'advanceStock');
    const closed = async (game: GameFixture, days: number, date: string, turn: number, act = 0) => {
      spy.mockClear();
      const cashBefore = stockOf(game).money;
      const accountBefore = game.session.getNationalAccounts().ITA;
      let result = act ? await game.session.processAllPendingActions(days) : await game.session.processWorldAdvance(days);
      for (let count = 0; result?.paused && count < 10; count++) result = await game.session.continueSimulation(result.simulationId);
      expect(game.session.getCurrentDate()).toBe(date);
      expect(game.session.getCurrentTurn()).toBe(turn);
      // Solo i tick datati sono subperiodi canonici; il Dossier usa lo
      // stesso calcolo senza data per le proprie proiezioni in sola lettura.
      const periods = spy.mock.calls.flatMap((call, index) =>
        call[1].polityId === 'ITA' && call[4] ? [{ days: call[2], tick: spy.mock.results[index].value }] : []);
      expect(periods.reduce((total, period) => total + period.days, 0)).toBe(days);
      const saldo = periods.reduce((total, period) => total + period.tick.budget.periodBalance, 0);
      const stock = stockOf(game);
      expect(stock.money).toBeCloseTo(cashBefore + saldo - act, 5);
      const account = game.session.getNationalAccounts().ITA;
      expect(account.population - accountBefore.population).toBeGreaterThan(1500);
      expect(account.population - accountBefore.population).toBeLessThan(5000);
      expect(account.nominalGdpUsdBillions / accountBefore.nominalGdpUsdBillions - 1).toBeGreaterThanOrEqual(0.001);
      expect(account.nominalGdpUsdBillions / accountBefore.nominalGdpUsdBillions - 1).toBeLessThanOrEqual(0.002);
      return { stock, account, saldo };
    };
    try {
      ordinaryEventDate = '2000-01-15';
      const jan = await closed(ordinary, 31, '2000-02-01', 2);
      expect(material.debtOf(jan.stock)).toBe(1249.14);
      expect(effectsOf(ordinary)).toHaveLength(0);
      // Ripresa da uno snapshot autentico, non solo lettura a caldo.
      const saved = ordinary.session.save('Italia 2000, primo mese');
      const snapshot = readSave(saved.saveId);
      expect(() => ordinary.session.loadFromSave(snapshot)).not.toThrow();
      expect(ordinary.session.getOpeningSnapshot()).toEqual(initial);
      expect(ordinary.session.getCountryInitialProfile()?.openingPolicy).toBe('italy-millennium-2000-v1');
      expect(stockOf(ordinary).money).toBe(jan.stock.money);
      const forged = structuredClone(snapshot);
      forged.countryInitialProfiles.profiles.find((profile: any) => profile.polityId === 'ITA').openingPolicy = 'future-unknown';
      expect(() => ordinary.session.loadFromSave(forged)).toThrow('country_initial_profile_snapshot_invalid');
      expect(stockOf(ordinary).money).toBe(jan.stock.money);

      const { actionId } = signAct(signed);
      expect(stockOf(signed).money).toBe(22.92);
      expect(effectOf(signed, actionId).status).toBe('pending');
      outcomeForActionId = actionId;
      const signedJan = await closed(signed, 31, '2000-02-01', 2, 1);
      expect(material.debtOf(signedJan.stock)).toBe(1248.14);
      const effect = effectOf(signed, actionId);
      expect(effect).toMatchObject({ status: 'applied', applied_date: '2000-02-01' });
      const receipt = JSON.parse(effect.receipt_json);
      expect(receipt).toMatchObject({ amountMld: 1, grossDebtBeforeMld: 1249.14, grossDebtAfterMld: 1248.14 });
      expect(receipt.cashBeforeMld - receipt.cashAfterMld).toBeCloseTo(1, 10);

      ordinaryEventDate = '2000-02-15';
      outcomeForActionId = null;
      const feb = await closed(ordinary, 29, '2000-03-01', 3);
      const signedFeb = await closed(signed, 29, '2000-03-01', 3);
      expect(material.debtOf(feb.stock)).toBe(1249.14);
      expect(material.debtOf(signedFeb.stock)).toBe(1248.14);
      expect(effectsOf(signed)).toHaveLength(1);
      expect(effectOf(signed, actionId).receipt_json).toBe(effect.receipt_json);
      expect(signed.session.getOpeningSnapshot()).toEqual(initial);
      console.info('[D13] Italia fixture', [jan, feb, signedJan, signedFeb].map(({ stock, account, saldo }) => ({
        cassa: stock.money, debito: material.debtOf(stock), pop: account.population, pil: account.nominalGdpUsdBillions, saldo,
      })));
    } finally {
      spy.mockRestore();
      ordinaryEventDate = '2000-01-15';
      outcomeForActionId = null;
    }
  }, 120_000);
});

describe('C2b — turno ordinario', () => {
  it('esegue l’atto firmato una volta sola, con l’importo esatto e senza stima generica', async () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;

    // Firma ≠ pagamento: la cassa è ancora quella iniziale.
    expect(effectOf(fixture, actionId).status).toBe('pending');
    expect(stockOf(fixture).money).toBe(22.92);

    const processed = await fixture.session.processAllPendingActions(30);
    expect(Array.isArray(processed)).toBe(true);
    const order = (processed as any[]).find(item => item.id === actionId);
    expect(order.status).toBe('completed');
    // Nessuna voce di spesa generica: l'atto tipizzato non paga la stima 25%.
    expect(order.result.settlement).toBeUndefined();

    const effect = effectOf(fixture, actionId);
    expect(effect.status).toBe('applied');
    expect(effect.applied_date).toBe(FIRST_CLOSE);
    expect(effect.branch_id).toBe(fixture.branchId);
    expect(effect.polity_id).toBe(fixture.polityId);
    const receipt = JSON.parse(effect.receipt_json);
    expect(receipt).toMatchObject({
      actionId,
      polityId: fixture.polityId,
      signedDate: START_DATE,
      appliedDate: FIRST_CLOSE,
      amountMld: 1,
    });
    expect(receipt.retired).toHaveLength(1);
    expect(receipt.retired[0].label).toBe('Titolo 10 anni');
    // L'esito dell'ordine è quello della chiusura reale: la cronaca del modello
    // non può descrivere (o smentire) un pagamento che non ha eseguito.
    expect(order.result.outcome).toMatchObject({ status: 'accepted' });
    expect(order.result.outcome.summary).toBe(acts.describeExecutedTreasuryAct(receipt));
    expect(order.result.outcome.summary).not.toBe('Il Tesoro procede come firmato.');

    // Cassa, debito e ricevuta sono la stessa scrittura: il saldo persistito è
    // esattamente quello della ricevuta (nessun secondo addebito).
    const stock = stockOf(fixture);
    expect(stock.money).toBe(receipt.cashAfterMld);
    const principal = stock.debts.reduce((sum: number, debt: any) => sum + debt.principal, 0);
    expect(Math.round(principal * 1000) / 1000).toBe(receipt.grossDebtAfterMld);
    expect(receipt.grossDebtAfterMld).toBeCloseTo(1248.14, 10);
    expect(receipt.cashAfterMld - receipt.cashBeforeMld).toBeCloseTo(-1, 10);

    // L'ordine è stato consumato; lo stato dell'atto vive nella sua tabella.
    expect(queueRow(fixture.gameId, actionId)).toBeUndefined();
    // La cronaca dell'atto viene dai numeri della ricevuta, non dal modello.
    const turnRow = db.prepare(
      'SELECT events FROM turn_results WHERE game_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fixture.gameId) as any;
    const events = JSON.parse(turnRow.events);
    expect(events.some((line: string) => line.includes('Il Tesoro esegue il rimborso di 1,00 miliardi'))).toBe(true);

    // Il checkpoint durevole porta la scorta e la ricevuta dell'atto chiuso:
    // cassa, effetto e snapshot sono lo stesso commit.
    const saved = readSave(fixture.session.save(`cp-${randomUUID()}`).saveId);
    expect(saved.legacyTreasury.stock.money).toBe(receipt.cashAfterMld);
    expect(saved.legacyTreasury.effects).toHaveLength(1);
    expect(saved.legacyTreasury.effects[0]).toMatchObject({
      actionId,
      status: 'applied',
      appliedDate: FIRST_CLOSE,
    });
    expect(saved.legacyTreasury.effects[0].receipt.appliedDate).toBe(FIRST_CLOSE);

    // Replay della stessa chiusura: nessuna seconda spesa, nessuna seconda riga.
    const moneyBeforeReplay = stockOf(fixture).money;
    const replay = acts.settle({
      gameId: fixture.gameId, branchId: fixture.branchId, polityId: fixture.polityId,
      actionId, endDate: FIRST_CLOSE, turn: 2,
    });
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(stockOf(fixture).money).toBe(moneyBeforeReplay);
    const otherDate = acts.settle({
      gameId: fixture.gameId, branchId: fixture.branchId, polityId: fixture.polityId,
      actionId, endDate: SECOND_CLOSE, turn: 3,
    });
    expect(otherDate).toMatchObject({ ok: false, code: 'already_applied' });
    expect(stockOf(fixture).money).toBe(moneyBeforeReplay);
    expect(effectsOf(fixture)).toHaveLength(1);
    expect(effectOf(fixture, actionId).receipt_json).toBe(effect.receipt_json);

    // Un turno successivo non ritrova alcun atto pendente: non può ripagare.
    outcomeForActionId = null;
    await fixture.session.processAllPendingActions(30);
    expect(effectsOf(fixture)).toHaveLength(1);
    expect(effectOf(fixture, actionId).receipt_json).toBe(effect.receipt_json);
  }, 60_000);

  it('non esenta una prosa non firmata: resta un ordine a stima generica', async () => {
    const fixture = newGame();
    // Stesso testo formattato del comando, ma nessuna firma né effetto: il
    // modello non può rendere tipizzato un ordine con la sola prosa.
    const text = acts.formatTreasuryRetirementActionText(1);
    const queued = fixture.session.queueAction(text);
    outcomeForActionId = queued.id;

    const processed = await fixture.session.processAllPendingActions(30) as any[];
    const order = processed.find(item => item.id === queued.id);
    expect(order.status).toBe('completed');
    // La stima generica è l'unica contabilità ammessa senza prova server.
    expect(order.result.settlement).toMatchObject({ actionId: queued.id, kind: 'charged' });
    expect(order.result.settlement.chargedMld).toBeGreaterThan(0);
    // Nessun effetto tipizzato e nessun titolo estinto.
    expect(effectsOf(fixture)).toHaveLength(0);
    const principal = stockOf(fixture).debts.reduce((sum: number, debt: any) => sum + debt.principal, 0);
    expect(Math.round(principal * 1000) / 1000).toBe(1249.14);
    expect(stockOf(fixture).money).toBeLessThan(22.92);
  }, 60_000);

  it('una cassa che non copre più l’importo firmato chiude l’atto senza ripetizione', async () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;
    // Dopo la firma i titoli eleggibili spariscono: il motore puro non può
    // eseguire il rimborso e non deve «riparare» nulla.
    setStock(fixture, goldenStock({ money: 0.4, debts: [] }));

    await fixture.session.processAllPendingActions(30);

    const effect = effectOf(fixture, actionId);
    expect(effect).toMatchObject({ status: 'skipped', applied_date: null, receipt_json: null });
    expect(stockOf(fixture).debts).toHaveLength(0);
    const turnRow = db.prepare(
      'SELECT events FROM turn_results WHERE game_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fixture.gameId) as any;
    const events = JSON.parse(turnRow.events);
    expect(events.some((line: string) => line.includes('Il Tesoro non esegue il rimborso di 1,00 miliardi'))).toBe(true);
    // L'ordine è stato consumato: nessuna seconda occasione, nessuna riga nuova.
    expect(queueRow(fixture.gameId, actionId)).toBeUndefined();
    outcomeForActionId = null;
    await fixture.session.processAllPendingActions(30);
    expect(effectOf(fixture, actionId).status).toBe('skipped');
    expect(effectsOf(fixture)).toHaveLength(1);
  }, 60_000);

  it('un rifiuto per capitale insufficiente non addebita la stima generica e chiude l’esito come respinto', async () => {
    const ordinaryCash = await ordinaryOnlyCash({ stock: goldenStock({ debts: [] }) });
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;
    // La cassa c'è, i titoli eleggibili no: il motore rifiuta per capitale, non
    // per cassa. La stima generica non deve trasformare il rifiuto in una spesa.
    setStock(fixture, goldenStock({ debts: [] }));
    const moneyBefore = stockOf(fixture).money;
    expect(moneyBefore).toBe(22.92);

    const processed = await fixture.session.processAllPendingActions(30) as any[];
    const order = processed.find(item => item.id === actionId);
    expect(order.status).toBe('completed');
    // Zero stima generica: nessuna voce, nessuna scrittura di cassa oltre
    // all'avanzamento ordinario del periodo.
    expect(order.result.settlement).toBeUndefined();
    expect(stockOf(fixture).money).toBe(ordinaryCash);
    expect(stockOf(fixture).money).not.toBe(moneyBefore);
    // L'atto è terminale e l'esito canonico è il rifiuto, non la prosa del modello.
    expect(effectOf(fixture, actionId)).toMatchObject({
      status: 'skipped', applied_date: null, receipt_json: null,
    });
    const expectedReason = acts.describeRejectedTreasuryAct({
      amountMld: 1, code: 'settlement_rejected', reason: 'principal_insufficient',
    });
    expect(order.result.outcome).toMatchObject({ status: 'rejected', summary: expectedReason });
    expect(order.result.outcome.summary).toContain("i titoli eleggibili non coprono più l'importo firmato");
    expect(order.result.narration).toBe(expectedReason);

    const turnRow = db.prepare(
      'SELECT events FROM turn_results WHERE game_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fixture.gameId) as any;
    const events = JSON.parse(turnRow.events);
    expect(events.some((line: string) => line.includes('Il Tesoro non esegue il rimborso di 1,00 miliardi'))).toBe(true);
    // Nessuna riga di spesa ordinaria accanto al rifiuto.
    expect(events.some((line: string) => line.includes('💸'))).toBe(false);
    outcomeForActionId = null;
  }, 60_000);
});

describe('C2b — playback in pausa', () => {
  it('chiude l’atto alla chiusura del run, non al checkpoint intermedio', async () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;
    eventsPerJump = 2;

    const paused = await fixture.session.processAllPendingActions(30);
    expect(paused).toMatchObject({ paused: true });
    // Primo evento: il checkpoint intermedio non tocca l'atto (l'economia del
    // passo sì, la cassa dell'atto no).
    expect(effectOf(fixture, actionId)).toMatchObject({
      status: 'pending', applied_date: null, receipt_json: null,
    });
    const principalAtPause = stockOf(fixture).debts
      .reduce((sum: number, debt: any) => sum + debt.principal, 0);
    expect(Math.round(principalAtPause * 1000) / 1000).toBeCloseTo(1249.14, 10);
    expect(queueRow(fixture.gameId, actionId).status).not.toBe('completed');

    // Il playback pausa a ogni checkpoint d'evento: si continua finché il run
    // non raggiunge la destinazione, e solo allora l'atto si chiude.
    let closed: any = paused;
    let guard = 0;
    while (closed?.paused && guard++ < 5) {
      closed = await fixture.session.continueSimulation((paused as any).simulationId);
      if (closed?.paused) {
        expect(effectOf(fixture, actionId).status).toBe('pending');
      }
    }
    expect(closed).toMatchObject({ paused: false });

    const effect = effectOf(fixture, actionId);
    expect(effect.status).toBe('applied');
    // La data applicata è quella della chiusura del run, non dell'evento.
    expect(effect.applied_date).toBe(fixture.session.getCurrentDate());
    const receipt = JSON.parse(effect.receipt_json);
    expect(receipt.amountMld).toBe(1);
    expect(stockOf(fixture).money).toBe(receipt.cashAfterMld);
    expect(queueRow(fixture.gameId, actionId)).toBeUndefined();
    eventsPerJump = 1;
  }, 60_000);

  it('una firma di oggi nel playback resta pending/queued/not_started e non paga a zero giorni', async () => {
    const ordinaryCash = await ordinaryOnlyCash({ stock: goldenStock(), playback: true });
    const ordinaryCashTwo = await ordinaryOnlyCash({ stock: goldenStock(), playback: true, jumps: 2 });
    const fixture = newGame();
    // Firma alla data di destinazione del run: il playback chiude a zero giorni.
    const { actionId } = signAct(fixture, { anchorDate: FIRST_CLOSE });
    outcomeForActionId = actionId;
    eventsPerJump = 2;
    const moneyBefore = stockOf(fixture).money;
    const debtsBefore = stockOf(fixture).debts;

    let closed: any = await fixture.session.processAllPendingActions(30);
    let guard = 0;
    while (closed?.paused && guard++ < 5) {
      closed = await fixture.session.continueSimulation(closed.simulationId);
    }
    eventsPerJump = 1;
    expect(closed).toMatchObject({ paused: false });
    expect(fixture.session.getCurrentDate()).toBe(FIRST_CLOSE);

    // Nessun pagamento a zero giorni: atto e ordine restano vivi, DB e RAM.
    expect(effectOf(fixture, actionId)).toMatchObject({
      status: 'pending', applied_date: null, receipt_json: null,
    });
    expect(queueRow(fixture.gameId, actionId)).toMatchObject({
      status: 'pending', delivery_status: 'queued', execution_status: 'not_started',
    });
    expect(fixture.session.getPendingActions().find((action: any) => action.id === actionId))
      .toMatchObject({ status: 'pending', deliveryStatus: 'queued', executionStatus: 'not_started' });
    // Solo il movimento ordinario del periodo, nessun pagamento dell'atto.
    expect(stockOf(fixture).money).toBe(ordinaryCash);
    expect(stockOf(fixture).money).not.toBe(moneyBefore);
    expect(stockOf(fixture).debts).toEqual(debtsBefore);

    // Il primo avanzamento che trascorre tempo chiude l'atto, una volta sola.
    await fixture.session.processAllPendingActions(30);
    const settled = effectOf(fixture, actionId);
    expect(settled).toMatchObject({ status: 'applied', applied_date: SECOND_CLOSE });
    expect(JSON.parse(settled.receipt_json).signedDate).toBe(FIRST_CLOSE);
    expect(queueRow(fixture.gameId, actionId)).toBeUndefined();
    // Il saldo ordinario del secondo periodo meno l'importo firmato: nessun
    // secondo addebito e nessun pagamento «a zero giorni».
    expect(stockOf(fixture).money).toBeCloseTo(ordinaryCashTwo - 1, 6);
    expect(stockOf(fixture).money).not.toBe(ordinaryCashTwo);
    outcomeForActionId = null;
  }, 60_000);

  it('un rifiuto economico nel playback non addebita la stima generica e chiude l’esito come respinto', async () => {
    const ordinaryCash = await ordinaryOnlyCash({ stock: goldenStock({ debts: [] }), playback: true });
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;
    setStock(fixture, goldenStock({ debts: [] }));
    eventsPerJump = 2;
    const moneyBefore = stockOf(fixture).money;

    let closed: any = await fixture.session.processAllPendingActions(30);
    let guard = 0;
    while (closed?.paused && guard++ < 5) {
      closed = await fixture.session.continueSimulation(closed.simulationId);
    }
    eventsPerJump = 1;
    expect(closed).toMatchObject({ paused: false });
    expect(stockOf(fixture).money).toBe(ordinaryCash);
    expect(stockOf(fixture).money).not.toBe(moneyBefore);
    expect(effectOf(fixture, actionId)).toMatchObject({
      status: 'skipped', applied_date: null, receipt_json: null,
    });
    const expectedReason = acts.describeRejectedTreasuryAct({
      amountMld: 1, code: 'settlement_rejected', reason: 'principal_insufficient',
    });
    const persisted = db.prepare(
      'SELECT status, summary FROM simulation_action_outcomes WHERE game_id = ? AND action_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fixture.gameId, actionId);
    expect(persisted).toMatchObject({ status: 'rejected', summary: expectedReason });
    outcomeForActionId = null;
  }, 60_000);

  it('un errore dopo la cassa ordinaria annulla anche l’addebito nel playback', async () => {
    const fixture = newGame();
    const ordinary = fixture.session.queueAction('Costruire una ferrovia');
    outcomeForActionId = ordinary.id;
    eventsPerJump = 2;
    const moneyBefore = stockOf(fixture).money;

    let paused: any = await fixture.session.processAllPendingActions(30);
    expect(paused).toMatchObject({ paused: true });
    // Secondo evento: il run resta in pausa con la coda ancora intatta.
    paused = await fixture.session.continueSimulation(paused.simulationId);
    expect(paused).toMatchObject({ paused: true });
    const moneyBeforeClose = stockOf(fixture).money;
    // L'ultimo step della chiusura addebita la cassa ordinaria; il guasto
    // arriva subito dopo e l'intera transazione deve tornare indietro.
    const boom = new Error('boom dopo la cassa del playback');
    const spy = vi.spyOn(gameRepository, 'addAction').mockImplementation(() => { throw boom; });
    await expect(fixture.session.continueSimulation(paused.simulationId))
      .rejects.toThrow('boom dopo la cassa del playback');
    spy.mockRestore();
    expect(stockOf(fixture).money).toBe(moneyBeforeClose);
    expect(queueRow(fixture.gameId, ordinary.id)).toBeTruthy();
    eventsPerJump = 1;
    outcomeForActionId = null;
  }, 60_000);
});

describe('C2b — zero giorni, ramo e rollback', () => {
  it('una firma di oggi non si liquida a zero giorni: resta in coda e si chiude dopo', async () => {
    const fixture = newGame();
    // La firma è datata alla data di chiusura del salto: nessun giorno trascorso.
    const { actionId } = signAct(fixture, { anchorDate: FIRST_CLOSE });
    outcomeForActionId = actionId;

    await fixture.session.processAllPendingActions(30);

    const retained = effectOf(fixture, actionId);
    expect(retained).toMatchObject({ status: 'pending', applied_date: null, receipt_json: null });
    expect(queueRow(fixture.gameId, actionId)).toMatchObject({
      status: 'pending', delivery_status: 'queued', execution_status: 'not_started',
    });
    expect(fixture.session.getPendingActions().some((action: any) => action.id === actionId)).toBe(true);
    const turnRow = db.prepare(
      'SELECT events FROM turn_results WHERE game_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fixture.gameId) as any;
    expect(JSON.parse(turnRow.events)
      .some((line: string) => line.includes('Il Tesoro non esegue ancora il rimborso'))).toBe(true);

    // Il primo avanzamento che trascorre tempo chiude l'atto, una volta sola.
    const dateBefore = fixture.session.getCurrentDate();
    expect(dateBefore).toBe(FIRST_CLOSE);
    await fixture.session.processAllPendingActions(30);

    const settled = effectOf(fixture, actionId);
    expect(settled.status).toBe('applied');
    expect(settled.applied_date).toBe(SECOND_CLOSE);
    expect(queueRow(fixture.gameId, actionId)).toBeUndefined();
    expect(JSON.parse(settled.receipt_json).signedDate).toBe(FIRST_CLOSE);
    const principal = stockOf(fixture).debts.reduce((sum: number, debt: any) => sum + debt.principal, 0);
    expect(Math.round(principal * 1000) / 1000).toBeCloseTo(1248.14, 10);
    outcomeForActionId = null;
  }, 60_000);

  it('l’atto di un altro ramo non si esegue in questo', async () => {
    const fixture = newGame();
    const otherBranch = randomUUID();
    db.prepare(
      'INSERT INTO game_branches (id, game_id, name, parent_branch_id, created_at) VALUES (?, ?, ?, NULL, ?)',
    ).run(otherBranch, fixture.gameId, 'altro', new Date().toISOString());
    // Effetto firmato sul ramo lasciato: non appartiene al ramo corrente.
    const { actionId } = signAct(fixture, { branchId: otherBranch });
    outcomeForActionId = actionId;
    // La firma è sul ramo altro, la coda reale è quella della partita: il
    // lotto corrente non la vede e non può eseguirla.
    const pending = acts.listPendingTreasuryActs({
      gameId: fixture.gameId, branchId: fixture.branchId, polityId: fixture.polityId,
    });
    expect(pending.map((act: any) => act.actionId)).not.toContain(actionId);

    await fixture.session.processAllPendingActions(30);

    expect(effectOf(fixture, actionId)).toMatchObject({
      branch_id: otherBranch, status: 'pending', applied_date: null, receipt_json: null,
    });
    const principal = stockOf(fixture).debts.reduce((sum: number, debt: any) => sum + debt.principal, 0);
    expect(Math.round(principal * 1000) / 1000).toBe(1249.14);
    outcomeForActionId = null;
  }, 60_000);

  it('un errore nella transazione annulla cassa, ricevuta e cache della scorta', async () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    outcomeForActionId = actionId;
    const before = stockOf(fixture);

    const boom = new Error('boom dopo la chiusura del Tesoro');
    // Il guasto arriva DOPO la chiusura dell'atto e prima della pulizia della
    // coda: il rollback deve riportare indietro entrambi.
    const spy = vi.spyOn(gameRepository, 'addAction').mockImplementation(() => { throw boom; });
    await expect(fixture.session.processAllPendingActions(30)).rejects.toThrow('boom dopo la chiusura del Tesoro');
    spy.mockRestore();

    // DB: cassa, titoli e atto sono tornati indietro insieme.
    const after = stockOf(fixture);
    // Le scorte materiali possono essere state riportate al tetto dalla lettura
    // precedente al provider (fuori dalla transazione): ciò che conta qui è la
    // contabilità dell'atto — cassa, titoli e tecnologie tornano com'erano.
    expect(after.money).toBe(before.money);
    expect(after.debts).toEqual(before.debts);
    expect(after.technologies).toEqual(before.technologies);
    expect(effectOf(fixture, actionId)).toMatchObject({
      status: 'pending', applied_date: null, receipt_json: null,
    });
    expect(queueRow(fixture.gameId, actionId)).toMatchObject({ status: 'pending' });
    // RAM: la cache è stata scartata, la lettura torna alla riga autoritativa.
    expect(fixture.session.getPendingActions().some((action: any) => action.id === actionId)).toBe(true);
    expect(fixture.session.resourceStock(fixture.polityId).money).toBe(before.money);
    expect(fixture.session.resourceStock(fixture.polityId).debts).toEqual(before.debts);

    // Senza guasto la stessa chiusura riesce: il fallimento non ha consumato l'atto.
    await fixture.session.processAllPendingActions(30);
    expect(effectOf(fixture, actionId).status).toBe('applied');
    outcomeForActionId = null;
  }, 60_000);
});
