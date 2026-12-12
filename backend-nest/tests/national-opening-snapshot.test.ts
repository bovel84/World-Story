/**
 * Task 2 — La baseline verificata del Dossier.
 *
 * La lettura `/national-state` deve esporre `openingSnapshot`: la riga esatta
 * di `national_account_history` scritta dal bootstrap al giorno Mondo, turno 1.
 * È la sola fotografia «prima del gioco»; il `CountryInitialProfile` resta la
 * stima grezza e non può sostituirla. Nessun salvataggio legacy riceve una
 * riga retroattiva, e la GET non scrive nulla.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'national-opening-'));
const TEST_DB = path.join(DIRECTORY, 'test.sqlite');
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'italia2000_fixture';
const REGION_ID = `${WORLD_ID}_ITA`;
const START_DATE = '2000-01-01';
/** Popolazione reale del conto aggregato (province della mappa). */
const MAP_POPULATION = 62_825_532;
/** Popolazione del profilo grezzo: la stima che il Dossier non deve spacciare
 * per «inizio» quando esiste la riga del bootstrap. */
const PROFILE_POPULATION = 56_950_000;

let db: any;
let gamesRouter: any;
let registry: any;

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(_mechanic: string, _system: string, prompt: string) {
    if (typeof prompt !== 'string' || !prompt.includes('"fallback"')) return { content: '{}' };
    const { section, fallback } = JSON.parse(prompt) as { section: string; fallback: any };
    if (section === 'national-state') {
      return { content: JSON.stringify({ ...fallback, population: PROFILE_POPULATION }) };
    }
    if (section === 'economy') {
      return { content: JSON.stringify({ economy: { ...fallback, debtRatioPct: 30 } }) };
    }
    return { content: JSON.stringify(fallback) };
  },
  async stream(_mechanic: string, _system: string, prompt: string, onToken: any) {
    const result = await this.generate(_mechanic, _system, prompt);
    onToken(result.content.length);
    return result;
  },
  clearCache() {},
};

/** Chiama la route reale senza aprire una porta: stessi handler, stesso body. */
function callRoute(method: string, url: string, body?: any) {
  return new Promise<any>((resolve, reject) => {
    const pathPart = (url.replace(/^\/games/, '') || '/');
    const [, queryPart] = url.split('?');
    const req: any = {
      method, url, params: {}, body: body || {},
      get: () => undefined,
      query: Object.fromEntries(new URLSearchParams(queryPart || '')),
    };
    const res: any = {
      statusCode: 200,
      body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(payload: any) { this.body = payload; resolve({ status: this.statusCode, body: payload }); return this; },
    };
    const stack = (gamesRouter as any).stack.filter((layer: any) =>
      layer.route && layer.route.methods[method.toLowerCase()]
    );
    for (const layer of stack) {
      const routePath: string = layer.route.path;
      const names = [...routePath.matchAll(/:([^/]+)/g)].map(m => m[1]);
      const pattern = new RegExp('^' + routePath.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/') + '$');
      const groups = pathPart.match(pattern);
      if (!groups) continue;
      names.forEach((name, index) => { req.params[name] = decodeURIComponent(groups[index + 1]); });
      layer.route.stack[0].handle(req, res, (err: any) => err ? reject(err) : reject(new Error('next() called')));
      return;
    }
    reject(new Error(`Route not found: ${method} ${pathPart}`));
  });
}

async function awaitBootstrap(gameId: string): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const response = await callRoute('GET', `/games/${gameId}/bootstrap-status`);
    if (response.status === 200 && response.body.status !== 'initializing') return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`bootstrap non concluso per ${gameId}`);
}

const rowsFor = (gameId: string) => db.prepare(`
  SELECT game_date, turn, account FROM national_account_history
  WHERE game_id = ? ORDER BY game_date
`).all(gameId) as Array<{ game_date: string; turn: number; account: string }>;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const { worldRepository } = await import('../src/repositories/world.repository');
  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Italia 2000 (fixture)', description: '', startDate: START_DATE, basePrompt: 'Lore', historicalAccuracy: 0.8 },
    [{ id: REGION_ID, name: 'Italia', color: '#009246', owner: 'ITA', population: MAP_POPULATION, gdp: 1146, militaryPower: 400, flag: 'ITA' }],
  );
  const registryModule = await import('../src/session-registry');
  registry = registryModule.initSessionRegistry(provider as never);
  const routes = await import('../src/routes/games.routes');
  gamesRouter = routes.gamesRouter;
});

