/**
 * P1 Task C2a — Snapshot non-strict di cassa e atto del Tesoro.
 * =============================================================
 *
 * Il checkpoint di una partita **non-strict** deve riportare indietro, insieme:
 *
 *  - la riga `game_resource_stocks` del giocatore, **esattamente** come è
 *    persistita (nessuna semina, nessuna riparazione: il capture legge il
 *    repository, non la cache);
 *  - le righe `council_treasury_effects` del ramo e della polity del giocatore,
 *    con la ricevuta tipizzata di un atto già chiuso o il solo preventivo
 *    firmato di un atto ancora pendente.
 *
 * Il ripristino avviene in **una sola transazione canonica** con il resto dello
 * snapshot. Un atto pendente del checkpoint torna pendente e la sua firma
 * archiviata resta riconoscibile **solo** perché la ricevuta è stata adottata da
 * uno snapshot verificato (`adopted_from_snapshot`). Senza quella prova una
 * firma archiviata resta un rifiuto (`signed_act_not_found`): il vecchio
 * snapshot non «resuscita» nulla.
 *
 * SQLite temporaneo, `GameSession` reale per cattura/salvataggio/rewind, nessun
 * provider LLM, nessuna rete, nessun DB live.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { semanticStateHash } from '../src/domain/semantic-hash';
import type { ResourceStock } from '../src/core/simulation/MaterialEconomy';

const TEST_DB = path.join(
  os.tmpdir(),
  `world-story-legacy-treasury-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let repos: any;
let registry: any;
let acts: any;
let proposals: any;
let legacyTreasury: any;

const WORLD_ID = 'c2a_legacy_treasury_world';
const REGION_ID = `${WORLD_ID}_ITA`;
const SIGNED_DATE = '2000-01-01';
const LATER_DATE = '2000-02-01';
const SCHEMA = 'open_pax_legacy_treasury';

interface GameFixture {
  gameId: string;
  session: any;
  branchId: string;
  polityId: string;
}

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

function stockOf(gameId: string, polityId: string): ResourceStock | null {
  return repos.resourceRepository.get(gameId, polityId)?.stock ?? null;
}

function effectOf(gameId: string, actionId: string): any {
  return db.prepare(
    'SELECT * FROM council_treasury_effects WHERE game_id = ? AND action_id = ?',
  ).get(gameId, actionId);
}

function effectsOf(gameId: string): any[] {
  return db.prepare(
    'SELECT * FROM council_treasury_effects WHERE game_id = ? ORDER BY action_id ASC',
  ).all(gameId);
}

function queueIds(gameId: string): string[] {
  return (db.prepare(
    'SELECT id FROM pending_actions WHERE game_id = ? ORDER BY created_at ASC, id ASC',
  ).all(gameId) as Array<{ id: string }>).map(row => row.id);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readSave(saveId: string): { data: any; hash: string } {
  const row = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saveId) as any;
  return { data: JSON.parse(row.data), hash: row.content_hash };
}

function capture(session: any, name = `cp-${randomUUID()}`): { data: any; hash: string } {
  return readSave(session.save(name).saveId);
}

/** Firma **vera** del Tesoro con l'ordine reale in coda (stesso percorso di C1). */
function signAct(fixture: GameFixture, options: { amountMld?: number; mandate?: string } = {}) {
  const amount = options.amountMld ?? 1;
  const scope = {
    gameId: fixture.gameId,
    branchId: fixture.branchId,
    seat: 'tesoro' as const,
    mandate: options.mandate ?? `tesoro@${fixture.polityId}:governo`,
  };
  const text = acts.formatTreasuryRetirementActionText(amount);
  const created = proposals.create({
    scope: scope as any,
    anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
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
    anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
    decision: 'approve',
    actor: 'presidente',
  });
  const signed = proposals.sign(
    {
      scope: scope as any,
      id: created.proposal.id,
      version: approved.version,
      anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
    },
    (queuedText: string) => {
      // Stesso percorso della firma reale: l'ordine entra nella coda viva e nel
      // DB insieme. Il test non scrive una riga che la sessione non conosce.
      const queued = fixture.session.queueAction(queuedText);
      return { id: queued.id };
    },
  );
  acts.register({
    gameId: fixture.gameId,
    branchId: fixture.branchId,
    polityId: fixture.polityId,
    actionId: signed.actionId,
    amountMld: amount,
  });
  return { actionId: signed.actionId, proposalId: created.proposal.id };
}

