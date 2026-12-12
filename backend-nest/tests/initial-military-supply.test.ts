/**
 * Scorte militari iniziali — una sola contabilità con l'allarme.
 *
 * Il difetto: `seedStock` dimensionava armi e carburante sul fabbisogno
 * **legacy** dedotto da `account.forces` (`max(0,2, forces × 0,004)`), mentre
 * l'allarme dei rifornimenti (`GovernmentSalienceSnapshot`) somma i
 * `monthlyNeeds` dei reparti persistenti. Un paese con un esercito reale ma
 * `forces` piccolo nasceva con 1–4 unità di armamenti e risultava a corto di
 * rifornimenti al primo turno, uguale a tutti gli altri.
 *
 * Il test costruisce un paese con reparti persistenti veri (fabbisogni del
 * motore) e verifica che la copertura misurata **come la misura l'allarme**
 * sia almeno i mesi di riserva della fascia per la quota iniziale, e che il
 * paese davvero a secco continui invece a far scattare l'allarme.
 *
 * Round 1 — i tre rilievi della review:
 *  1. una **lettura** (peek/conti) non materializza lo stato militare: il tetto
 *     della scorta viene dai reparti **già persistiti**, letti senza seed;
 *  2. il fabbisogno dei percorsi di **scrittura** è quello del gancio canonico
 *     (`persistentMilitaryNeedsForPolity`), non una seconda derivazione;
 *  3. la semina resta dentro la capacità e non tocca la cassa; una riga legacy
 *     già persistita non viene riseminata né gonfiata.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { militaryManpower } from '../src/core/simulation/MilitaryDoctrine';

const TEST_DB = path.join(os.tmpdir(), `initial-military-supply-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const GAME_ID = 'supply-game';
const PEEK_GAME_ID = 'supply-peek-game';
const LEGACY_GAME_ID = 'supply-legacy-game';
const PERSISTED_GAME_ID = 'supply-persisted-game';
// Letture a scritture zero (`repair: false`): l'epoca classifica il fatto.
const ERA_LEGACY_GAME_ID = 'supply-era-legacy-game';
const ERA_VALID_GAME_ID = 'supply-era-valid-game';
const ERA_MODERN_GAME_ID = 'supply-era-modern-game';
const ERA_NO_ACCOUNT_GAME_ID = 'supply-era-no-account-game';
const POLITY = 'IND';

// Paese a reddito basso (classe `low`): 8 mesi di riserva armi, quota iniziale
// 40% → la copertura di partenza attesa è 3,2 mesi.
const RESERVE_MONTHS = 8;
const INITIAL_FILL = 0.4;
const EXPECTED_MONTHS = RESERVE_MONTHS * INITIAL_FILL;

const account = {
  population: 1_450_000_000,
  forces: 12,
  mobilized: 0,
  factories: 40,
  ports: 6,
  universities: 200,
  nominalGdpUsdBillions: 468,
  gdpPerCapitaUsd: 322,
  debtBurdenPct: 20,
  monthlyBalance: 0,
};

// 30 reparti persistenti: i fabbisogni sono quelli del motore per un reparto
// (`monthlyNeedsPerFormation`). Il fabbisogno legacy del conto sarebbe 0,2
// armi/mese in tutto, quello reale 6,0.
const UNITS = Array.from({ length: 30 }, (_, index) => ({
  id: `${POLITY}-unit-${String(index + 1).padStart(3, '0')}`,
  armyId: 'army-1',
  polityId: POLITY,
  status: 'operational',
  personnel: 12_000,
  monthlyNeeds: { food: 0.06, weapons: 0.2, fuel: 0.03 },
}));
const STRUCTURAL = needsOf(UNITS);

let db: any;
let NationStateService: any;
let OperationalStateStore: any;
let resourceRepository: any;
let operationalObjectRepository: any;
let buildVerifiedWorldSnapshot: any;
let governmentSalienceContext: any;
let buildRealitySignals: any;
let seedStock: any;
let storageCapacity: any;
let effectiveMaterialNeeds: any;
let inheritedCarryRatePct: any;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  db.prepare(`INSERT INTO worlds (id, name, description, start_date, base_prompt) VALUES ('supply-world', 'W', '', '2000-01-01', '')`).run();
  for (const gameId of [GAME_ID, PEEK_GAME_ID, PERSISTED_GAME_ID, LEGACY_GAME_ID,
    ERA_LEGACY_GAME_ID, ERA_VALID_GAME_ID, ERA_MODERN_GAME_ID, ERA_NO_ACCOUNT_GAME_ID]) {
    db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'supply-world', 1, '2000-01-01')`).run(gameId);
  }
  ({ NationStateService } = await import('../src/game/NationStateService'));
  ({ OperationalStateStore } = await import('../src/game/OperationalStateStore'));
  ({ resourceRepository, operationalObjectRepository } = await import('../src/repositories'));
  ({
    effectiveMaterialNeeds, seedStock, storageCapacity,
  } = await import('../src/core/simulation/MaterialEconomy'));
  ({ buildVerifiedWorldSnapshot } = await import('../src/core/government/VerifiedWorldSnapshot'));
  ({ governmentSalienceContext } = await import('../src/core/government/GovernmentSalienceSnapshot'));
  ({ inheritedCarryRatePct } = await import('../src/core/simulation/SovereignDebt'));
  ({ buildRealitySignals } = await import('../src/core/government/RealitySignals'));
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* tmp */ }
});

