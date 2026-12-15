/**
 * P1 Forze — organizzazione libera delle divisioni, sulla sessione vera.
 * ====================================================================
 * Verifica i contratti che il giocatore vede: creare una divisione a Milano con
 * uomini e armi scelti, rinominarla, dividerla, fonderla, scioglierla e
 * riassegnare uomini/pezzi fra reparti della stessa provincia — senza perdite,
 * senza duplicazioni e con l'anteprima `dryRun` che non scrive.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

const TEST_DB = path.join(os.tmpdir(), `world-story-org-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'org_world';
let db: any;
let registry: any;
let createGame: () => { gameId: string; session: any };

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{}' }; },
  async stream(_m: string, _s: string, _u: string, onToken: (chars: number) => void) { onToken(1); return { content: '{}' }; },
  clearCache() {},
};

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Org World', description: '', startDate: '2000-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [
      {
        id: `${WORLD_ID}_ITA`, name: 'Italia', color: '#FF0000', owner: 'ITA',
        population: 59_000_000, gdp: 2100, militaryPower: 320, flag: 'ITA', coastal: true,
        objects: [
          { id: 'f1', type: 'factory', name: 'Acciaierie', level: 5 },
          { id: 'p1', type: 'port', name: 'Porto', level: 3 },
          { id: 'a1', type: 'army', name: '1ª Armata', level: 4 },
        ],
      },
      { id: `${WORLD_ID}_MIL`, name: 'Milano', color: '#FF8888', owner: 'ITA', population: 3_000_000, gdp: 200, militaryPower: 10, flag: 'ITA', objects: [] },
      { id: `${WORLD_ID}_AUT`, name: 'Austria', color: '#00FF00', owner: 'AUT', population: 9_000_000, gdp: 400, militaryPower: 40, flag: 'AUT', objects: [{ id: 'a2', type: 'army', name: 'Bundesheer', level: 2 }] },
    ],
  );
  createGame = () => registry.createSession(WORLD_ID, 'Player', `${WORLD_ID}_ITA`, '#FF0000');
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* tmp */ }
});

const PID = 'ITA';
const store = (session: any) => (session as any).operationalStoreFor();
const units = (session: any): any[] => store(session).units();
const arsenal = (session: any) => (session as any).military.arsenalUnits(PID);
const setArsenal = (session: any, bag: Record<string, number>) => (session as any).military.saveArsenal(PID, bag);
const personnel = (session: any) => store(session).personnel();
const MEN = (session: any) => ({
  active: Math.round(personnel(session).activePersonnel),
  reserve: Math.round(personnel(session).trainedReserve),
});
const total = (rows: any[], pick: (row: any) => number) => rows.reduce((sum, row) => sum + pick(row), 0);
const equipmentSum = (rows: any[], id: string) => total(rows, row => Math.round(Number(row.equipment?.[id] || 0)));

const ready = () => {
  const { session } = createGame();
  setArsenal(session, { ...arsenal(session), fucili: 20_000 });
  return session;
};