function settle(fixture: GameFixture, actionId: string, endDate = LATER_DATE, turn = 2): any {
  return acts.settle({
    gameId: fixture.gameId,
    branchId: fixture.branchId,
    polityId: fixture.polityId,
    actionId,
    endDate,
    turn,
  });
}

function newGame(): GameFixture {
  const created = registry.createSession(WORLD_ID, 'Player', REGION_ID, '#FF0000');
  const polityId = created.region.polityId as string;
  repos.resourceRepository.upsert(created.gameId, polityId, goldenStock(), 1, SIGNED_DATE);
  (created.session as any).nationState.invalidateResourceStock(polityId);
  const branchId = repos.gameRepository.getHeadBranch(created.gameId)
    || repos.gameRepository.ensureMainBranch(created.gameId);
  return { gameId: created.gameId, session: created.session, branchId, polityId };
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
  legacyTreasury = await import('../src/repositories/legacy-treasury-snapshot.repository');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry({
    consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
    async generate() { return { content: '{}' }; },
    async stream() { return { content: '{}' }; },
    clearCache() {},
  } as any);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'C2a Legacy Treasury', description: '', startDate: SIGNED_DATE,
      basePrompt: 'Test', historicalAccuracy: 0.8,
    },
    [{
      id: REGION_ID, name: 'Italia', color: '#FF0000', owner: 'ITA',
      population: 59_000_000, gdp: 2300, militaryPower: 110, flag: 'ITA', coastal: true,
      borders: [], objects: [],
    }],
  );
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* tmp */ }
});

describe('C2a — cattura del checkpoint', () => {
  it('salva la scorta persistita esatta e l’atto pendente, senza leggere la cache', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const persisted = stockOf(fixture.gameId, fixture.polityId);

    const saved = capture(fixture.session);
    const snapshot = saved.data.legacyTreasury;

    expect(snapshot).toMatchObject({
      schema: SCHEMA,
      version: 1,
      gameId: fixture.gameId,
      branchId: fixture.branchId,
      polityId: fixture.polityId,
    });
    expect(snapshot.stock).toEqual(persisted);
    expect(snapshot.effects).toHaveLength(1);
    expect(snapshot.effects[0]).toMatchObject({
      actionId,
      intentKey: acts.TESORO_RETIREMENT_INTENT_NORMALIZED,
      amountCents: 100,
      signedDate: SIGNED_DATE,
      status: 'pending',
      appliedDate: null,
      receipt: null,
    });
  });

  it('il codec è di sola lettura e idempotente: nessuna semina né riga creata', () => {
    const fixture = newGame();
    db.prepare('DELETE FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?')
      .run(fixture.gameId, fixture.polityId);
    (fixture.session as any).nationState.invalidateResourceStock(fixture.polityId);

    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n);
    const first = legacyTreasury.captureLegacyTreasurySnapshot(
      fixture.gameId, fixture.branchId, fixture.polityId, [],
    );
    const second = legacyTreasury.captureLegacyTreasurySnapshot(
      fixture.gameId, fixture.branchId, fixture.polityId, [],
    );

    expect(Number(db.prepare('SELECT total_changes() AS n').get().n)).toBe(changesBefore);
    expect(first).toEqual(second);
    // Nessuna riga di scorta è stata seminata o riparata.
    expect(repos.resourceRepository.get(fixture.gameId, fixture.polityId)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(first, 'stock')).toBe(false);
  });

  it('una partita strict non usa questa fonte: nessun campo legacyTreasury', () => {
    const fixture = newGame();
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(fixture.gameId);

    const saved = capture(fixture.session);
    expect(saved.data.legacyTreasury).toBeUndefined();
  });
});

