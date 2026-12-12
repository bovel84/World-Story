/**
 * C7 — Le partite legacy/fallite ottengono le infrastrutture derivate.
 *
 * Misura 2026-12-07: `initialize` materializzava i porti e gli stabilimenti
 * della capacità nazionale, `reconstructFromDB` no. Le partite create prima
 * del fix (o fallite prima della materializzazione) avevano `account.ports`
 * 9/6/6 e zero oggetti: il Dossier diceva per sempre «ubicazione non
 * registrata» e non c'era nulla su cui operare.
 *
 * La riparazione è un passo **esplicito** del caricamento, dopo il seed e
 * prima del primo snapshot: nessuna lettura del magazzino scrive oggetti.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { derivedInfrastructureObjects, mergeDerivedObjects } from '../src/core/simulation/DerivedInfrastructure';

const FILE = path.join(os.tmpdir(), `world-story-derived-legacy-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = FILE;

const WORLD_ID = 'legacy-derived-world';
const GAME_ID = 'legacy-derived-game';
const REGION_ID = 'legacy-derived-BRA';

const provider = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { throw new Error('nessuna chiamata LLM in questo test'); },
  async stream() { throw new Error('nessuna chiamata LLM in questo test'); },
  clearCache() {},
};

let db: any;
let GameSession: any;
let session: any;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const { worldRepository } = await import('../src/repositories/world.repository');
  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Mondo legacy', startDate: '2000-01-01' },
    // Paese costiero senza oggetti sul preset: la capacità nazionale è nei
    // conti, non sulla mappa. È la condizione delle partite legacy.
    [{ id: REGION_ID, name: 'Brasilia', color: '#00aa00', owner: 'BRA', population: 170_000_000, gdp: 1_000, militaryPower: 30, objects: [], geojson: JSON.stringify({ properties: { surface_type: 'Coastal' } }) }],
  );
  db.prepare('INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, ?, 1, ?)')
    .run(GAME_ID, WORLD_ID, '2000-01-01');
  ({ GameSession } = await import('../src/game-session'));
  session = new GameSession(GAME_ID, WORLD_ID, provider as never);
  session.reconstructFromDB({
    currentTurn: 1,
    currentDate: '2000-01-01',
    players: [{ id: 'p1', name: 'Brasile', regionId: REGION_ID, color: '#00aa00', polityId: 'BRA' }],
  });
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(FILE + suffix, { force: true });
});

const types = (regions: Map<string, any>): string[] =>
  [...regions.values()].flatMap(region => (region.objects ?? []).map((object: any) => String(object.type)));

describe('C7 — reconstructFromDB materializza le infrastrutture derivate', () => {
  it('una partita legacy con porti nei conti riceve gli oggetti di mappa', () => {
    const account = session.getNationalAccounts().BRA;
    expect(account.ports).toBeGreaterThan(0);
    const derived = [...session.regions.values()]
      .flatMap((region: any) => region.objects ?? [])
      .filter((object: any) => object.metadata?.derivedFrom === 'national_capacity');
    expect(derived.some((object: any) => object.type === 'port')).toBe(true);
  });

  it('la riparazione è idempotente: un secondo caricamento non duplica gli oggetti', () => {
    const before = types(session.regions).sort();
    session.reconstructFromDB({
      currentTurn: 1,
      currentDate: '2000-01-01',
      players: [{ id: 'p1', name: 'Brasile', regionId: REGION_ID, color: '#00aa00', polityId: 'BRA' }],
    });
    expect(types(session.regions).sort()).toEqual(before);
  });

  it('se la capacità del conto cresce l’aggiornamento riusa l’id e porta il livello totale', () => {
    // Una materializzazione più vecchia ha rappresentato 1 porto; il conto ne
    // dichiara 3. L'oggetto derivato ha un id stabile per regione/tipo: va
    // aggiornato al livello totale (1 già rappresentato + 2 nuovi), mai
    // duplicato con lo stesso `derived-port-<regione>`.
    const region = {
      id: 'growth-BRA', name: 'Brasilia', owner: 'BRA', coastal: true, population: 10,
      objects: [{ id: 'derived-port-growth-BRA', type: 'port', owner: 'BRA', level: 1,
        metadata: { status: 'operational', derivedFrom: 'national_capacity' } }],
    };
    const additions = derivedInfrastructureObjects([region], 'BRA', { ports: 3, factories: 0 });
    const ports = ((additions.get('growth-BRA') ?? []) as Array<{ id: string; type: string; level: number }>)
      .filter(object => object.type === 'port');
    expect(ports).toHaveLength(1);
    expect(ports[0].id).toBe('derived-port-growth-BRA');
    expect(ports[0].level).toBe(3);
    // L'applicazione dell'aggiornamento sostituisce l'oggetto con lo stesso id
    // nella regione: un solo `derived-port-<regione>`, livello totale.
    const merged = mergeDerivedObjects(region.objects, ports);
    expect(merged.filter((object) => (object as any).id === 'derived-port-growth-BRA')).toHaveLength(1);
    expect((merged.find((object) => (object as any).id === 'derived-port-growth-BRA') as any).level).toBe(3);
  });
});