/** Fabbisogno strutturale dei reparti (la stessa grandezza del tick/allarme). */
function needsOf(units: typeof UNITS) {
  return {
    food: units.reduce((sum, unit) => sum + unit.monthlyNeeds.food, 0),
    clothing: 0,
    weapons: units.reduce((sum, unit) => sum + unit.monthlyNeeds.weapons, 0),
    fuel: units.reduce((sum, unit) => sum + unit.monthlyNeeds.fuel, 0),
  };
}

interface ServiceOptions {
  /** Reparti visti dal percorso di **scrittura** (fabbisogno canonico). */
  units?: typeof UNITS;
  /** Reparti **già persistiti** visti dal percorso di **lettura**. */
  persistedUnits?: typeof UNITS;
  gameId?: string;
  onUnitsRead?: () => void;
  onPersistedRead?: () => void;
}

function makeService(options: ServiceOptions = {}) {
  const units = options.units ?? UNITS;
  const persisted = options.persistedUnits ?? units;
  return new NationStateService({
    gameId: options.gameId ?? GAME_ID,
    currentTurn: () => 1,
    currentDate: () => '2000-01-01',
    isStrictGame: () => false,
    playerPolityId: () => POLITY,
    worldStateOptions: () => ({ modernFacts: true, startDate: '2000-01-01' }),
    initialAccounts: () => ({ [POLITY]: account }),
    sessionAccounts: () => ({ [POLITY]: account }),
    // Scrittura: il gancio canonico (può materializzare i reparti).
    persistentMilitaryNeedsForPolity: (polityId: string) => {
      options.onUnitsRead?.();
      if (String(polityId) !== POLITY || units.length === 0) return null;
      const structural = needsOf(units);
      return { period: structural, structural };
    },
    // Lettura: solo i reparti già persistiti, nessuna materializzazione.
    persistedMilitaryNeedsForPolity: (polityId: string) => {
      options.onPersistedRead?.();
      if (String(polityId) !== POLITY || persisted.length === 0) return null;
      return needsOf(persisted);
    },
  });
}

/** Store reale: materializza davvero se qualcuno lo interroga in scrittura. */
function realStore(gameId: string, polityId: string) {
  const stock = { money: 100, food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [] };
  return new OperationalStateStore({
    gameId,
    playerPolityId: () => polityId,
    currentDate: () => '2000-01-01',
    epoch: () => 'moderno',
    depotUnits: () => ({}),
    saveDepotUnits: () => {},
    factories: () => 1,
    ports: () => 0,
    universities: () => 0,
    regions: () => [{ id: 'r1', name: 'Nord' }],
    armyObjects: () => [{ id: 'army-1', objectId: 'army-1', name: 'Prima armata', formations: 2, regionId: 'r1', regionName: 'Nord' }],
    totalFormations: () => 2,
    manpower: () => militaryManpower({ population: 12_000_000, formations: 2, mobilizedFormations: 0, epoch: 'moderno' }),
    endowment: () => ({}),
    projects: () => [],
    stock: () => stock,
    saveArmies: () => {},
  });
}