describe('P1 Forze — organizzazione libera (sessione)', () => {
  it('crea una divisione a Milano con uomini e armi scelti, e la persiste', () => {
    const session = ready();
    const before = MEN(session);
    const depotBefore = arsenal(session).fucili;
    const impact = session.organizeForces({ op: 'create', men: 5_000, equipment: { fucili: 4_000 }, name: 'Divisione Milano', regionId: `${WORLD_ID}_MIL` });
    expect(impact.applied).toBe(true);
    expect(impact.blocked).toBe(false);
    const created = units(session).find(unit => String(unit.id) === String(impact.createdUnitId));
    expect(created).toMatchObject({ name: 'Divisione Milano', personnel: 5_000, regionId: `${WORLD_ID}_MIL`, regionName: 'Milano' });
    expect(created.equipment.fucili).toBe(4_000);
    expect(MEN(session).active).toBe(before.active + 5_000);
    expect(MEN(session).reserve).toBe(before.reserve - 5_000);
    expect(arsenal(session).fucili).toBe(depotBefore - 4_000);
    // Persistenza: la riga è nel database, non solo in cache.
    expect(store(session).persistedUnits().some(unit => String(unit.id) === String(created.id))).toBe(true);
  });

  it('l’anteprima non scrive nulla', () => {
    const session = ready();
    const before = JSON.stringify(units(session));
    const impact = session.organizeForces({ op: 'create', men: 1_000, regionId: `${WORLD_ID}_MIL`, dryRun: true });
    expect(impact.blocked).toBe(false);
    expect(JSON.stringify(units(session))).toBe(before);
    expect(arsenal(session).fucili).toBe(20_000);
  });

  it('divide, fonde e scioglie: i totali tornano, senza perdite né duplicati', () => {
    const session = ready();
    const startMen = MEN(session).active;
    const startRifles = arsenal(session).fucili;
    const assignedBefore = equipmentSum(units(session), 'fucili');
    const unit = units(session).find(item => item.armyId === 'a1' && item.personnel > 0);
    const split = session.organizeForces({ op: 'split', unitId: unit.id, men: 1_000, equipment: { fucili: 500 }, name: 'Distaccamento' });
    expect(split.applied).toBe(true);
    const child = units(session).find(item => String(item.id) === String(split.createdUnitId));
    expect(child.personnel).toBe(1_000);
    expect(total(units(session), item => item.personnel)).toBe(startMen);
    expect(equipmentSum(units(session), 'fucili')).toBe(assignedBefore);

    const merge = session.organizeForces({ op: 'merge', fromUnitId: child.id, intoUnitId: unit.id });
    expect(merge.applied).toBe(true);
    expect(units(session).some(item => item.id === child.id)).toBe(false);
    expect(total(units(session), item => item.personnel)).toBe(startMen);

    const dissolve = session.organizeForces({ op: 'dissolve', unitId: unit.id });
    expect(dissolve.applied).toBe(true);
    expect(units(session).some(item => item.id === unit.id)).toBe(false);
    expect(MEN(session).active).toBe(startMen - unit.personnel);
    expect(arsenal(session).fucili).toBe(startRifles + Math.round(Number(unit.equipment?.fucili || 0)));
  });

  it('rinomina, riassegna nella stessa provincia e cambia l’organico', () => {
    const session = ready();
    const a = units(session).find(item => item.armyId === 'a1' && item.personnel > 0);
    const b = units(session).find(item => item.armyId === 'a1' && item.id !== a.id && item.personnel > 0);
    expect(session.organizeForces({ op: 'rename', unitId: a.id, name: 'Divisione alpina' }).applied).toBe(true);
    expect(units(session).find(item => item.id === a.id).name).toBe('Divisione alpina');
    const menA = units(session).find(item => item.id === a.id).personnel;
    const menB = units(session).find(item => item.id === b.id).personnel;
    const moved = session.organizeForces({ op: 'reallocate', fromUnitId: a.id, toUnitId: b.id, men: 500 });
    expect(moved.applied).toBe(true);
    expect(units(session).find(item => item.id === a.id).personnel).toBe(menA - 500);
    expect(units(session).find(item => item.id === b.id).personnel).toBe(menB + 500);
    expect(session.organizeForces({ op: 'establishment', unitId: a.id, men: menA + 3_000 }).applied).toBe(true);
    expect(units(session).find(item => item.id === a.id).establishmentPersonnel).toBe(menA + 3_000);
  });

  it('spiega in italiano perché non si può: riserva, deposito, provincia', () => {
    const session = ready();
    const poor = session.organizeForces({ op: 'create', men: 99_000_000, regionId: `${WORLD_ID}_MIL` });
    expect(poor.blocked).toBe(true);
    expect(poor.blockedReason).toContain('Riserva insufficiente');
    expect(() => session.organizeForces({ op: 'create', men: 100, regionId: `${WORLD_ID}_AUT` }))
      .toThrow(/controllata dal paese/);
  });
});
