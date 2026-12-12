/**
 * GameDataService — assemblaggio del read model GameData (DB temporaneo per
 * le pressioni; nessuna LLM).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { storageCapacity } from '../src/core/simulation/MaterialEconomy';
import { buildVerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { governmentSalienceContext } from '../src/core/government/GovernmentSalienceSnapshot';

const TEST_DB = path.join(os.tmpdir(), `world-story-gamedata-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let GameDataService: any;
const GAME_ID = 'gamedata-game';

function makeCtx() {
  const regions = new Map<string, any>([
    ['r1', { id: 'r1', name: 'Roma', owner: 'PLAYER', color: '#ff0000', population: 10, gdp: 10, militaryPower: 10, objects: [], status: 'active' }],
    ['r2', { id: 'r2', name: 'Parigi', owner: 'FRA', color: '#0000ff', population: 8, gdp: 8, militaryPower: 8, objects: [], status: 'active' }],
  ]);
  const accounts = {
    PLAYER: { provinces: 1, nominalGdpUsdBillions: 100, militaryPower: 10, forces: 0, mobilized: 0 },
    FRA: { provinces: 1, nominalGdpUsdBillions: 80, militaryPower: 8, forces: 0, mobilized: 0 },
  };
  return {
    gameId: GAME_ID,
    players: () => [{ id: 'p1', name: 'Raw', regionId: 'r1', color: '#ff0000', polityId: 'PLAYER' }],
    regions: () => regions,
    playerPolityId: () => 'PLAYER',
    currentDate: () => '1951-01-01',
    currentTurn: () => 1,
    difficulty: () => 'normal',
    consolidatedHistory: () => '',
    keepRawTail: () => 3,
    worldName: () => 'Test World',
    worldBasePrompt: () => 'lore',
    worldStartDate: () => '1951-01-01',
    worldSimulationRules: () => undefined,
    isStrictGame: () => false,
    publicPolityName: (id: string) => (id === 'PLAYER' ? 'Italia' : id),
    sessionAccounts: () => accounts,
    arsenalUnits: () => ({ infantry: 1 }),
    peekArsenal: () => undefined,
    resourceStock: () => ({ money: 10, food: 10, fuel: 10, clothing: 0, weapons: 0, debts: [] }),
    resourceLedger: () => ({}),
    modifiersFor: () => ({ stability: 50 }),
    productionOrders: () => [],
    governmentVoices: () => null,
    governmentVoiceKey: () => 'k',
    peekCrisis: () => ({ level: 'low', headline: 'h', summary: 's', risks: [], criticalDays: {}, episodes: {}, collapseDays: 90 }),
    ending: () => null,
    pendingFundingNotes: () => null,
    buildNpcStrategicDossiers: () => 'dossier-testo',
    relationships: () => ({ relations: [] }),
    chatTranscripts: () => ({ chats: [] }),
    actions: () => [],
    results: () => [],
  };
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  db.prepare(`INSERT INTO worlds (id, name, description, start_date, base_prompt) VALUES ('gd-world', 'W', '', '1951-01-01', '')`).run();
  db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, 'gd-world', 1, '1951-01-01')`).run(GAME_ID);
  const mod = await import('../src/game/GameDataService');
  GameDataService = mod.GameDataService;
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

describe('GameDataService — read model', () => {
  it('trasmette un’agenda attiva al narratore e alla stessa whitelist delle reazioni', () => {
    const data = new GameDataService({ ...makeCtx(), activeNpcObjectives: () => [{
      id: 'trade-france', polityId: 'FRA', type: 'economic_recovery', status: 'active', priority: 2,
      description: 'Riaprire il negoziato commerciale', reason: 'Accesso al mercato',
      createdDate: '1951-01-01', reviewedDate: '1951-01-01', targetPolityId: null,
    }] }).build();
    expect(data.worldCauses).toEqual([expect.objectContaining({ sourceRef: 'agenda:trade-france' })]);
    expect(data.reactionContextData.actors.find((a: any) => a.id === 'FRA').because).toContain('agenda:trade-france');
    expect(data.reactionContextData.allowedOptionIds).toContain('FRA:negotiate');
  });

  it('assembla identità, mondo e giocatore', () => {
    const data = new GameDataService(makeCtx()).build();
    expect(data.id).toBe(GAME_ID);
    expect(data.world.name).toBe('Test World');
    expect(data.world.startDate).toBe('1951-01-01');
    expect(data.playerPolityId).toBe('PLAYER');
    // Il nome grezzo del giocatore è sostituito dal nome pubblico della polity.
    expect(data.players[0].name).toBe('Italia');
    expect(data.playerPolityName).toBe('Italia');
  });

  it('include stato materiale, crisi e dossier NPC', () => {
    const data = new GameDataService(makeCtx()).build();
    expect(data.worldState.accounts.PLAYER.effectiveMilitaryPower).toBeTypeOf('number');
    expect(data.worldState.crisis.level).toBe('low');
    expect(data.worldState.modifiers.stability).toBe(50);
    expect(data.npcStrategicProfiles).toBe('dossier-testo');
    expect(data.strictMode).toBe(false);
  });
});

describe('C6 — il prompt usa la stessa contabilità dei segnali', () => {
  // Conto con reparti dichiarati ma senza oggetti persistiti: il percorso
  // legacy dimsensiona su `forces × coefficiente`, quello canonico sui reparti.
  const militaryAccount = () => {
    const base = makeCtx();
    const accounts = {
      PLAYER: { ...base.sessionAccounts().PLAYER, population: 1_000_000, forces: 10, mobilized: 0 },
      FRA: base.sessionAccounts().FRA,
    };
    return { ...base, sessionAccounts: () => accounts };
  };
  // Reparti persistiti: base di pace diversa dal conto legacy (armamenti 2,5 vs 0,2).
  const structural = { food: 0, clothing: 0, weapons: 2.5, fuel: 1 };

  it('bisogni e capacità nascono dal fabbisogno dei reparti, non dal conto legacy', () => {
    const ctx = militaryAccount();
    const data = new GameDataService({ ...ctx, persistedMilitaryNeedsForPolity: () => structural }).build();
    expect(data.worldState.resources.needs.weapons).toBeCloseTo(2.5, 6);
    expect(data.worldState.resources.needs.fuel).toBeCloseTo(1, 6);
    // Il tetto è quello del motore: mesi di riserva × fabbisogno efficace.
    const expected = storageCapacity(ctx.sessionAccounts().PLAYER, { food: 0.02, clothing: 0.008, weapons: 2.5, fuel: 1 });
    expect(data.worldState.resources.capacity.weapons).toBeCloseTo(expected.weapons, 6);
  });

  it('senza reparti persistiti la lettura resta quella legacy di sempre', () => {
    const data = new GameDataService({ ...militaryAccount(), persistedMilitaryNeedsForPolity: () => null }).build();
    expect(data.worldState.resources.needs.weapons).toBeCloseTo(0.2, 6);
    expect(data.worldState.resources.capacity.weapons).toBeCloseTo(storageCapacity(militaryAccount().sessionAccounts().PLAYER).weapons, 6);
  });

  it('la scorta mostrata non supera mai la capacità dichiarata (caso del catalogo)', () => {
    const ctx = militaryAccount();
    // 24,6 armamenti con il tetto legacy di 4: prima del fix la scorta mostrata
    // superava la capacità dichiarata, quindi il test era verde per vacuità.
    const stock = { money: 10, food: 1, fuel: 2, clothing: 0, weapons: 24.6, debts: [] };
    const needs = { food: 0, clothing: 0, weapons: 4, fuel: 1 };
    const data = new GameDataService({ ...ctx, persistedMilitaryNeedsForPolity: () => needs, resourceStock: () => stock }).build();
    expect(storageCapacity(ctx.sessionAccounts().PLAYER).weapons).toBeCloseTo(4, 6);
    expect(data.worldState.resources.capacity.weapons).toBeGreaterThan(stock.weapons);
    for (const key of ['food', 'clothing', 'weapons', 'fuel'] as const) {
      expect(Number(stock[key])).toBeLessThanOrEqual(data.worldState.resources.capacity[key] + 1e-9);
    }
  });

  it('in guerra la copertura del prompt è quella del periodo, come i segnali', () => {
    // Reparti su un fronte d'attacco: il fabbisogno del periodo (×1,8) è più
    // alto della base di pace. La copertura si misura su quello che il tick
    // sottrae davvero, non sulla base che gonfiava il margine.
    const period = { food: 0, clothing: 0, weapons: 4.5, fuel: 1.8 };
    const stock = { money: 10, food: 1, clothing: 0, weapons: 9, debts: [] } as any;
    const ctx = militaryAccount();
    const data = new GameDataService({ ...ctx,
      persistedMilitaryNeedsForPolity: () => structural,
      persistedPeriodMilitaryNeedsForPolity: () => period,
      resourceStock: () => stock,
    }).build();
    expect(data.worldState.resources.needs.weapons).toBeCloseTo(4.5, 6);
    // Il tetto resta la base strutturale di pace: la guerra consuma, non
    // costruisce depositi nuovi.
    expect(data.worldState.resources.capacity.weapons).toBeCloseTo(
      storageCapacity(ctx.sessionAccounts().PLAYER, { food: 0.02, clothing: 0.008, weapons: 2.5, fuel: 1 }).weapons, 6);
    const snapshot = buildVerifiedWorldSnapshot({ gameData: data, operationalRows: [], periodMilitaryNeeds: period });
    const signalCoverage = governmentSalienceContext(snapshot).supplyCoverageMonths;
    expect(signalCoverage).toBeCloseTo(9 / 4.5, 6);
    const promptCoverage = Number(data.worldState.resources.stock.weapons) / data.worldState.resources.needs.weapons;
    expect(promptCoverage).toBeCloseTo(signalCoverage as number, 6);
  });
});
