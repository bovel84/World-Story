/**
 * Migrazione di `turn_results` su un database **pre-data**.
 *
 * `date` e `timeline_events` sono arrivate dopo la nascita della tabella: un
 * database reale può quindi avere `turn_results` senza quelle colonne. La
 * migrazione deve prima aggiungerle e **solo dopo** creare l'indice
 * `idx_turn_results_game_date` — un `CREATE INDEX` su `date` eseguito prima
 * dell'`ALTER TABLE` fa fallire l'avvio con `no such column: date`.
 *
 * Qui si ricostruisce un SQLite isolato nel formato storico (nessuna colonna
 * `date`, nessun `timeline_events`), con una riga già scritta, e si verifica:
 *  - l'avvio non lancia;
 *  - entrambe le colonne esistono e i dati pregressi sono conservati;
 *  - l'indice esiste, copre `(game_id, date)` e la rilettura lo può usare;
 *  - la migrazione è ripetibile (idempotente) su un secondo avvio.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-turn-results-date-'));
const legacyDb = path.join(workDir, 'legacy-pre-date.db');
const previousDbPath = process.env.OPEN_PAX_DB_PATH;

/** Schema storico della cronaca: **senza** `date` né `timeline_events`. */
function createPreDateDatabase(file: string): void {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE turn_results (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      narration TEXT,
      country_response TEXT,
      events TEXT DEFAULT '[]'
    );
  `);
  db.exec(`INSERT INTO turn_results (id, game_id, turn, narration, country_response, events)
    VALUES ('tr-legacy', 'g-legacy', 4, 'Cronaca pregressa', '', '["Un evento"]')`);
  db.close();
}

function readColumns(file: string): Array<{ name: string }> {
  const db = new Database(file, { readonly: true });
  try {
    return db.pragma('table_info(turn_results)') as Array<{ name: string }>;
  } finally {
    db.close();
  }
}

function readIndexColumns(file: string): string[] {
  const db = new Database(file, { readonly: true });
  try {
    const found = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_turn_results_game_date'",
    ).get() as { name: string } | undefined;
    if (!found) return [];
    return (db.pragma('index_info(idx_turn_results_game_date)') as Array<{ name: string }>)
      .map(column => column.name);
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  createPreDateDatabase(legacyDb);
  process.env.OPEN_PAX_DB_PATH = legacyDb;
});

afterAll(() => {
  if (previousDbPath === undefined) delete process.env.OPEN_PAX_DB_PATH;
  else process.env.OPEN_PAX_DB_PATH = previousDbPath;
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('migrazione turn_results su un database pre-data', () => {
  it('aggiunge le colonne prima di creare l’indice e conserva la cronaca pregressa', async () => {
    const database = await import('../src/database');
    // Il difetto vero: `no such column: date` durante l'avvio.
    expect(() => database.initDatabase()).not.toThrow();

    const columns = readColumns(legacyDb).map(column => column.name);
    expect(columns).toContain('date');
    expect(columns).toContain('timeline_events');

    // L'indice esiste e copre davvero la coppia usata dalla rilettura B2.
    expect(readIndexColumns(legacyDb)).toEqual(['game_id', 'date']);

    // Nessun dato perso: la riga storica è ancora lì, con le nuove colonne vuote.
    const db = database.default;
    const row = db.prepare('SELECT id, game_id, turn, narration, events, date, timeline_events FROM turn_results WHERE id = ?')
      .get('tr-legacy') as any;
    expect(row).toMatchObject({
      id: 'tr-legacy', game_id: 'g-legacy', turn: 4, narration: 'Cronaca pregressa', events: '["Un evento"]',
    });
    expect(row.date).toBeNull();
    expect(row.timeline_events).toBe('[]');

    // Il piano della query di rilettura può usare l'indice (nessun full scan
    // dichiarato su `turn_results` per il filtro partita+periodo).
    const plan = db.prepare(
      'EXPLAIN QUERY PLAN SELECT turn, rowid, timeline_events FROM turn_results WHERE game_id = ? AND json_valid(timeline_events) AND date >= ? AND date <= ?',
    ).all('g-legacy', '1950-01-01', '1960-01-01') as Array<{ detail: string }>;
    expect(plan.map(step => step.detail).join(' | ')).toContain('idx_turn_results_game_date');
  });

  it('è ripetibile su un database già migrato', async () => {
    const database = await import('../src/database');
    expect(() => database.initDatabase()).not.toThrow();
    expect(readIndexColumns(legacyDb)).toEqual(['game_id', 'date']);
    const db = database.default;
    expect((db.prepare('SELECT COUNT(*) AS n FROM turn_results').get() as any).n).toBe(1);
  });
});
