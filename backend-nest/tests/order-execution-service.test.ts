/**
 * OrderExecutionService — test di isolamento dell'economia, del protocollo e
 * della coda ordini estratti da GameSession. Usa un DB temporaneo per la coda
 * (pending_actions ha FK su games); economia/protocollo sono puri.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { estimateOrderCost } from '../src/core/simulation/OrderCost';
import {
  TESORO_PREPARATION_ACTION_TEXT,
  buildTesoroPreparationProposal,
} from '../src/core/government/CouncilProposalCase';
import { normalizeCouncilIntentKey } from '../src/core/government/CouncilProposal';
import type { NationalAccount } from '../src/core/simulation/WorldStateEngine';
import type { ResourceStock } from '../src/core/simulation/MaterialEconomy';
import type { PendingAction } from '../src/game/OrderExecutionService';

const TEST_DB = path.join(os.tmpdir(), `world-story-order-exec-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let OrderExecutionService: any;
let repo: any;
const GAME_ID = 'order-exec-game';
const OTHER_GAME_ID = 'order-exec-other-game';

/** Una riga reale di coda: la firma del Consiglio accoda attraverso questa. */
function enqueueRow(gameId: string, text: string): { id: string } {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
    VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
  `).run(id, gameId, text, '2000-01-01T00:00:00.000Z');
  return { id };
}

function account(overrides: Partial<NationalAccount> = {}): NationalAccount {
  return {
    polityId: 'BWA', provinces: 10, population: 8_700_000, gdp: 400, militaryPower: 38,
    factories: 1, ports: 0, universities: 2, forces: 5, mobilized: 0,
    monthlyRevenue: 20, monthlyExpenses: 0.5, monthlyBalance: 19.5, annualGrowthRate: 0.02,
    stability: 52, defenceBurdenPct: 1.4, warEffort: 20, socialTension: 20,
    nominalGdpUsdBillions: 1000, gdpPerCapitaUsd: 9_500, government: 'Repubblica', ...overrides,
  };
}

function stock(overrides: Partial<ResourceStock> = {}): ResourceStock {
  return {
    money: 1000, debts: [], food: 0, clothing: 0, weapons: 0, fuel: 0, research: 0, technologies: [],
    ...overrides,
  };
}

function debt(principal: number) {
  return {
    id: `d-${principal}`, label: 'Test', principal, annualRatePct: 3,
    issuedDate: '1951-01-01', maturityDate: '1961-01-01', termYears: 10,
  };
}

function makeService(opts: { account?: NationalAccount; stock?: ResourceStock; strict?: boolean; playable?: boolean } = {}) {
  const acct = opts.account ?? account();
  let current = opts.stock ?? stock();
  const saved: ResourceStock[] = [];
  const service = new OrderExecutionService({
    gameId: GAME_ID,
    assertPlayable: () => { if (opts.playable === false) throw new Error('game_over'); },
    worldId: 'w',
    isStrictGame: () => opts.strict === true,
    playerPolityId: () => 'BWA',
    playerPolity: () => 'BWA',
    accounts: () => ({ BWA: acct }),
    resourceStock: () => current,
    saveResourceStock: (_polityId: string, s: ResourceStock) => { current = s; saved.push(s); },
    buildGameData: () => ({}),
    enhanceOrder: async (_g: unknown, text: string) => ({ text }),
    convertActionsBatch: async () => [],
  });
  return { service, saved, getStock: () => current };
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  db.prepare(`INSERT INTO worlds (id, name, description, start_date, base_prompt) VALUES ('oe-world', 'OE', '', '1951-01-01', '')`).run();
  db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'oe-world', 1, '1951-01-01')`).run(GAME_ID);
  db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'oe-world', 1, '1951-01-01')`).run(OTHER_GAME_ID);
  const mod = await import('../src/game/OrderExecutionService');
  OrderExecutionService = mod.OrderExecutionService;
  repo = (await import('../src/repositories/council-proposal.repository')).councilProposalRepository;
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = TEST_DB + suffix;
      if (fs.existsSync(f)) fs.rmSync(f);
    }
  } catch { /* tmp */ }
});

describe('OrderExecutionService — economia', () => {
  it('stima il costo dal conto nazionale', () => {
    const { service } = makeService();
    expect(service.estimateOrderCost('Costruire una ferrovia'))
      .toEqual(estimateOrderCost('Costruire una ferrovia', account()));
  });

  it('addebita un ordine accettato quando la cassa copre', () => {
    const { service, saved, getStock } = makeService({ stock: stock({ money: 1000 }) });
    const outcomes: any[] = [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }];
    const result = service.settleOrderCosts(outcomes, ['a1'], new Map([['a1', 'Costruire una ferrovia']]));
    expect(result.unfunded).toHaveLength(0);
    expect(result.lines).toHaveLength(1);
    expect(getStock().money).toBeLessThan(1000);
    expect(saved).toHaveLength(1);
  });

  it('annulla e dichiara non coperto un ordine senza cassa né credito', () => {
    // debito oltre il tetto → headroom 0; cassa 0 → nessuna copertura
    const { service } = makeService({ stock: stock({ money: 0, debts: [debt(100000)] }) });
    const outcomes: any[] = [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }];
    const result = service.settleOrderCosts(outcomes, ['a1'], new Map([['a1', 'Costruire una ferrovia']]));
    expect(result.unfunded).toHaveLength(1);
    expect(result.unfunded[0].actionId).toBe('a1');
    expect(outcomes[0].status).toBe('voided');
  });

  it('degrada a partial un ordine coperto solo in parte', () => {
    const { service } = makeService({ stock: stock({ money: 5, debts: [debt(100000)] }) });
    const outcomes: any[] = [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }];
    const result = service.settleOrderCosts(outcomes, ['a1'], new Map([['a1', 'Costruire una ferrovia']]));
    expect(outcomes[0].status).toBe('partial');
    expect(result.lines.some((l: string) => l.includes('solo in parte'))).toBe(true);
  });

  it('in strict non addebita nulla', () => {
    const { service } = makeService({ strict: true });
    const result = service.settleOrderCosts([{ actionId: 'a1', status: 'accepted' }], ['a1'], new Map([['a1', 'x']]));
    expect(result).toEqual({ lines: [], unfunded: [], entries: [] });
  });

  it('restituisce l\'effetto strutturato per decisione (charged / partial / unfunded)', () => {
    const rich = makeService({ stock: stock({ money: 1000 }) });
    const charged = rich.service.settleOrderCosts(
      [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }],
      ['a1'],
      new Map([['a1', 'Costruire una ferrovia']]),
    );
    expect(charged.entries).toHaveLength(1);
    expect(charged.entries[0]).toMatchObject({ actionId: 'a1', kind: 'charged' });
    expect(charged.entries[0].chargedMld).toBeGreaterThan(0);
    expect(charged.entries[0].chargedMld).toBe(charged.entries[0].requestedMld);
    expect(charged.entries[0].label.length).toBeGreaterThan(0);

    // Cassa insufficiente ma credito parziale → copertura parziale dichiarata.
    const partial = makeService({ stock: stock({ money: 5, debts: [debt(100000)] }) }).service
      .settleOrderCosts(
        [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }],
        ['a1'],
        new Map([['a1', 'Costruire una ferrovia']]),
      );
    expect(partial.entries[0]).toMatchObject({ actionId: 'a1', kind: 'partial' });
    expect(partial.entries[0].chargedMld).toBeLessThan(partial.entries[0].requestedMld);

    // Nessuna copertura → ordine annullato, addebito zero (nessun numero inventato).
    const unfunded = makeService({ stock: stock({ money: 0, debts: [debt(100000)] }) }).service
      .settleOrderCosts(
        [{ actionId: 'a1', action: 'Costruire una ferrovia', status: 'accepted' }],
        ['a1'],
        new Map([['a1', 'Costruire una ferrovia']]),
      );
    expect(unfunded.entries[0]).toMatchObject({ actionId: 'a1', kind: 'unfunded', chargedMld: 0 });
    expect(unfunded.entries[0].requestedMld).toBeGreaterThan(0);

    // Un ordine respinto non produce alcun effetto: non è attribuibile.
    const rejected = rich.service.settleOrderCosts(
      [{ actionId: 'a2', action: 'x', status: 'rejected' }],
      ['a2'],
      new Map([['a2', 'x']]),
    );
    expect(rejected.entries).toEqual([]);
  });

  it('orderFundingNotes elenca solo gli ordini non sostenibili', () => {
    const { service } = makeService({ stock: stock({ money: 0, debts: [debt(100000)] }) });
    const notes = service.orderFundingNotes([{ id: 'a1', text: 'Costruire una ferrovia' }]);
    expect(notes).toContain('actionId:a1');
    const rich = makeService({ stock: stock({ money: 100000 }) }).service;
    expect(rich.orderFundingNotes([{ id: 'a1', text: 'Costruire una ferrovia' }])).toBeNull();
  });
});

describe('OrderExecutionService — protocollo esiti', () => {
  let service: any;
  beforeAll(() => { service = makeService().service; });

  it('risolve per actionId canonico', () => {
    const outcomes: any[] = [{ actionId: 'a1', action: 'x', status: 'accepted' }];
    const map = service.outcomesByActionId([{ id: 'a1', text: 'x' }], outcomes, []);
    expect(map.get('a1')).toBe(outcomes[0]);
  });

  it('risolve il testo legacy solo quando è univoco', () => {
    const outcomes: any[] = [{ action: 'x', status: 'accepted' } as any];
    const map = service.outcomesByActionId([{ id: 'a1', text: 'x' }], outcomes, []);
    expect(map.get('a1')).toBe(outcomes[0]);
  });

  it('rifiuta actionId ignoti, duplicati e testi ambigui', () => {
    expect(() => service.outcomesByActionId([{ id: 'a1', text: 'x' }], [{ actionId: 'zz', action: 'x', status: 'accepted' } as any], []))
      .toThrow(/unknown or duplicated/);
    expect(() => service.outcomesByActionId([{ id: 'a1', text: 'x' }], [
      { actionId: 'a1', action: 'x', status: 'accepted' } as any,
      { actionId: 'a1', action: 'x', status: 'accepted' } as any,
    ], [])).toThrow(/unknown or duplicated/);
    expect(() => service.outcomesByActionId(
      [{ id: 'a1', text: 'x' }, { id: 'a2', text: 'x' }],
      [{ action: 'x', status: 'accepted' } as any], [],
    )).toThrow(/ambiguous/);
  });

  it('ignora esiti senza ordini nel lotto', () => {
    const map = service.outcomesByActionId([], [{ actionId: 'a1', action: 'x', status: 'accepted' } as any], []);
    expect(map.size).toBe(0);
  });
});

describe('OrderExecutionService — coda', () => {
  it('accoda, espone la coda e incrementa la versione', () => {
    const { service } = makeService();
    const action = service.enqueue('Costruire una ferrovia');
    expect(action.status).toBe('pending');
    expect(service.getPendingActions().map((a: PendingAction) => a.id)).toContain(action.id);
    expect(service.getQueueVersion()).toBeGreaterThan(0);
  });

  it('non accoda se la partita non è giocabile', () => {
    const { service } = makeService({ playable: false });
    expect(() => service.enqueue('x')).toThrow(/game_over/);
  });

  it('modifica e rimuove solo ordini pending', () => {
    const { service } = makeService();
    const a = service.enqueue('testo originale');
    const updated = service.updatePendingAction(a.id, '  testo aggiornato  ');
    expect(updated?.text).toBe('testo aggiornato');
    expect(service.updatePendingAction('missing', 'x')).toBeNull();
    expect(service.removePendingAction(a.id)).toBe(true);
    expect(service.removePendingAction(a.id)).toBe(false);
  });

  it('replaceQueue/snapshot/clearCompleted gestiscono la coda in memoria', () => {
    const { service } = makeService();
    service.replaceQueue([
      { id: 'p', text: 'p', createdAt: 'x', status: 'pending' },
      { id: 'c', text: 'c', createdAt: 'x', status: 'completed' },
    ]);
    const snap = service.snapshot();
    expect(snap).toHaveLength(2);
    snap[0].text = 'mutato';
    expect(service.queue()[0].text).toBe('p'); // snapshot è una copia
    service.clearCompletedActions();
    expect(service.queue().map((a: PendingAction) => a.id)).toEqual(['p']);
  });
});

/**
 * Task 1b — La richiesta canonica di studio del Tesoro non autorizza spesa.
 *
 * Il checkpoint reale registra un addebito di 85,6 mld per «Chiedere al Tesoro
 * di preparare un piano di rientro del debito», classificato «Iniziativa
 * generale». Non è una spesa: è una preparazione, e il registro ne conserva la
 * firma. L'esenzione vale solo per l'atto vero — stesso ID, stessa partita,
 * intento Tesoro, firma e testo originale esatto — mai per testo simile,
 * proposta modificata o firma archiviata ma non più attiva.
 */
describe('OrderExecutionService — la preparazione canonica del Tesoro non costa', () => {
  /** Conto reale del caso: ~40,79 mld di gettito mensile, cassa 22,92. */
  const realAccount = () => account({
    monthlyRevenue: 40.79,
    monthlyExpenses: 41.2,
    monthlyBalance: -0.41,
    nominalGdpUsdBillions: 1146,
    population: 62_825_532,
  });
  const ANCHOR = { turn: 1, date: '2000-01-01', worldRevision: 1 };
  const MANDATE = 'tesoro@ITA:governo';
  const FACTS = { debtRatioPct: 109.4, monthlyBalanceUsdBillions: -0.41, treasuryUsdBillions: 22.92 };

  function scopeFor(gameId: string, branchId: string | null) {
    return { gameId, branchId, seat: 'tesoro' as const, mandate: MANDATE };
  }

  /** Crea e approva il caso supportato, senza firmarlo. */
  function approvePreparation(opts: { gameId?: string; branchId?: string; actionText?: string } = {}) {
    const gameId = opts.gameId ?? GAME_ID;
    const branchId = opts.branchId ?? `branch-${randomUUID()}`;
    const draft = buildTesoroPreparationProposal(FACTS);
    if (!draft.ok) throw new Error('i fatti del caso Tesoro devono essere disponibili');
    const scope = scopeFor(gameId, branchId);
    const created = repo.create({
      scope,
      anchor: ANCHOR,
      intentKey: draft.intentKey,
      content: { ...draft.content, ...(opts.actionText !== undefined ? { action: opts.actionText } : {}) },
    });
    const approved = repo.decide({
      scope, id: created.proposal.id, version: created.proposal.version, anchor: ANCHOR, decision: 'approve',
    });
    return { scope, approved };
  }

  /** Firma il caso: la callback accoda davvero, come in produzione. */
  function signPreparation(opts: { gameId?: string; branchId?: string; actionText?: string } = {}) {
    const { scope, approved } = approvePreparation(opts);
    return repo.sign(
      { scope, id: approved.id, version: approved.version, anchor: ANCHOR },
      (text: string) => enqueueRow(scope.gameId, text),
    );
  }

  function settle(service: any, actionId: string, text: string) {
    const outcomes: any[] = [{ actionId, action: text, status: 'accepted' }];
    return {
      outcomes,
      result: service.settleOrderCosts(outcomes, [actionId], new Map([[actionId, text]])),
    };
  }

  it('firma reale con conto reale: nessun addebito, nessuna scrittura stock, nessuna nota', () => {
    expect(TESORO_PREPARATION_ACTION_TEXT).toBe(
      'Chiedere al Tesoro di preparare un piano di rientro del debito: elencare leve, tempi e '
      + 'vincoli di cassa senza vendere beni pubblici né impegnare nuove spese.',
    );
    const signed = signPreparation();
    expect(signed.proposal.content.action).toBe(TESORO_PREPARATION_ACTION_TEXT);
    expect(signed.proposal.status).toBe('signed');
    expect(signed.proposal.intentKey).toBe(normalizeCouncilIntentKey('tesoro:preparazione-rientro:debito'));
    expect(signed.proposal.scope.seat).toBe('tesoro');

    const { service, saved, getStock } = makeService({ account: realAccount(), stock: stock({ money: 22.92 }) });
    const { result, outcomes } = settle(service, signed.actionId, TESORO_PREPARATION_ACTION_TEXT);

    // La stima generica vale ~85,6 mld: senza esenzione la cassa andrebbe a −62,7.
    expect(service.estimateOrderCost(TESORO_PREPARATION_ACTION_TEXT).amountMld).toBeGreaterThan(80);
    expect(result.entries).toEqual([]);
    expect(result.unfunded).toEqual([]);
    expect(result.lines).toEqual([]);
    expect(saved).toEqual([]);
    expect(getStock().money).toBe(22.92);
    expect(outcomes[0].status).toBe('accepted');

    // Nessuna nota di fondi mancanti, nemmeno con cassa e credito a zero.
    const poor = makeService({ account: realAccount(), stock: stock({ money: 0, debts: [debt(100000)] }) });
    expect(poor.service.orderFundingNotes([{ id: signed.actionId, text: TESORO_PREPARATION_ACTION_TEXT }]))
      .toBeNull();
  });

  it('lo stesso testo senza firma resta un ordine a pagamento', () => {
    const actionId = enqueueRow(GAME_ID, TESORO_PREPARATION_ACTION_TEXT).id;
    approvePreparation(); // approvata ma non firmata: non è una ricevuta
    const { service, saved, getStock } = makeService({
      account: realAccount(), stock: stock({ money: 22.92 }),
    });
    const { result } = settle(service, actionId, TESORO_PREPARATION_ACTION_TEXT);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].kind).toBe('charged');
    expect(saved).toHaveLength(1);
    expect(getStock().money).toBeCloseTo(22.92 - result.entries[0].chargedMld, 3);
  });

  it('la firma di un’altra partita non esonera', () => {
    const signed = signPreparation({ gameId: OTHER_GAME_ID });
    const { service, getStock } = makeService({ account: realAccount(), stock: stock({ money: 22.92 }) });
    const { result } = settle(service, signed.actionId, TESORO_PREPARATION_ACTION_TEXT);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].kind).toBe('charged');
    expect(getStock().money).toBeLessThan(22.92);
  });

  it('una proposta modificata non è l’atto canonico', () => {
    const signed = signPreparation({
      actionText: `${TESORO_PREPARATION_ACTION_TEXT} Entro giugno.`,
    });
    expect(signed.proposal.content.action).not.toBe(TESORO_PREPARATION_ACTION_TEXT);
    const { service } = makeService({ account: realAccount(), stock: stock({ money: 22.92 }) });
    const { result } = settle(service, signed.actionId, TESORO_PREPARATION_ACTION_TEXT);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].kind).toBe('charged');
  });

  it('un testo in coda modificato non è l’atto canonico', () => {
    const signed = signPreparation();
    const edited = 'Chiedere al Tesoro di preparare un piano di rientro del debito: elencare leve, tempi e '
      + 'vincoli, senza vendere beni pubblici né impegnare nuove spese.';
    expect(edited).not.toBe(TESORO_PREPARATION_ACTION_TEXT);
    const { service } = makeService({ account: realAccount(), stock: stock({ money: 22.92 }) });
    const { result } = settle(service, signed.actionId, edited);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].kind).toBe('charged');
  });

  it('una firma archiviata da un ripristino continua a non costare', () => {
    const branchId = `branch-restored-${randomUUID()}`;
    const signed = signPreparation({ branchId });
    // Il ripristino nello stesso ramo archivia il registro: l'ordine resta in
    // coda e la revisione sparisce dalla vista, non la ricevuta.
    expect(repo.archiveScope(GAME_ID, branchId)).toBe(1);
    expect(repo.findById(signed.proposal.scope, signed.proposal.id)).toBeNull();

    const { service, saved, getStock } = makeService({
      account: realAccount(), stock: stock({ money: 22.92 }),
    });
    const { result, outcomes } = settle(service, signed.actionId, TESORO_PREPARATION_ACTION_TEXT);
    expect(result.entries).toEqual([]);
    expect(result.unfunded).toEqual([]);
    expect(result.lines).toEqual([]);
    expect(saved).toEqual([]);
    expect(getStock().money).toBe(22.92);
    expect(outcomes[0].status).toBe('accepted');
  });
});