describe('C2a — ripristino prima del pagamento', () => {
  it('riporta cassa e atto pendente, invalida la cache e chiude l’atto una volta sola', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const preStock = stockOf(fixture.gameId, fixture.polityId);
    const saved = capture(fixture.session);

    // Futuro: il pagamento avviene, poi un secondo atto nasce e viene registrato.
    const paid = settle(fixture, actionId);
    expect(paid.ok).toBe(true);
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
    const future = signAct(fixture, { amountMld: 0.5, mandate: `tesoro@${fixture.polityId}:futuro` });
    expect(effectOf(fixture.gameId, future.actionId).status).toBe('pending');

    (fixture.session as any).nationState.resourceStocks.set(
      fixture.polityId, { ...goldenStock(), money: 999 },
    );

    fixture.session.loadFromSave(clone(saved.data), saved.hash);

    // La cache non serve più il futuro: è stata scartata e riallineata alla
    // riga autoritativa ripristinata (mai al sentinella 999).
    expect((fixture.session as any).nationState.resourceStocks.get(fixture.polityId)).toEqual(preStock);
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(preStock);

    const restored = effectOf(fixture.gameId, actionId);
    expect(restored).toMatchObject({
      branch_id: fixture.branchId,
      status: 'pending',
      applied_date: null,
      receipt_json: null,
      adopted_from_snapshot: 1,
    });
    // L'atto del futuro abbandonato non vive: la sua riga non torna.
    expect(effectOf(fixture.gameId, future.actionId)).toBeUndefined();
    expect(effectsOf(fixture.gameId)).toHaveLength(1);

    // La coda del checkpoint è tornata; il journal è stato archiviato dal restore.
    expect(queueIds(fixture.gameId)).toContain(actionId);
    const journal = db.prepare(
      'SELECT archived_at FROM council_proposals WHERE game_id = ? AND action_id = ?',
    ).get(fixture.gameId, actionId);
    expect(journal.archived_at).not.toBeNull();

    // La prova adottata dallo snapshot riconosce il journal archiviato: un solo addebito.
    const once = settle(fixture, actionId);
    expect(once).toMatchObject({ ok: true, replayed: false });
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
    const replay = settle(fixture, actionId);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
  });

  it('un errore nella transazione annulla tutto e invalida comunque la cache', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const saved = capture(fixture.session);
    settle(fixture, actionId);

    const futureStock = stockOf(fixture.gameId, fixture.polityId);
    const futureEffect = effectOf(fixture.gameId, actionId);
    expect(futureEffect.status).toBe('applied');
    (fixture.session as any).nationState.resourceStocks.set(
      fixture.polityId, { ...goldenStock(), money: 777 },
    );

    db.exec(`
      CREATE TRIGGER c2a_fail_restore BEFORE INSERT ON council_treasury_effects
      WHEN NEW.game_id = '${fixture.gameId}'
      BEGIN SELECT RAISE(ABORT, 'c2a_restore_boom'); END
    `);
    try {
      expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash))
        .toThrow(/c2a_restore_boom/);
    } finally {
      db.exec('DROP TRIGGER c2a_fail_restore');
    }

    // DB: cassa, ricevuta e coda restano quelle del futuro (rollback completo).
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(futureStock);
    expect(effectOf(fixture.gameId, actionId)).toEqual(futureEffect);
    // RAM: la cache del futuro abbandonato è comunque scartata e riallineata
    // all'authority rollbackata (mai al sentinella 777).
    expect((fixture.session as any).nationState.resourceStocks.get(fixture.polityId)).toEqual(futureStock);
  });

  it('lo stesso ripristino funziona su un ramo nuovo', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const preStock = stockOf(fixture.gameId, fixture.polityId);
    const saved = capture(fixture.session);
    settle(fixture, actionId);

    const restored = fixture.session.loadFromSave(
      clone(saved.data), saved.hash, { newBranch: { name: 'ramo-c2a' } },
    );
    expect(restored.branchId).toBeTruthy();
    expect(restored.branchId).not.toBe(fixture.branchId);
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(preStock);

    const row = effectOf(fixture.gameId, actionId);
    expect(row).toMatchObject({
      branch_id: restored.branchId,
      status: 'pending',
      adopted_from_snapshot: 1,
    });
    expect(queueIds(fixture.gameId)).toContain(actionId);

    // Il journal archiviato del ramo lasciato è riconosciuto solo tramite la prova.
    const once = settle({ ...fixture, branchId: restored.branchId }, actionId);
    expect(once).toMatchObject({ ok: true, replayed: false });
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
  });

  it('anche il rewind riusa la cattura e ripristina cassa e atto', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const preStock = stockOf(fixture.gameId, fixture.polityId);
    (fixture.session as any).persistence.saveRewindSnapshot();

    settle(fixture, actionId);
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);

    expect(fixture.session.rewind()).toBeTruthy();
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(preStock);
    expect(effectOf(fixture.gameId, actionId)).toMatchObject({
      status: 'pending',
      adopted_from_snapshot: 1,
    });
    expect(settle(fixture, actionId)).toMatchObject({ ok: true, replayed: false });
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
  });
});

