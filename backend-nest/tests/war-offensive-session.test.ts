/** Guerra offensiva — l'atto firmato dichiara guerra, i reparti marciano al confine e attaccano. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { movementDaysPerHop } from '../src/core/simulation/MilitaryMovement';

const TEST_DB = path.join(os.tmpdir(), `world-story-war-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD = 'war_world';
const PID = 'ITA';
const AUT = 'AUT';
const R = {
  a: `${WORLD}_A`, b: `${WORLD}_B`, c: `${WORLD}_C`, d: `${WORLD}_D`, enemy: `${WORLD}_AUT`,
};

let db: any;
let registry: any;
let gamesRouter: any;
let createGame: () => { gameId: string; session: any };

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{}' }; },
  async stream(_m: string, _s: string, _u: string, onToken: (chars: number) => void) { onToken(1); return { content: '{}' }; },
  clearCache() {},
};

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repositories = await import('../src/repositories');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(provider);
  registry = registryModule.getSessionRegistry();
  gamesRouter = (await import('../src/routes/games.routes')).gamesRouter;
  repositories.worldRepository.createWithRegions(
    { id: WORLD, name: 'War World', description: '', startDate: '1940-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [
      {
        id: R.a, name: 'Roma', color: '#cc0000', owner: PID, population: 10_000_000, gdp: 500,
        militaryPower: 100, flag: PID, borders: [R.b],
        objects: [{ id: 'army-p6', type: 'army', name: 'Armata P6', level: 1 }],
      },
      { id: R.b, name: 'Firenze', color: '#dd2222', owner: PID, population: 5_000_000, gdp: 200, militaryPower: 50, flag: PID, borders: [R.a, R.c], objects: [] },
      { id: R.c, name: 'Bologna', color: '#ee4444', owner: PID, population: 4_000_000, gdp: 180, militaryPower: 40, flag: PID, borders: [R.b, R.d], objects: [] },
      { id: R.d, name: 'Verona', color: '#ff6666', owner: PID, population: 3_000_000, gdp: 140, militaryPower: 30, flag: PID, borders: [R.c, R.enemy], objects: [] },
      {
        id: R.enemy, name: 'Tirolo', color: '#00aa00', owner: AUT, population: 4_000_000, gdp: 160,
        militaryPower: 200, flag: AUT, borders: [R.d],
        objects: [{ id: 'army-aut', type: 'army', name: 'Bundesheer', level: 1 }],
      },
      { id: `${WORLD}_GRC`, name: 'Attica', color: '#0000aa', owner: 'GRC', population: 2_000_000, gdp: 80, militaryPower: 20, flag: 'GRC', borders: [], objects: [] },
    ],
  );
  createGame = () => registry.createSession(WORLD, 'Player', R.a, '#cc0000');
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(TEST_DB + suffix)) fs.rmSync(TEST_DB + suffix);
  } catch { /* tmp */ }
});


const units = (session: any): any[] => session.operationalStoreFor().units();
const mine = (session: any) => units(session).filter(item => String(item.polityId) === PID && item.status !== 'destroyed');
const notes = (session: any): string[] => (session as any).pendingNationalNotes;
const run = (session: any, text: string, status: 'accepted' | 'partial' | 'rejected' = 'accepted') =>
  (session as any).reconcileAcceptedMoves(
    [{ id: 'war-1', text, status: 'pending' }],
    [{ actionId: 'war-1', action: text, status, summary: 'esito' }],
    [],
  );

