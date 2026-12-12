/**
 * C11 — Niente 1951-01-01 di default nelle partite fallite/legacy.
 *
 * Misura 2026-12-07: `66c34c5eb4c2`, `20ff53138745` e altre partite con il
 * profilo fallito mostravano `date: 1951-01-01` anche per mondi 1914/2000.
 * `initialize` persisteva la data solo dopo la stima del profilo; un
 * fallimento lasciava il default di schema. `reconstructFromDB` si fidava del
 * valore salvato.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE = path.join(os.tmpdir(), `world-story-bootstrap-date-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = FILE;

const WORLD_ID = 'date1914_world';
const REGION_ID = 'date1914-BIH';
/** Provider che fallisce il profilo: la partita resta creata, non inizializzata. */
const failingProvider = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { throw new Error('llm offline'); },
  async stream() { throw new Error('llm offline'); },
  clearCache() {},
};

let db: any;
let registry: any;
let GameSession: any;
let gameRepository: any;
let gamesRouter: any;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repositories = await import('../src/repositories');
  const { worldRepository } = await import('../src/repositories/world.repository');
  gameRepository = repositories.gameRepository;
  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Europa 1914', startDate: '1914-06-28' },
    [{ id: REGION_ID, name: 'Sarajevo', color: '#112233', owner: 'BIH', population: 6_000_000, gdp: 5, militaryPower: 10, objects: [], flag: 'BIH' }],
  );
  const registryModule = await import('../src/session-registry');
  registry = registryModule.initSessionRegistry(failingProvider as never);
  ({ GameSession } = await import('../src/game-session'));
  ({ gamesRouter } = await import('../src/routes/games.routes'));
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(FILE + suffix, { force: true });
});

/** Invoca un handler del router (stessa forma minima usata negli altri test di rotta). */
function callGet(url: string): Promise<any> {
  return new Promise<any>((resolve, reject) => {
    const pathPart = url.replace(/^\/games/, '');
    const req: any = { method: 'GET', url, params: {}, body: {}, get: () => undefined, query: {} };
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(payload: any) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    const layer = (gamesRouter as any).stack.find((entry: any) => entry.route && entry.route.methods.get
      && new RegExp('^' + entry.route.path.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/') + '$').test(pathPart));
    if (!layer) { reject(new Error('Route not found: ' + pathPart)); return; }
    const names = [...layer.route.path.matchAll(/:([^/]+)/g)].map((m: RegExpMatchArray) => m[1]);
    const groups = pathPart.match(new RegExp('^' + layer.route.path.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/') + '$'))!;
    names.forEach((name: string, index: number) => { req.params[name] = decodeURIComponent(groups[index + 1]); });
    layer.route.stack[0].handle(req, res, (error: any) => error ? reject(error) : reject(new Error('next() called')));
  });
}

describe('data di inizio nelle partite non inizializzate (C11)', () => {
  it('un bootstrap fallito persiste la data del mondo, non il sentinella 1951', async () => {
    const created = registry.createSession(WORLD_ID, '', REGION_ID, '#112233', undefined, true);
    await expect(created.ready).rejects.toThrow(/profilo iniziale/i);
    const row = db.prepare('SELECT "current_date" FROM games WHERE id = ?').get(created.gameId);
    expect(row.current_date).toBe('1914-06-28');
  });

  it('una riga legacy con il sentinella al primo turno usa la data del mondo', () => {
    const gameId = 'date1914_legacy';
    gameRepository.create({ id: gameId, worldId: WORLD_ID, currentTurn: 1, maxTurns: 100, status: 'playing' });
    expect(db.prepare('SELECT "current_date" FROM games WHERE id = ?').get(gameId).current_date).toBe('1951-01-01');
    const session = new GameSession(gameId, WORLD_ID, failingProvider as never);
    session.reconstructFromDB({ currentTurn: 1, currentDate: '1951-01-01', players: [{ id: 'p1', name: 'Bosnia', regionId: REGION_ID, color: '#112233', polityId: 'BIH' }] });
    expect(session.getCurrentDate()).toBe('1914-06-28');
  });

  it('la GET della partita non mostra il 1951 di schema per una riga legacy', async () => {
    gameRepository.create({ id: 'date1914_ready', worldId: WORLD_ID, currentTurn: 1, maxTurns: 100, status: 'playing' });
    gameRepository.setBootstrapState('date1914_ready', 'ready');
    gameRepository.addPlayer({ id: 'date-player', gameId: 'date1914_ready', name: 'Bosnia', regionId: REGION_ID, color: '#112233', polityId: 'BIH' });
    const game = await callGet('/games/date1914_ready');
    expect(game.status).toBe(200);
    expect(game.body.currentDate).toBe('1914-06-28');
  });

  it('una partita che ha davvero raggiunto il 1951 non viene riportata al 1914', () => {
    const gameId = 'date1914_advanced';
    gameRepository.create({ id: gameId, worldId: WORLD_ID, currentTurn: 12, maxTurns: 100, status: 'playing' });
    gameRepository.updateTurnAndDate(gameId, 12, '1951-01-01');
    const session = new GameSession(gameId, WORLD_ID, failingProvider as never);
    session.reconstructFromDB({ currentTurn: 12, currentDate: '1951-01-01', players: [{ id: 'p1', name: 'Bosnia', regionId: REGION_ID, color: '#112233', polityId: 'BIH' }] });
    expect(session.getCurrentDate()).toBe('1951-01-01');
  });
});