afterAll(() => {
  try {
    db?.close();
  } catch { /* tmp */ }
  fs.rmSync(DIRECTORY, { recursive: true, force: true });
});

async function newGame(label: string): Promise<string> {
  const created = await callRoute('POST', '/games', {
    world_id: WORLD_ID, player_name: label, player_region_id: REGION_ID,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const gameId = created.body.game_id || created.body.game?.id || created.body.id;
  expect(gameId).toBeTruthy();
  await awaitBootstrap(gameId);
  return gameId;
}

describe('GET /games/:id/national-state — openingSnapshot', () => {
  it('espone la riga persistita del bootstrap, non il profilo grezzo', async () => {
    const gameId = await newGame('Baseline');
    const rows = rowsFor(gameId);
    expect(rows.length).toBeGreaterThan(0);
    const openingRow = rows.find(row => row.game_date === START_DATE && Number(row.turn) === 1);
    expect(openingRow, 'il bootstrap deve registrare il giorno Mondo al turno 1').toBeTruthy();
    const persisted = JSON.parse(openingRow!.account);

    const read = await callRoute('GET', `/games/${gameId}/national-state`);
    expect(read.status).toBe(200);
    const opening = read.body.openingSnapshot;
    expect(opening).toBeTruthy();
    expect(opening.date).toBe(START_DATE);
    expect(opening.turn).toBe(1);
    // Stessa fotografia del DB: conto, cassa, debito, scorte e saldo.
    expect(opening.account.population).toBe(persisted.population);
    expect(opening.account.money).toBe(persisted.money);
    expect(opening.account.debt).toBe(persisted.debt);
    expect(opening.account.monthlyBalance).toBe(persisted.monthlyBalance);
    expect(opening.account.stock).toEqual(persisted.stock);
    expect(opening.account.population).toBe(MAP_POPULATION);
    // Il profilo grezzo resta un'altra cosa: nessuna mescolanza di campi.
    expect(read.body.initialProfile.population).toBe(PROFILE_POPULATION);
  });

  it('la GET è una lettura: non crea né riscrive righe di storico', async () => {
    const gameId = await newGame('Sola lettura');
    const before = rowsFor(gameId);
    const read = await callRoute('GET', `/games/${gameId}/national-state`);
    expect(read.status).toBe(200);
    const after = rowsFor(gameId);
    expect(after).toEqual(before);
  });

  it('un salvataggio legacy senza riga di partenza resta senza baseline verificata', async () => {
    const gameId = await newGame('Legacy');
    // Un salvataggio precedente a questa funzione non ha la riga del bootstrap.
    db.prepare('DELETE FROM national_account_history WHERE game_id = ?').run(gameId);
    // Uno storico troncato che inizia al turno 2 non viene promosso a «inizio».
    db.prepare(`INSERT INTO national_account_history
      (game_id, branch_id, game_date, turn, polity_id, account, recorded_at)
      VALUES (?, (SELECT head_branch_id FROM games WHERE id = ?), '2000-02-01', 2, 'ITA', ?, ?)`)
      .run(gameId, gameId, JSON.stringify({ population: 1, monthlyBalance: 1 }), new Date().toISOString());

    const read = await callRoute('GET', `/games/${gameId}/national-state`);
    expect(read.status).toBe(200);
    expect(read.body.initialProfile.population).toBe(PROFILE_POPULATION);
    expect(read.body.openingSnapshot).toBeNull();
    // La lettura non retro-cattura il turno 2 come apertura.
    expect(rowsFor(gameId).filter(row => Number(row.turn) === 1)).toHaveLength(0);
  });

  it('una partita strict non pubblica un’apertura costruita da conti legacy', async () => {
    const gameId = await newGame('Strict');
    // La riga del bootstrap esiste, ma in strict cassa e debito non vengono dal
    // magazzino materiale: pubblicarla come «inizio verificato» mescolerebbe
    // una popolazione reale con una tesoreria che non è quella del motore
    // strict. Il Dossier strict resta sulla stima dichiarata.
    expect(rowsFor(gameId).some(row => row.game_date === START_DATE && Number(row.turn) === 1)).toBe(true);
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(gameId);

    const read = await callRoute('GET', `/games/${gameId}/national-state`);
    expect(read.status).toBe(200);
    expect(read.body.openingSnapshot).toBeNull();
  });
});