function operationalRowCount(gameId: string): number {
  return db.prepare('SELECT COUNT(*) AS n FROM game_operational_objects WHERE game_id = ?').get(gameId).n;
}

/** Copertura dei rifornimenti calcolata **come** in `GovernmentSalienceSnapshot`. */
function coverageMonths(stock: { weapons: number; fuel: number }, units: typeof UNITS) {
  return Math.min(
    stock.weapons / units.reduce((sum, unit) => sum + unit.monthlyNeeds.weapons, 0),
    stock.fuel / units.reduce((sum, unit) => sum + unit.monthlyNeeds.fuel, 0),
  );
}

function alarmSnapshot(stock: Record<string, unknown>, units: typeof UNITS) {
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'supply-advisor', playerPolityId: POLITY, currentTurn: 1, currentDate: '2000-01-01',
      world: { regions: { r1: { id: 'r1', name: 'Nord', owner: POLITY, objects: [] } } },
      worldState: {
        accounts: { [POLITY]: account },
        resources: { stock, needs: { food: 30, clothing: 2, weapons: 0.2, fuel: 2 } },
      },
    },
    commitments: [],
    operationalRows: units.map(unit => ({ id: unit.id, kind: 'unit', data: unit })),
  });
}

describe('scorte militari iniziali coerenti con l\'esercito reale', () => {
  it('semina armi/carburante sulla capacità dei reparti persistenti, non sul fabbisogno legacy', () => {
    const service = makeService();
    const stock = service.resourceStock(POLITY);
    // Prima della correzione: capacità armi = max(4, 0,2 × 8) = 4 → scorta
    // 2,12 e copertura 2,12 / 6 = 0,353 mesi (l'allarme al turno 1).
    expect(stock.weapons).toBeGreaterThan(4);
    expect(coverageMonths(stock, UNITS)).toBeGreaterThanOrEqual(EXPECTED_MONTHS - 1e-6);
  });

  it('la stessa copertura resta valida rileggendo il magazzino dal DB (tetto coerente)', () => {
    const service = makeService();
    service.resourceStock(POLITY);
    service.invalidateResourceStock(POLITY);
    const reloaded = service.resourceStock(POLITY);
    expect(coverageMonths(reloaded, UNITS)).toBeGreaterThanOrEqual(EXPECTED_MONTHS - 1e-6);
  });

  it('la lettura rientrante (seed oggetti → tecnologie → scorte) non riscrive il magazzino col tetto legacy', () => {
    // Prima semina su una riga assente.
    makeService().resourceStock(POLITY);
    // Sessione nuova: lo store reale, mentre materializza i reparti, legge le
    // scorte per le tecnologie. Quella lettura rientrante non deve ritagliare
    // la riga con la capacità legacy e sovrascrivere la semina corretta.
    let nestedReads = 0;
    const service: any = makeService({
      onUnitsRead: () => {
        if (nestedReads > 0) return;
        nestedReads += 1;
        service.resourceStock(POLITY);
      },
    });
    const stock = service.resourceStock(POLITY);
    expect(nestedReads).toBe(1);
    expect(coverageMonths(stock, UNITS)).toBeGreaterThanOrEqual(EXPECTED_MONTHS - 1e-6);
    // Una terza sessione rilegge il DB: la riga persistita ha la copertura giusta.
    const reloaded = makeService().resourceStock(POLITY);
    expect(coverageMonths(reloaded, UNITS)).toBeGreaterThanOrEqual(EXPECTED_MONTHS - 1e-6);
  });

  it('al turno 1 l\'allarme rifornimenti non scatta per un paese con scorte adeguate', () => {
    const stock = makeService().resourceStock(POLITY);
    const snapshot = alarmSnapshot(stock, UNITS);
    expect(governmentSalienceContext(snapshot).supplyCoverageMonths).toBeGreaterThanOrEqual(EXPECTED_MONTHS - 1e-6);
    const supplySignals = buildRealitySignals(snapshot).filter((signal: any) =>
      signal.factKeys.includes('resources.weapons') || signal.factKeys.includes('resources.fuel')
      || /riforniment/i.test(signal.reason));
    expect(supplySignals).toEqual([]);
  });

  it('un paese davvero a secco continua a far scattare l\'allarme', () => {
    const stock = makeService().resourceStock(POLITY);
    const short = { ...stock, weapons: STRUCTURAL.weapons / 10 };
    const snapshot = alarmSnapshot(short, UNITS);
    expect(governmentSalienceContext(snapshot).supplyCoverageMonths).toBeLessThan(1);
    const supplySignals = buildRealitySignals(snapshot).filter((signal: any) =>
      /riforniment/i.test(signal.reason));
    expect(supplySignals).toHaveLength(1);
    expect(supplySignals[0].factKeys).toContain('resources.weapons');
  });

  it('la scorta seminata resta dentro la capacità e non tocca la cassa', () => {
    const stock = makeService().resourceStock(POLITY);
    const capacity = storageCapacity(account, effectiveMaterialNeeds(account, undefined, STRUCTURAL));
    expect(stock.weapons).toBeLessThanOrEqual(capacity.weapons);
    expect(stock.fuel).toBeLessThanOrEqual(capacity.fuel);
    // Il fabbisogno militare dimensiona i magazzini, non la tesoreria.
    expect(stock.money).toBe(seedStock(account).money);
  });

  it('una riga legacy già persistita non viene riseminata né gonfiata', () => {
    const legacyStock = {
      money: 77, debts: [], food: 30, clothing: 12, weapons: 2.12, fuel: 1.4, research: 0, technologies: [],
    };
    resourceRepository.upsert(LEGACY_GAME_ID, POLITY, legacyStock, 1, '2000-01-01');
    const service = makeService({ gameId: LEGACY_GAME_ID });
    const first = service.resourceStock(POLITY);
    expect(first.weapons).toBeCloseTo(2.12, 6);
    expect(first.money).toBe(77);
    service.invalidateResourceStock(POLITY);
    const reloaded = service.resourceStock(POLITY);
    expect(reloaded.weapons).toBeCloseTo(2.12, 6);
    expect(reloaded.money).toBe(77);
    // Nessuna risemina silenziosa: la riga persistita è quella di prima.
    expect(resourceRepository.get(LEGACY_GAME_ID, POLITY)?.stock.weapons).toBeCloseTo(2.12, 6);
  });
});