describe('C2a — ripristino dopo il pagamento', () => {
  it('riporta cassa e ricevuta applicata; non fa rivivere l’ordine tipizzato', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    expect(settle(fixture, actionId)).toMatchObject({ ok: true, replayed: false });
    const postStock = stockOf(fixture.gameId, fixture.polityId);
    const saved = capture(fixture.session);
    const receipt = saved.data.legacyTreasury.effects[0].receipt;
    expect(receipt).toMatchObject({
      actionId,
      polityId: fixture.polityId,
      signedDate: SIGNED_DATE,
      appliedDate: LATER_DATE,
      amountMld: 1,
    });

    // Il futuro spende ancora: il restore deve tornare alla cassa del checkpoint.
    repos.resourceRepository.upsert(fixture.gameId, fixture.polityId, { ...postStock!, money: 5 }, 3, LATER_DATE);
    (fixture.session as any).nationState.invalidateResourceStock(fixture.polityId);

    fixture.session.loadFromSave(clone(saved.data), saved.hash);

    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(postStock);
    const row = effectOf(fixture.gameId, actionId);
    expect(row).toMatchObject({
      status: 'applied',
      applied_date: LATER_DATE,
      adopted_from_snapshot: 1,
    });
    expect(JSON.parse(row.receipt_json)).toEqual(receipt);
    // La coda del checkpoint conteneva ancora l'ordine: senza un pendente da
    // testimoniare non viene ricreato (l'atto è già applicato).
    expect(queueIds(fixture.gameId)).not.toContain(actionId);

    const replay = settle(fixture, actionId);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(postStock);
  });
});

describe('C2a — compatibilità con snapshot privi del campo', () => {
  it('non riscrive cassa né ricevute, non fa rivivere ordini tipizzati, abbandona i pendenti', () => {
    const fixture = newGame();
    const plain = fixture.session.queueAction('Ordina un censimento');
    const { actionId } = signAct(fixture);
    const saved = capture(fixture.session);
    const legacy = clone(saved.data);
    delete (legacy as any).legacyTreasury;
    const legacyHash = semanticStateHash(legacy);

    // Futuro: il primo atto è chiuso e un secondo atto nasce dopo il checkpoint.
    expect(settle(fixture, actionId)).toMatchObject({ ok: true, replayed: false });
    const future = signAct(fixture, { amountMld: 0.5, mandate: `tesoro@${fixture.polityId}:futuro` });
    const futureCash = stockOf(fixture.gameId, fixture.polityId);
    expect(effectOf(fixture.gameId, future.actionId).status).toBe('pending');

    (fixture.session as any).nationState.resourceStocks.set(
      fixture.polityId, { ...goldenStock(), money: 999 },
    );
    fixture.session.loadFromSave(legacy, legacyHash);

    // Cassa/ricevute del futuro intatte: nessun saldo inventato, nessuno zero.
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(futureCash);
    expect((fixture.session as any).nationState.resourceStocks.get(fixture.polityId)).toEqual(futureCash);
    expect(effectOf(fixture.gameId, actionId)).toMatchObject({ status: 'applied' });
    // L'atto pendente del futuro abbandonato è terminale, mai eseguibile.
    expect(effectOf(fixture.gameId, future.actionId).status).toBe('skipped');
    expect(settle({ ...fixture }, future.actionId)).toMatchObject({
      ok: false, code: 'already_skipped',
    });
    // La coda torna dal checkpoint, ma nessun ordine tipizzato senza prova.
    expect(queueIds(fixture.gameId)).toEqual([plain.id]);
  });

  it('uno snapshot con legacyTreasury ma senza scorta non inventa zeri', () => {
    const fixture = newGame();
    db.prepare('DELETE FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?')
      .run(fixture.gameId, fixture.polityId);
    (fixture.session as any).nationState.invalidateResourceStock(fixture.polityId);

    const saved = capture(fixture.session);
    expect(saved.data.legacyTreasury).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(saved.data.legacyTreasury, 'stock')).toBe(false);

    repos.resourceRepository.upsert(fixture.gameId, fixture.polityId, goldenStock({ money: 7 }), 1, SIGNED_DATE);
    fixture.session.loadFromSave(clone(saved.data), saved.hash);

    // La riga corrente resta la sua: il checkpoint non conosceva alcuna scorta.
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBe(7);
  });
});

