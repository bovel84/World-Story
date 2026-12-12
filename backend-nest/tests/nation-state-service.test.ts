/**
 * NationStateService — test di isolamento (DB temporaneo): modificatori,
 * riserve naturali e mercato. Lo stato materiale è coperto end-to-end da
 * material-economy/natural-resource-integration; qui si verifica il servizio.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { annualDebtServiceMld } from '../src/core/simulation/MaterialEconomy';
import { naturalResourceRevenueMonthly } from '../src/core/simulation/FiscalBudget';
import { naturalResourcesFor } from '../src/core/simulation/MilitaryIndustry';
import os from 'os';
import path from 'path';
import fs from 'fs';

const TEST_DB = path.join(os.tmpdir(), `world-story-nation-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let NationStateService: any;
const GAME_ID = 'nation-game';

function makeService(accounts: Record<string, any> = {}, overrides: Record<string, any> = {}) {
  return new NationStateService({
    gameId: GAME_ID,
    currentTurn: () => 1,
    currentDate: () => '1951-01-01',
    isStrictGame: () => false,
    playerPolityId: () => 'PLAYER',
    worldStateOptions: () => ({ modernFacts: false, startDate: '1951-01-01' }),
    initialAccounts: () => ({}),
    sessionAccounts: () => accounts,
    ...overrides,
  });
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  db.prepare(`INSERT INTO worlds (id, name, description, start_date, base_prompt) VALUES ('n-world', 'N', '', '1951-01-01', '')`).run();
  db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'n-world', 1, '1951-01-01')`).run(GAME_ID);
  const mod = await import('../src/game/NationStateService');
  NationStateService = mod.NationStateService;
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

describe('NationStateService — modificatori', () => {
  it('parte dalla neutralità e persiste', () => {
    const svc = makeService();
    const empty = svc.modifiersFor('PLAYER');
    expect(empty.stability).toBeTypeOf('number');
    svc.saveModifiers('PLAYER', { ...empty, stability: empty.stability + 5 });
    expect(svc.modifiersFor('PLAYER').stability).toBe(empty.stability + 5);

    // Una nuova istanza rilegge dal DB.
    const reloaded = makeService();
    expect(reloaded.modifiersFor('PLAYER').stability).toBe(empty.stability + 5);
  });
});

describe('NationStateService — riserve naturali', () => {
  it('semina il ledger dal giacimento e lo persiste', () => {
    const svc = makeService();
    const ledger = svc.resourceLedger('PLAYER');
    expect(Object.keys(ledger).length).toBeGreaterThan(0);

    const reloaded = makeService();
    expect(Object.keys(reloaded.resourceLedger('PLAYER')).length).toBe(Object.keys(ledger).length);
  });
});

describe('NationStateService — mercato e cache', () => {
  it('ensureMarket è idempotente e peekStockCached parte vuoto', () => {
    const svc = makeService();
    expect(svc.peekStockCached('PLAYER')).toBeNull();
    const first = svc.ensureMarket();
    const second = svc.ensureMarket();
    expect(second).toBe(first);
  });
});

describe('NationStateService — avanzamento materiale', () => {
  const accounts = { PLAYER: { provinces: 3, nominalGdpUsdBillions: 100 } };

  it('advanceResources produce il report del magazzino del giocatore', () => {
    const svc = makeService(accounts);
    const lines = svc.advanceResources(30, accounts, '1951-01-31');
    expect(Array.isArray(lines)).toBe(true);
    expect(lines.some((l: string) => l.includes('🏭'))).toBe(true);
  });

  it('un salto lungo dichiara i flussi effettivi del periodo, non la somma di tassi finali', () => {
    const fiscal = {
      ...accounts,
      PLAYER: { ...accounts.PLAYER, monthlyRevenue: 2, monthlyExpenses: 1.5, monthlyBalance: 0.5 },
    };
    const svc = makeService(fiscal);
    const lines = svc.advanceResources(60, fiscal, '1951-03-02');
    const text = lines.join(' ');
    expect(text).toContain('Bilancio ordinario del periodo (2 periodi)');
    expect(text).toMatch(/entrate .*spese .*interessi .*saldo/);
  });

  it('un salto lungo riporta gli aggregati materiali anche senza flussi fiscali', () => {
    // Review 3b: l'aggregato materiale preesistente («Nel periodo …») non
    // appartiene al blocco fiscale e non deve sparire quando entrate e spese
    // sono zero. Il rendiconto del periodo resta indipendente.
    const flat = {
      PLAYER: {
        polityId: 'PLAYER', provinces: 3, population: 10_000_000,
        nominalGdpUsdBillions: 100, monthlyRevenue: 0, monthlyExpenses: 0, monthlyBalance: 0,
      },
    };
    const svc = makeService(flat, {
      materialOverlay: () => ({ production: { food: 12 }, consumption: { food: 2 }, naturalInputs: {} }),
    });
    const text = svc.advanceResources(60, flat, '1951-03-02').join(' ');
    expect(text).toContain('Nel periodo (2 periodi)');
    expect(text).toContain('prodotti dagli impianti');
    // Nessun flusso fiscale: la riga del bilancio ordinario del periodo non
    // viene inventata, ma quella materiale resta.
    expect(text).not.toContain('Bilancio ordinario del periodo');
  });

  it('getResources espone stock, conto e debito', () => {
    const svc = makeService(accounts);
    const res = svc.getResources();
    expect(res.stock).toBeTruthy();
    expect(res.account).toBe(accounts.PLAYER);
    expect(typeof res.debt).toBe('number');
    expect(Array.isArray(res.debts)).toBe(true);
  });

  it('proietta il bilancio ordinario con la dotazione naturale di default, senza scrivere il ledger', () => {
    const svc = makeService();
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM game_natural_resources WHERE game_id = ?').get(GAME_ID) as any).n;
    const before = count();
    const account = {
      polityId: 'USA', provinces: 3, population: 200_000_000, gdp: 500, militaryPower: 300,
      factories: 4, ports: 2, universities: 3, forces: 6, mobilized: 0,
      monthlyRevenue: 40, monthlyExpenses: 41, monthlyBalance: -1, annualGrowthRate: 0.02,
      stability: 60, defenceBurdenPct: 2.4, warEffort: 30, socialTension: 20,
      nominalGdpUsdBillions: 1_000, gdpPerCapitaUsd: 5_000, government: 'Repubblica',
    };
    const stock = {
      money: 22.92, food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [],
      debts: [{ id: 'd', label: 'Titolo', principal: 100, annualRatePct: 2.4,
        issuedDate: '1951-01-01', maturityDate: '1961-01-01', termYears: 10 }],
    };
    const projected = svc.ordinaryBudgetAccount(account, 'USA', { stock });
    const extra = naturalResourceRevenueMonthly(naturalResourcesFor('USA'));
    expect(extra).toBeGreaterThan(0);
    expect(projected.monthlyRevenue).toBeCloseTo(40 + extra, 6);
    expect(projected.monthlyExpenses).toBeCloseTo(41 + annualDebtServiceMld(stock as any) / 12, 6);
    expect(projected.monthlyBalance).toBeCloseTo(projected.monthlyRevenue - projected.monthlyExpenses, 9);
    expect(projected.ordinaryBudget.primaryRevenue).toBe(40);
    expect(projected.ordinaryBudget.primaryExpenses).toBe(41);

    // Riproiettare un conto già proiettato non somma due volte extra/interessi.
    const twice = svc.ordinaryBudgetAccount(projected, 'USA', { stock });
    expect(twice.monthlyRevenue).toBeCloseTo(projected.monthlyRevenue, 9);
    expect(twice.monthlyBalance).toBeCloseTo(projected.monthlyBalance, 9);
    // La lettura non ha materializzato un ledger: usa la dotazione di semina.
    expect(count()).toBe(before);
  });

  it('senza magazzino noto non dichiara un bilancio composto con interessi a zero', () => {
    // Review 3b: se il conto esiste ma il magazzino non è noto, gli interessi
    // sono ignoti. Sommare i soli ricavi naturali e scrivere «interessi 0»
    // produrrebbe un totale che il motore non ha misurato.
    const svc = makeService();
    const account = {
      polityId: 'USA', provinces: 3, population: 200_000_000,
      monthlyRevenue: 40, monthlyExpenses: 41, monthlyBalance: -1,
      annualGrowthRate: 0.02, nominalGdpUsdBillions: 1_000,
    };
    const projected = svc.ordinaryBudgetAccount(account, 'USA', { stock: null });
    expect(projected).toBe(account);
    expect(projected.monthlyRevenue).toBe(40);
    expect(projected.monthlyExpenses).toBe(41);
    expect(projected.ordinaryBudget).toBeUndefined();
  });

  it('in strict il conto resta invariato anche con il magazzino noto', () => {
    // Il percorso strict non compone un secondo bilancio: la correzione del
    // magazzino ignoto non deve cambiare la sua proiezione (nulla).
    const svc = makeService({}, { isStrictGame: () => true });
    const account = {
      polityId: 'USA', monthlyRevenue: 40, monthlyExpenses: 41, monthlyBalance: -1,
    };
    const stock = { money: 22.92, food: 0, clothing: 0, weapons: 0, fuel: 0, research: 0, technologies: [], debts: [] };
    expect(svc.ordinaryBudgetAccount(account, 'USA', { stock })).toBe(account);
  });
});

type TestRegion = { owner: string; militaryPower: number; borders?: string[] };

/** Servizio con un mondo minimo: solo `regions` e i nomi contano per i vicini. */
function makePressureService(regions: Record<string, TestRegion>) {
  const map = new Map(Object.entries(regions));
  return new NationStateService({
    gameId: GAME_ID,
    currentTurn: () => 1,
    currentDate: () => '1951-01-01',
    isStrictGame: () => false,
    playerPolityId: () => 'ALB',
    worldStateOptions: () => ({ modernFacts: false, startDate: '1951-01-01' }),
    initialAccounts: () => ({}),
    sessionAccounts: () => ({}),
    regions: () => map,
    publicPolityName: (id: string) => id,
    relationToPlayer: () => 'neutral',
  } as any);
}