describe('letture di sola lettura: nessuna materializzazione dei reparti', () => {
  it('un peek su una polity senza righe operative non ne crea nessuna', () => {
    const store = realStore(PEEK_GAME_ID, POLITY);
    // Riga di magazzino già presente (nessuna semina): il peek deve leggerla e
    // misurarne il tetto senza toccare lo stato militare.
    resourceRepository.upsert(PEEK_GAME_ID, POLITY, {
      money: 100, debts: [], food: 50, clothing: 20, weapons: 2.12, fuel: 1, research: 0, technologies: [],
    }, 1, '2000-01-01');
    const service: any = new NationStateService({
      gameId: PEEK_GAME_ID,
      currentTurn: () => 1,
      currentDate: () => '2000-01-01',
      isStrictGame: () => false,
      playerPolityId: () => POLITY,
      worldStateOptions: () => ({ modernFacts: true, startDate: '2000-01-01' }),
      initialAccounts: () => ({ [POLITY]: account }),
      sessionAccounts: () => ({ [POLITY]: account }),
      // Il percorso di scrittura può materializzare: il peek non deve chiamarlo.
      persistentMilitaryNeedsForPolity: () => {
        store.snapshot();
        const structural = store.baseMilitaryNeedsForPolity(POLITY);
        return { period: structural, structural };
      },
      persistedMilitaryNeedsForPolity: (polityId: string) => store.persistedStructuralMilitaryNeeds(polityId),
      operationalObjects: () => store,
    });

    expect(operationalRowCount(PEEK_GAME_ID)).toBe(0);
    const peeked = service.peekResourceStock(POLITY);
    expect(peeked?.weapons).toBeCloseTo(2.12, 6);
    // La lettura non ha materializzato nulla (né personale, né reparti).
    expect(operationalRowCount(PEEK_GAME_ID)).toBe(0);
    expect(store.seeded()).toBe(false);
  });

  it('con reparti già persistiti il peek usa il loro fabbisogno, sempre senza seed', () => {
    const store = realStore(PERSISTED_GAME_ID, POLITY);
    operationalObjectRepository.upsertMany(PERSISTED_GAME_ID, UNITS.map(unit => ({
      kind: 'unit' as const, id: unit.id, data: unit as unknown as Record<string, unknown>,
    })));
    const rowsBefore = operationalRowCount(PERSISTED_GAME_ID);
    expect(rowsBefore).toBe(UNITS.length);
    // Scorta oltre la capacità militare reale: il peek la riporta al tetto.
    resourceRepository.upsert(PERSISTED_GAME_ID, POLITY, {
      money: 100, debts: [], food: 50, clothing: 20, weapons: 500, fuel: 500, research: 0, technologies: [],
    }, 1, '2000-01-01');
    const service: any = new NationStateService({
      gameId: PERSISTED_GAME_ID,
      currentTurn: () => 1,
      currentDate: () => '2000-01-01',
      isStrictGame: () => false,
      playerPolityId: () => POLITY,
      worldStateOptions: () => ({ modernFacts: true, startDate: '2000-01-01' }),
      initialAccounts: () => ({ [POLITY]: account }),
      sessionAccounts: () => ({ [POLITY]: account }),
      persistentMilitaryNeedsForPolity: () => null,
      persistedMilitaryNeedsForPolity: (polityId: string) => store.persistedStructuralMilitaryNeeds(polityId),
      operationalObjects: () => store,
    });
    const peeked = service.peekResourceStock(POLITY);
    const capacity = storageCapacity(account, effectiveMaterialNeeds(account, undefined, STRUCTURAL));
    expect(peeked?.weapons).toBeCloseTo(capacity.weapons, 6);
    expect(peeked?.fuel).toBeCloseTo(capacity.fuel, 6);
    // Solo righe già persistite: nessun oggetto nuovo.
    expect(operationalRowCount(PERSISTED_GAME_ID)).toBe(rowsBefore);
  });

  it('un ritaglio deciso in LETTURA non viene salvato: la riga persistita resta quella di prima', () => {
    // Review finale (item 2) — `peekResourceStock` salvava il ritaglio calcolato
    // con la capacità di **lettura**: se i reparti persistiti mancano (partita
    // legacy o lettura rientrante) quel tetto è più basso di quello dei percorsi
    // di scrittura e il salvataggio perdeva scorte in modo irreversibile.
    const TRIM_GAME_ID = 'supply-trim-game';
    db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'supply-world', 1, '2000-01-01')`).run(TRIM_GAME_ID);
    resourceRepository.upsert(TRIM_GAME_ID, POLITY, {
      money: 100, debts: [], food: 50, clothing: 20, weapons: 500, fuel: 500, research: 0, technologies: [],
    }, 1, '2000-01-01');
    const service = makeService({ gameId: TRIM_GAME_ID, persistedUnits: [] });
    const peeked = service.peekResourceStock(POLITY);
    // La vista è ritagliata al tetto legacy …
    const legacyCapacity = storageCapacity(account, effectiveMaterialNeeds(account));
    expect(peeked?.weapons).toBeCloseTo(legacyCapacity.weapons, 6);
    // … ma la riga persistita non viene toccata: nessuna perdita irreversibile.
    expect(resourceRepository.get(TRIM_GAME_ID, POLITY)?.stock.weapons).toBe(500);
    // Nemmeno una seconda lettura (nessuna cache del ritaglio) salva il tetto.
    const again = makeService({ gameId: TRIM_GAME_ID, persistedUnits: [] }).peekResourceStock(POLITY);
    expect(again?.weapons).toBeCloseTo(legacyCapacity.weapons, 6);
    expect(resourceRepository.get(TRIM_GAME_ID, POLITY)?.stock.weapons).toBe(500);
  });

  it('il ripiego legacy del fabbisogno militare è dichiarato nei log, una volta per polity', () => {
    // Review finale (item 5) — ruling: nessuna consolidazione ora, ma il ripiego
    // non pode restare silenzioso. Stesso polity, due letture: un solo avviso
    // (limite di frequenza).
    const WARN_GAME_ID = 'supply-warn-game';
    db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'supply-world', 1, '2000-01-01')`).run(WARN_GAME_ID);
    resourceRepository.upsert(WARN_GAME_ID, POLITY, {
      money: 100, debts: [], food: 50, clothing: 2, weapons: 1, fuel: 1, research: 0, technologies: [],
    }, 1, '2000-01-01');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const service = makeService({ gameId: WARN_GAME_ID, persistedUnits: [] });
      service.peekResourceStock(POLITY);
      service.peekResourceStock(POLITY);
      const legacyWarns = warn.mock.calls.filter(call => /Fabbisogno militare legacy/.test(String(call[0])));
      expect(legacyWarns).toHaveLength(1);
      expect(String(legacyWarns[0][0])).toMatch(/nessuna unità persistita/);
      // Con i reparti persistiti il ripiego non c'è e non si avvisa.
      warn.mockClear();
      const withUnits = makeService({ gameId: PERSISTED_GAME_ID });
      withUnits.peekResourceStock(POLITY);
      expect(warn.mock.calls.filter(call => /Fabbisogno militare legacy/.test(String(call[0])))).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * Lettura **non riparante** (`peekResourceStock(…, { repair: false })`): l'epoca
 * classifica il fatto, non solo la scrittura. Una riga rimasta da una semina
 * moderna in un mondo storico non diventa «cassa verificata»: la risemina
 * d'epoca è riservata ai percorsi di scrittura, quindi la lettura tace. Una
 * riga valida si legge **proiettata** (debito 2024 fuori, date/tasso sulla
 * scala del mondo) senza upsert e senza cache.
 *
 * `sessionAccounts` lancia: la lettura non deve passare dal percorso che ripara
 * le scorte (il suo callback chiama `resourceStock` e salva).
 */
describe('peekResourceStock({ repair: false }): zero scritture, ma l\'epoca entra nel fatto', () => {
  const HISTORICAL = { modernFacts: false, startDate: '2000-01-01' };
  const MODERN = { modernFacts: true, startDate: '2000-01-01' };

  function readOnlyService(
    gameId: string,
    world: { modernFacts: boolean; startDate: string },
    accounts: Record<string, unknown> = { [POLITY]: account },
  ) {
    return new NationStateService({
      gameId,
      currentTurn: () => 1,
      currentDate: () => '2000-01-01',
      isStrictGame: () => false,
      playerPolityId: () => POLITY,
      worldStateOptions: () => world,
      initialAccounts: () => accounts,
      sessionAccounts: () => {
        throw new Error('lettura non riparante: sessionAccounts non deve essere interrogato');
      },
      persistentMilitaryNeedsForPolity: () => null,
      persistedMilitaryNeedsForPolity: () => null,
    }) as any;
  }

  const debt = (over: Record<string, unknown> = {}): any => ({
    id: 'debt-inherited-legacy', label: 'Debito ereditato 10 anni', principal: 10,
    annualRatePct: 4.2, issuedDate: '1951-01-01', maturityDate: '1961-01-01', termYears: 10,
    ...over,
  });

  const stockWith = (over: Record<string, unknown> = {}): any => ({
    money: 40, food: 1, clothing: 0, weapons: 0, fuel: 0, research: 0,
    debts: [], technologies: [], ...over,
  });

  const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const persistedStock = (gameId: string) => resourceRepository.get(gameId, POLITY)?.stock;

  it('una semina moderna in un mondo storico non è un fatto: null, riga intatta, nessun upsert', () => {
    resourceRepository.upsert(ERA_LEGACY_GAME_ID, POLITY, stockWith({
      money: 1200, food: 90, clothing: 20, weapons: 3, fuel: 2,
      debts: [debt({
        id: 'debt-inherited-2024', principal: 2500,
        issuedDate: '2024-01-01', maturityDate: '2034-01-01',
      })],
    }), 1, '2000-01-01');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const service = readOnlyService(ERA_LEGACY_GAME_ID, HISTORICAL);
      // Cassa e debito sono su scala 2024: i percorsi di scrittura
      // riseminerebbero dai dati dell'epoca, la lettura non li usa.
      expect(service.peekResourceStock(POLITY, { repair: false })).toBeNull();
      expect(service.peekStockCached(POLITY)).toBeNull();
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      expect(persistedStock(ERA_LEGACY_GAME_ID)?.money).toBe(1200);
      expect(persistedStock(ERA_LEGACY_GAME_ID)?.debts).toHaveLength(1);
      // Il default resta quello di sempre: la scrittura risemina.
      expect(service.resourceStock(POLITY).money).not.toBe(1200);
    } finally {
      upsert.mockRestore();
    }
  });

  it('una riga valida si legge proiettata (debito 2024 fuori) senza salvare né mettere in cache', () => {
    resourceRepository.upsert(ERA_VALID_GAME_ID, POLITY, stockWith({
      debts: [
        debt({ id: 'debt-inherited-old' }),
        debt({
          id: 'debt-player-1', label: 'Titolo 10 anni', principal: 5, annualRatePct: 4.5,
          issuedDate: '2000-01-01', maturityDate: '2010-01-01',
        }),
      ],
    }), 1, '2000-01-01');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const service = readOnlyService(ERA_VALID_GAME_ID, HISTORICAL);
      const peeked = service.peekResourceStock(POLITY, { repair: false });
      expect(peeked?.money).toBe(40);
      // La tranche 2024 sparisce dalla vista; il debito del giocatore resta.
      expect(peeked?.debts.map((entry: any) => entry.id)).toEqual(['debt-player-1']);
      expect(peeked?.debts[0].principal).toBe(5);
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      // Il salvataggio conserva entrambe le tranche: nessuna bonifica scritta.
      expect(persistedStock(ERA_VALID_GAME_ID)?.debts).toHaveLength(2);
      // Nemmeno una cache: la prossima lettura riparte dalla riga persistita.
      expect(service.peekStockCached(POLITY)).toBeNull();
    } finally {
      upsert.mockRestore();
    }
  });

  it('in un mondo moderno date e tasso si proiettano, ma la riga non viene riscritta', () => {
    resourceRepository.upsert(ERA_MODERN_GAME_ID, POLITY, stockWith({
      debts: [debt({ id: 'debt-inherited-1951' })],
    }), 1, '2000-01-01');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const service = readOnlyService(ERA_MODERN_GAME_ID, MODERN);
      const peeked = service.peekResourceStock(POLITY, { repair: false });
      expect(peeked?.money).toBe(40);
      expect(peeked?.debts[0].issuedDate).toBe('2000-01-01');
      expect(peeked?.debts[0].maturityDate).toBe('2010-01-01');
      expect(peeked?.debts[0].annualRatePct).toBeCloseTo(inheritedCarryRatePct(account.debtBurdenPct), 6);
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      expect(persistedStock(ERA_MODERN_GAME_ID)?.debts[0].issuedDate).toBe('1951-01-01');
      expect(service.peekStockCached(POLITY)).toBeNull();
    } finally {
      upsert.mockRestore();
    }
  });

  it('senza conto iniziale un mondo moderno non proietta il tasso: nessun fatto', () => {
    resourceRepository.upsert(ERA_NO_ACCOUNT_GAME_ID, POLITY, stockWith({
      debts: [debt({ id: 'debt-inherited-noc' })],
    }), 1, '2000-01-01');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const service = readOnlyService(ERA_NO_ACCOUNT_GAME_ID, MODERN, {});
      // Il carry non è misurabile senza il conto: meglio l'assenza della riga
      // che un tasso inventato.
      expect(service.peekResourceStock(POLITY, { repair: false })).toBeNull();
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      expect(persistedStock(ERA_NO_ACCOUNT_GAME_ID)?.debts).toHaveLength(1);
    } finally {
      upsert.mockRestore();
    }
  });
});
