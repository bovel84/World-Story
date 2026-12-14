/**
 * C11 — Niente 1951-01-01 di default nelle partite fallite/legacy.
 *
 * Misura 2026-12-07: `66c34c5eb4c2`, `20ff53138745` e altre partite con il
 * profilo fallito mostravano `date: 1951-01-01` anche per mondi 1914/2000.
 * `initialize` persisteva la data solo dopo la stima del profilo; un
 * fallimento lasciava il default di schema. `reconstructFromDB` si fidava del
 * valore salvato.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE = path.join(os.tmpdir(), `world-story-bootstrap-date-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = FILE;

const WORLD_ID = 'date1914_world';
const REGION_ID = 'date1914-BIH';
/** Provider indisponibile: non fornisce alcuna stima verificabile. */
const failingProvider = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(_mechanic?: string, _system?: string, _prompt?: string): Promise<{ content: string }> { throw new Error('llm offline'); },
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
  const { openingIdentityMetadata } = await import('../src/scenario/world-naming');
  const metadata = openingIdentityMetadata({ presetId: 'millennium_dawn', asOf: '2000-01-01', schemaVersion: 1 });
  worldRepository.createWithRegions(
    { id: 'dawn-bootstrap', templateId: 'millennium_dawn', name: 'Millennium Dawn', startDate: '2000-01-01' },
    [
      { id: 'rome', name: 'Roma', owner: 'ITA', population: 57_000_000, gdp: 1146, militaryPower: 95, metadata, objects: [] },
      { id: 'ottawa', name: 'Ottawa', owner: 'CAN', population: 30_785_000, gdp: 744, militaryPower: 30, metadata,
        objects: [{ type: 'factory', level: 29 }] },
    ],
  );
  worldRepository.createWithRegions({ id: 'invalid-bootstrap', name: 'Fixture incoerente', startDate: '1914-06-28' }, [
    { id: 'broken', name: 'Regione incoerente', owner: 'AAA', population: 1_000_000, gdp: 5, militaryPower: -1,
      objects: [] },
  ]);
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
  it('con provider offline avvia dalla mappa alla data del mondo e dichiara il ripiego nel Dossier', async () => {
    const created = registry.createSession(WORLD_ID, '', REGION_ID, '#112233', undefined, true);
    await created.ready;
    expect(registry.getBootstrapStatus(created.gameId)).toEqual({ status: 'ready' });
    const row = db.prepare('SELECT "current_date" FROM games WHERE id = ?').get(created.gameId);
    expect(row.current_date).toBe('1914-06-28');
    const state = await callGet(`/games/${created.gameId}/national-state`);
    expect(state.status).toBe(200);
    expect(state.body.openingSnapshot).toMatchObject({ date: '1914-06-28', turn: 1 });
    expect(state.body.initialProfile).toMatchObject({
      polityId: 'BIH',
      provenance: { sections: { 'national-state': { source: 'fallback-deterministico' } } },
    });
    expect(state.body.initialProfile.provenance.source).not.toBe('llm-estimate');
    expect(state.body.initialProfileProvenance).toMatch(/deterministic/i);
    const { saveId } = created.session.save('Apertura senza provider');
    const saved = db.prepare('SELECT data FROM saves WHERE id = ?').get(saveId);
    expect(() => created.session.loadFromSave(JSON.parse(saved.data))).not.toThrow();
  });

  it('Millennium Dawn: un 401 non elimina il bilancio calibrato dell’Italia', async () => {
    const mock = vi.spyOn(failingProvider, 'generate').mockRejectedValue(new Error('HTTP 401 — Missing Authentication header'));
    try {
      const game = registry.createSession('dawn-bootstrap', '', 'rome', '#112233', undefined, true);
      await game.ready;
      expect(registry.getBootstrapStatus(game.gameId)?.status).toBe('ready');
      expect(game.session.getOpeningSnapshot()).toMatchObject({ date: '2000-01-01', account: {
        population: 62_825_532, money: 22.92, debt: 1249.14, monthlyBalance: 3.63,
      } });
      expect(game.session.getCountryInitialProfile()?.provenance.sections.economy.source).toBe('preset-calibrato');
    } finally { mock.mockRestore(); }
  });

  it('Millennium Dawn: una sezione nazionale vuota non blocca il Canada e non riduce le fabbriche authored', async () => {
    const sections: string[] = [];
    const mock = vi.spyOn(failingProvider, 'generate').mockImplementation(async (_mechanic, _system, prompt) => {
      let request;
      try { request = JSON.parse(prompt ?? '{}'); } catch { return { content: '' }; }
      sections.push(request.section);
      if (request.section === 'economy') {
        return { content: JSON.stringify({ economy: { ...request.fallback, debtRatioPct: 60 } }) };
      }
      return { content: JSON.stringify(request.section === 'national-state' ? {} : request.fallback ?? {}) };
    });
    try {
      const game = registry.createSession('dawn-bootstrap', '', 'ottawa', '#112233', undefined, true);
      await game.ready;
      expect(sections).toContain('national-state');
      expect(registry.getBootstrapStatus(game.gameId)?.status).toBe('ready');
      expect(game.session.getCountryInitialProfile()).toMatchObject({
        polityId: 'CAN', population: 30_785_000,
        mapBaseline: { factories: 29 }, infrastructure: { factories: 29 },
        provenance: { sections: { 'national-state': { source: 'fallback-deterministico' } } },
      });
    } finally { mock.mockRestore(); }
  });

  it('un profilo deterministico non validabile non viene scritto e la partita non risulta pronta', async () => {
    const created = registry.createSession('invalid-bootstrap', '', 'broken', '#112233', undefined, true);
    await expect(created.ready).rejects.toThrow(/profilo deterministico del motore non è valido/);
    expect(registry.getBootstrapStatus(created.gameId)?.status).toBe('failed');
    expect(registry.getSession(created.gameId)).toBeNull();
    expect(db.prepare('SELECT count(*) AS total FROM game_country_initial_profiles WHERE game_id = ?')
      .get(created.gameId).total).toBe(0);
    expect(db.prepare('SELECT "current_date" FROM games WHERE id = ?').get(created.gameId).current_date).toBe('1914-06-28');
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