describe('NationStateService — vicini delle pressioni esterne (adiacenza reale)', () => {
  // Albania con due vicini reali (Italia forte, Grecia debole) e una potenza
  // lontana (Finlandia) che NON confina: non deve mai comparire.
  const worldWithFarPower: Record<string, TestRegion> = {
    R_ALB: { owner: 'ALB', militaryPower: 5, borders: ['R_ITA', 'R_GRE'] },
    R_ITA: { owner: 'ITA', militaryPower: 40 },
    R_ITA2: { owner: 'ITA', militaryPower: 5 },
    R_GRE: { owner: 'GRE', militaryPower: 10 },
    R_FIN: { owner: 'FIN', militaryPower: 999 },
  };

  it('tiene solo i vicini reali, mai la potenza lontana', () => {
    const ids = makePressureService(worldWithFarPower).pressureNeighbours().map((n: any) => n.polityId);
    expect(ids).toEqual(['ITA', 'GRE']);
    expect(ids).not.toContain('FIN');
  });

  it('include il vicino reale debole (l\'adiacenza vince sulla potenza)', () => {
    const ids = makePressureService(worldWithFarPower).pressureNeighbours().map((n: any) => n.polityId);
    expect(ids).toContain('GRE');
  });

  it('somma la potenza delle regioni dello stesso vicino', () => {
    const ita = makePressureService(worldWithFarPower).pressureNeighbours()
      .find((n: any) => n.polityId === 'ITA');
    expect(ita?.militaryPower).toBe(45);
  });

  it('senza vicini reali restituisce lista vuota (nessun polity inventato)', () => {
    const isolated: Record<string, TestRegion> = {
      R_ALB: { owner: 'ALB', militaryPower: 5, borders: [] },
      R_FIN: { owner: 'FIN', militaryPower: 999 },
    };
    expect(makePressureService(isolated).pressureNeighbours()).toEqual([]);
  });

  it('ignora neutral e proprietari senza regioni note', () => {
    const world: Record<string, TestRegion> = {
      R_ALB: { owner: 'ALB', militaryPower: 5, borders: ['R_NEUTRAL', 'R_GHOST'] },
      R_NEUTRAL: { owner: 'neutral', militaryPower: 500 },
    };
    expect(makePressureService(world).pressureNeighbours()).toEqual([]);
  });

  it('dati legacy senza adiacenza: nessun vicino inventato', () => {
    const legacy: Record<string, TestRegion> = {
      R_ALB: { owner: 'ALB', militaryPower: 5 },
      R_FIN: { owner: 'FIN', militaryPower: 999 },
      R_ITA: { owner: 'ITA', militaryPower: 40 },
    };
    expect(makePressureService(legacy).pressureNeighbours()).toEqual([]);
  });

  it('mantiene il limite a 8 vicini, dal più armato', () => {
    const regions: Record<string, TestRegion> = {
      R_ALB: { owner: 'ALB', militaryPower: 5, borders: [] },
    };
    for (let i = 0; i < 10; i++) {
      const id = `R_N${i}`;
      regions[id] = { owner: `N${i}`, militaryPower: 10 + i };
      regions.R_ALB.borders!.push(id);
    }
    const result = makePressureService(regions).pressureNeighbours();
    expect(result).toHaveLength(8);
    expect(result[0].polityId).toBe('N9');
    expect(result.map((n: any) => n.polityId)).not.toContain('N0');
  });
});