describe('C2a — strict non usa la fonte legacy', () => {
  it('ignora un legacyTreasury iniettato: la scorta non viene toccata', () => {
    const fixture = newGame();
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(fixture.gameId);
    const saved = capture(fixture.session);
    expect(saved.data.legacyTreasury).toBeUndefined();

    const tampered = clone(saved.data);
    tampered.legacyTreasury = {
      schema: SCHEMA,
      version: 1,
      gameId: fixture.gameId,
      branchId: 'ramo-inesistente',
      polityId: fixture.polityId,
      stock: goldenStock({ money: 0 }),
      effects: [],
    };
    const before = stockOf(fixture.gameId, fixture.polityId);
    expect(() => fixture.session.loadFromSave(tampered, null)).not.toThrow();
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(before);
  });
});

describe('C2a — validazione stretta dello snapshot', () => {
  it('rifiuta scope, ramo, coda e ricevute non coerenti prima di ogni scrittura', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const saved = capture(fixture.session);
    const base = clone(saved.data);
    const stockBefore = stockOf(fixture.gameId, fixture.polityId);
    const effectsBefore = effectsOf(fixture.gameId);
    const queueBefore = queueIds(fixture.gameId);

    const tamper = (mutate: (data: any) => void) => {
      const data = clone(base);
      mutate(data);
      expect(() => fixture.session.loadFromSave(data, null)).toThrow(/legacy_treasury_snapshot_invalid/);
      expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(stockBefore);
      expect(effectsOf(fixture.gameId)).toEqual(effectsBefore);
      expect(queueIds(fixture.gameId)).toEqual(queueBefore);
    };

    tamper(data => { data.legacyTreasury.gameId = 'altra-partita'; });
    tamper(data => { data.legacyTreasury.polityId = 'FRA'; });
    tamper(data => { data.legacyTreasury.branchId = 'ramo-mai-esistito'; });
    tamper(data => { data.legacyTreasury.effects[0].amountCents = 0; });
    tamper(data => { data.legacyTreasury.effects[0].signedDate = 'ieri'; });
    tamper(data => {
      data.legacyTreasury.effects[0].status = 'applied';
      data.legacyTreasury.effects[0].appliedDate = LATER_DATE;
      data.legacyTreasury.effects[0].receipt = null;
    });
    tamper(data => {
      data.legacyTreasury.effects[0].status = 'skipped';
      data.legacyTreasury.effects[0].receipt = { actionId };
    });
    tamper(data => {
      // Un atto pendente senza il suo ordine reale in coda non è ripristinabile.
      data.pendingActions = data.pendingActions.filter((action: any) => action.id !== actionId);
    });
    tamper(data => { delete data.legacyTreasury.stock; });
    // La precisione del motore è canonica (millesimi): si rifiuta, mai si
    // arrotonda un capitale o un tasso che il motore non riconoscerebbe.
    tamper(data => { data.legacyTreasury.stock.debts[1].principal = 349.1412; });
    tamper(data => { data.legacyTreasury.stock.debts[1].annualRatePct = 2.0005; });
  });

  it('rifiuta una ricevuta applicata che non descrive la propria riga', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    settle(fixture, actionId);
    const saved = capture(fixture.session);
    const stockBefore = stockOf(fixture.gameId, fixture.polityId);
    const effectsBefore = effectsOf(fixture.gameId);

    const withOtherAction = clone(saved.data);
    withOtherAction.legacyTreasury.effects[0].receipt.actionId = 'altro-atto';
    expect(() => fixture.session.loadFromSave(withOtherAction, null))
      .toThrow(/legacy_treasury_snapshot_invalid/);

    const withWrongDate = clone(saved.data);
    withWrongDate.legacyTreasury.effects[0].appliedDate = SIGNED_DATE;
    withWrongDate.legacyTreasury.effects[0].receipt.appliedDate = SIGNED_DATE;
    expect(() => fixture.session.loadFromSave(withWrongDate, null))
      .toThrow(/legacy_treasury_snapshot_invalid/);

    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(stockBefore);
    expect(effectsOf(fixture.gameId)).toEqual(effectsBefore);
  });
});

