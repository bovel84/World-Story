/**
 * World Story — ricevute degli ordini di forza
 * ============================================
 * Ogni operazione Forze eseguita (dalla chat del Ministro della Guerra, da un
 * atto firmato o dai pulsanti di Forze) lascia una ricevuta consultabile: il
 * diff PRIMA→DOPO letto dal motore, il costo davvero addebitato e la durata.
 * La cronaca riporta solo ricevute di operazioni avvenute.
 */
import crypto from 'crypto';
import db from '../database';

export type ForceReceiptSource = 'chat' | 'atto' | 'forze';
export type ForceReceiptStatus = 'eseguito' | 'in_corso' | 'parziale' | 'respinto';

export interface ForceReceiptRow {
  label: string;
  before: number;
  after: number;
  unit: string;
}

export interface ForceReceipt {
  id: string;
  gameDate: string;
  turn: number;
  source: ForceReceiptSource;
  status: ForceReceiptStatus;
  title: string;
  summary: string;
  rows: ForceReceiptRow[];
  costMld: number;
  timing: string;
  chronicledTurn: number | null;
  createdAt: string;
}

interface Row {
  id: string; game_id: string; game_date: string; turn: number; source: string; status: string;
  title: string; summary: string; rows_json: string; cost_mld: number; timing: string;
  chronicled_turn: number | null; created_at: string;
}

const toReceipt = (row: Row): ForceReceipt => {
  let rows: ForceReceiptRow[] = [];
  try { rows = JSON.parse(row.rows_json || '[]'); } catch { rows = []; }
  return {
    id: row.id,
    gameDate: row.game_date,
    turn: row.turn,
    source: row.source as ForceReceiptSource,
    status: row.status as ForceReceiptStatus,
    title: row.title,
    summary: row.summary,
    rows,
    costMld: Number(row.cost_mld) || 0,
    timing: row.timing || '',
    chronicledTurn: row.chronicled_turn,
    createdAt: row.created_at,
  };
};

export const forceReceiptRepository = {
  add(gameId: string, input: Omit<ForceReceipt, 'id' | 'createdAt' | 'chronicledTurn'>): ForceReceipt {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO game_force_receipts
        (id, game_id, game_date, turn, source, status, title, summary, rows_json, cost_mld, timing, chronicled_turn, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
      id, gameId, input.gameDate, input.turn, input.source, input.status, input.title, input.summary,
      JSON.stringify(input.rows ?? []), Number(input.costMld) || 0, input.timing || '', createdAt,
    );
    return { ...input, id, createdAt, chronicledTurn: null };
  },

  list(gameId: string, limit = 50): ForceReceipt[] {
    const rows = db.prepare(
      'SELECT * FROM game_force_receipts WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).all(gameId, Math.max(1, Math.min(500, limit))) as Row[];
    return rows.map(toReceipt);
  },

  /** Ricevute di operazioni AVVENUTE non ancora riportate in cronaca. */
  unchronicled(gameId: string): ForceReceipt[] {
    const rows = db.prepare(
      "SELECT * FROM game_force_receipts WHERE game_id = ? AND chronicled_turn IS NULL AND status NOT IN ('respinto') ORDER BY created_at ASC, rowid ASC",
    ).all(gameId) as Row[];
    return rows.map(toReceipt);
  },

  markChronicled(gameId: string, ids: string[], turn: number): void {
    if (ids.length === 0) return;
    const update = db.prepare('UPDATE game_force_receipts SET chronicled_turn = ? WHERE game_id = ? AND id = ?');
    for (const id of ids) update.run(turn, gameId, id);
  },
};
