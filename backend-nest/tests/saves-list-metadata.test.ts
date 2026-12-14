/**
 * GET /api/saves — metadati di contenuto per «Continua partita».
 *
 * La nazione e lo scenario vengono dalla partita persistita, non dal nome
 * scelto dall'utente; l'autosave è visibile ma resta riservato (non
 * cancellabile). Il timestamp di creazione del mondo non sporca lo scenario.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-saves-list-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let savesRouter: any;

function callList() {
  const layer = savesRouter.stack.find((item: any) => item.route?.path === '/' && item.route.methods.get);
  if (!layer) throw new Error('route missing: GET /');
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  layer.route.stack[0].handle({ method: 'GET', params: {}, query: {}, headers: {} }, res);
  if (res.body === undefined) throw new Error('route did not respond');
  return res;
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  savesRouter = (await import('../src/routes/saves.routes')).savesRouter;

  db.prepare('INSERT INTO worlds(id, name, start_date) VALUES(?,?,?)')
    .run('w1', 'Millennium Dawn — 2000 - 12/14/2026', '2000-01-01');
  db.prepare('INSERT INTO games(id, world_id, current_turn, current_date) VALUES(?,?,?,?)')
    .run('g1', 'w1', 3, '2000-03-01');
  db.prepare('INSERT INTO players(id, game_id, name, region_id) VALUES(?,?,?,?)')
    .run('p1', 'g1', 'Repubblica Italiana', 'r1');
  db.prepare('INSERT INTO saves(id, game_id, name, current_turn, current_date, data, content_hash, saved_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('s-auto', 'g1', '__autosave__', 3, '2000-03-01', '{}', 'h1', '2026-12-14T22:00:00.000Z');
  db.prepare('INSERT INTO saves(id, game_id, name, current_turn, current_date, data, content_hash, saved_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('s-user', 'g1', 'Partita 07/10/2026', 1, '2000-01-01', '{}', 'h2', '2026-10-07T13:56:00.000Z');
  db.prepare('INSERT INTO saves(id, game_id, name, current_turn, current_date, data, content_hash, saved_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('s-rewind', 'g1', '__rewind__', 2, '2000-02-01', '{}', 'h3', '2026-12-14T21:59:00.000Z');
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* tmp */ }
});

describe('GET /api/saves — identità e autosave', () => {
  it('espone nazione, scenario senza timestamp e tipo di salvataggio', () => {
    const response = callList();
    const saves = response.body.saves as any[];
    const auto = saves.find(save => save.id === 's-auto');
    const user = saves.find(save => save.id === 's-user');
    const rewind = saves.find(save => save.id === 's-rewind');

    expect(auto).toMatchObject({
      nation: 'Repubblica Italiana',
      scenario: 'Millennium Dawn — 2000',
      kind: 'autosave',
      current_turn: 3,
      current_date: '2000-03-01',
    });
    expect(user).toMatchObject({ nation: 'Repubblica Italiana', kind: 'user', current_turn: 1 });
    expect(rewind).toMatchObject({ kind: 'user', nation: 'Repubblica Italiana' });
  });
});