describe('C2a round1 — un salvataggio appena scritto resta ripristinabile', () => {
  it('un atto pendente senza ordine vivo non viene serializzato come prova', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    // L'ordine viene ritirato senza chiudere l'atto: la riga resta `pending`,
    // ma nessuna coda viva può più testimoniarla (in `settle` sarebbe
    // `queue_missing`). Il checkpoint non deve pretendere di ripristinarla.
    expect((fixture.session as any).orders.removePendingAction(actionId)).toBe(true);
    const persisted = stockOf(fixture.gameId, fixture.polityId);

    const saved = capture(fixture.session);
    expect(saved.data.legacyTreasury).toBeTruthy();
    expect(saved.data.legacyTreasury.stock).toEqual(persisted);
    // RED: la cattura copiava la riga pendente e il preflight la rifiutava.
    expect(saved.data.legacyTreasury.effects).toEqual([]);

    expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash)).not.toThrow();
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(persisted);
    // L'atto morto non torna né come riga né come ordine tipizzato.
    expect(effectOf(fixture.gameId, actionId)).toBeUndefined();
    expect(queueIds(fixture.gameId)).toEqual([]);
  });

  it('una ricevuta viva senza la scorta persistita lascia fuori tutto il campo', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    expect(settle(fixture, actionId)).toMatchObject({ ok: true, replayed: false });
    // La riga della scorta sparisce mentre la ricevuta applicata resta: senza
    // la base economica la ricevuta non è un fatto verificabile.
    db.prepare('DELETE FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?')
      .run(fixture.gameId, fixture.polityId);
    (fixture.session as any).nationState.invalidateResourceStock(fixture.polityId);

    const saved = capture(fixture.session);
    // RED: la cattura emetteva una ricevuta che il preflight rifiutava per
    // assenza di scorta. V1 è opzionale: resta fuori, percorso legacy.
    expect(saved.data.legacyTreasury).toBeUndefined();

    const before = effectOf(fixture.gameId, actionId);
    expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash)).not.toThrow();
    // Nessuno zero inventato e nessuna riscrittura della ricevuta esistente.
    expect(stockOf(fixture.gameId, fixture.polityId)).toBeNull();
    expect(effectOf(fixture.gameId, actionId)).toEqual(before);
  });

  it('una ricevuta malformata viene scartata e le altre restano valide', () => {
    const fixture = newGame();
    const valid = signAct(fixture);
    expect(settle(fixture, valid.actionId)).toMatchObject({ ok: true, replayed: false });
    const corrupt = signAct(fixture, { amountMld: 0.5, mandate: `tesoro@${fixture.polityId}:due` });
    expect(settle(fixture, corrupt.actionId)).toMatchObject({ ok: true, replayed: false });
    // La prova conservata del secondo atto non descrive più la propria riga.
    db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
      .run(JSON.stringify({ actionId: corrupt.actionId }), fixture.gameId, corrupt.actionId);
    const persisted = stockOf(fixture.gameId, fixture.polityId);

    // La cattura resta di sola lettura anche davanti a una riga malformata.
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n);
    const direct = legacyTreasury.captureLegacyTreasurySnapshot(
      fixture.gameId, fixture.branchId, fixture.polityId, [],
    );
    expect(Number(db.prepare('SELECT total_changes() AS n').get().n)).toBe(changesBefore);
    expect(direct?.effects.map((effect: any) => effect.actionId)).toEqual([valid.actionId]);

    const saved = capture(fixture.session);
    // RED: la ricevuta malformata entrava nello snapshot e faceva rifiutare
    // il ripristino dell'intero checkpoint.
    expect(saved.data.legacyTreasury.stock).toEqual(persisted);
    expect(saved.data.legacyTreasury.effects.map((effect: any) => effect.actionId))
      .toEqual([valid.actionId]);

    expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash)).not.toThrow();
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(persisted);
    expect(effectOf(fixture.gameId, valid.actionId)).toMatchObject({
      status: 'applied',
      applied_date: LATER_DATE,
      adopted_from_snapshot: 1,
    });
    expect(effectOf(fixture.gameId, corrupt.actionId)).toBeUndefined();
    // La ricevuta valida resta la prova della propria chiusura: nessun replay spendente.
    expect(settle(fixture, valid.actionId)).toMatchObject({ ok: true, replayed: true });
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(persisted);
  });

  it('una scorta fuori dalla precisione del motore non viene coercizzata né serializzata', () => {
    const fixture = newGame();
    const raw = goldenStock();
    raw.debts[0] = { ...raw.debts[0], annualRatePct: 4.5005 };
    db.prepare('UPDATE game_resource_stocks SET stock = ? WHERE game_id = ? AND polity_id = ?')
      .run(JSON.stringify(raw), fixture.gameId, fixture.polityId);
    (fixture.session as any).nationState.invalidateResourceStock(fixture.polityId);

    const saved = capture(fixture.session);
    expect(saved.data.legacyTreasury).toBeUndefined();
    expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash)).not.toThrow();
    // La riga resta quella persistita: il tasso non è stato arrotondato.
    const stored = JSON.parse((db.prepare(
      'SELECT stock FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?',
    ).get(fixture.gameId, fixture.polityId) as any).stock);
    expect(stored.debts[0].annualRatePct).toBe(4.5005);
  });
});