describe('Guerra offensiva — atto firmato eseguito dal motore', () => {
  it('dichiara guerra, manda il reparto al confine con ordine d’attacco e apre il fronte all’arrivo', () => {
    const { session } = createGame();
    expect(mine(session).length).toBeGreaterThan(0);
    run(session, 'Dichiariamo guerra all’Austria.');
    const matrix = (session as any).diplomacy.matrix();
    expect(matrix.get(PID, AUT)).toBe('hostile');
    expect(matrix.get(AUT, PID)).toBe('hostile');
    const persisted = db.prepare('SELECT relationship FROM game_relationships WHERE game_id = ? AND from_polity_id = ? AND to_polity_id = ?')
      .get(session.id, PID, AUT) as any;
    expect(persisted?.relationship).toBe('hostile');
    for (const unit of mine(session)) {
      expect(unit.order).toBe('attack');
      expect(unit.regionId === R.d ? unit.movement : unit.movement?.targetRegionId).toBe(unit.regionId === R.d ? undefined : R.d);
    }
    expect(notes(session).some(note => note.includes('dichiara guerra'))).toBe(true);
    expect(notes(session).some(note => note.includes('attaccherà'))).toBe(true);

    // La marcia arriva in tempo di gioco, poi il fronte nasce dal contatto reale.
    for (let i = 0; i < 12 && mine(session).some(unit => unit.movement); i++) {
      (session as any).warFronts.advanceUnitMovements(30, '1940-0' + Math.min(9, i + 2) + '-01');
    }
    expect(mine(session).every(unit => unit.regionId === R.d && !unit.movement)).toBe(true);
    const sync = (session as any).warFronts.syncFronts();
    const front = sync.fronts.find((item: any) => [item.attackerPolityId, item.defenderPolityId].sort().join('|') === [AUT, PID].sort().join('|'));
    expect(front).toBeTruthy();
    expect(front.status).not.toBe('closed');
    expect(mine(session).every(unit => unit.frontId === front.id && unit.order === 'attack')).toBe(true);
    // Il periodo successivo combatte davvero: pressione del fronte e perdite.
    const before = mine(session).reduce((total, unit) => total + unit.personnel, 0);
    (session as any).warFronts.advanceFronts(30, '1940-12-01');
    const after = (session as any).operationalStoreFor().fronts().find((item: any) => item.id === front.id);
    expect(after.attackerPressure + after.defenderPressure).toBeGreaterThan(0);
    expect(mine(session).reduce((total, unit) => total + unit.personnel, 0)).toBeLessThan(before);
  });

  it('un esito narrativo «respinto» non annulla la dichiarazione firmata, e lo dice', () => {
    const { session } = createGame();
    run(session, 'Dichiariamo guerra all’Austria.', 'rejected');
    expect((session as any).diplomacy.matrix().get(PID, AUT)).toBe('hostile');
    expect(mine(session).every(unit => unit.order === 'attack')).toBe(true);
    expect(notes(session).some(note => note.includes('atto sovrano'))).toBe(true);
  });

  it('senza confine terrestre la guerra è dichiarata ma nessun reparto parte, con spiegazione', () => {
    const { session } = createGame();
    run(session, 'Dichiariamo guerra alla Grecia.');
    expect((session as any).diplomacy.matrix().get(PID, 'GRC')).toBe('hostile');
    expect(mine(session).every(unit => !unit.movement)).toBe(true);
    expect(notes(session).some(note => note.includes('non ha un confine terrestre'))).toBe(true);
  });

  it('un ordine negato o condizionale non cambia nulla', () => {
    const { session } = createGame();
    run(session, 'Nessun ordine offensivo verso l’Austria senza copertura del Tesoro.');
    expect((session as any).diplomacy.matrix().get(PID, AUT)).not.toBe('hostile');
    expect(mine(session).every(unit => !unit.movement)).toBe(true);
  });

  it('l’anteprima mostra lo stesso piano, e un atto che nomina un reparto muove solo quello', () => {
    const { session } = createGame();
    const first = mine(session).find(unit => mine(session).filter(other => other.name === unit.name).length === 1)!;
    const preview = (session as any).previewWarPlan(`Dichiariamo guerra all’Austria con la ${first.name}.`);
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({ recognized: true, border: true, blocker: null, staging: ['Verona'] });
    expect(preview[0].units.map((u: any) => u.name)).toEqual([first.name]);
    // L'anteprima non scrive nulla.
    expect((session as any).diplomacy.matrix().get(PID, AUT)).not.toBe('hostile');
    run(session, `Dichiariamo guerra all’Austria con la ${first.name}.`);
    const moved = mine(session).filter(unit => unit.order === 'attack');
    expect(moved.map(unit => unit.id)).toEqual([first.id]);
  });
});