describe('C2a — la firma archiviata resta fail-closed senza prova', () => {
  it('senza adozione da snapshot il journal archiviato non chiude l’atto', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    const stockBefore = stockOf(fixture.gameId, fixture.polityId);
    proposals.archiveScope(fixture.gameId, fixture.branchId);

    expect(settle(fixture, actionId)).toMatchObject({ ok: false, code: 'signed_act_not_found' });
    expect(stockOf(fixture.gameId, fixture.polityId)).toEqual(stockBefore);

    // Solo una riga adottata da uno snapshot verificato può riconoscerlo.
    db.prepare(`
      UPDATE council_treasury_effects SET adopted_from_snapshot = 1
       WHERE game_id = ? AND action_id = ?
    `).run(fixture.gameId, actionId);
    expect(settle(fixture, actionId)).toMatchObject({ ok: true, replayed: false });
    expect(stockOf(fixture.gameId, fixture.polityId)!.money).toBeCloseTo(21.92, 10);
  });

  it('anche adottata, la prova non accetta un journal riscritto', () => {
    const fixture = newGame();
    const { actionId } = signAct(fixture);
    db.prepare(`
      UPDATE council_treasury_effects SET adopted_from_snapshot = 1
       WHERE game_id = ? AND action_id = ?
    `).run(fixture.gameId, actionId);
    proposals.archiveScope(fixture.gameId, fixture.branchId);
    db.prepare('UPDATE council_proposals SET changed_date = ? WHERE game_id = ? AND action_id = ?')
      .run('2000-01-02', fixture.gameId, actionId);

    expect(settle(fixture, actionId)).toMatchObject({ ok: false, code: 'signed_act_not_found' });
  });
});
