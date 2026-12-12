/**
 * World Story — National Account History Repository
 * ================================================
 *
 * Serie storica dei conti nazionali (`WorldStateEngine.accounts`) registrata
 * a ogni tick del mondo. È la sola fonte delle tendenze mostrate nel Dossier
 * Nazione: il client non interpola né inventa punti mancanti.
 *
 * Una riga per (partita, ramo, data di gioco, polity). La chiave primaria
 * deduplica i tick ripetuti sulla stessa data; la potatura conserva solo le
 * date più recenti, così la tabella non cresce senza limite.
 *
 * `Bootstrap` scrive la fotografia **prima del gioco** alla data Mondo, turno 1,
 * con una cattura esplicita (`captureOpening`). Quel punto è la baseline
 * verificata del Dossier e ha due protezioni che le altre date non hanno: un
 * tick successivo sullo stesso giorno non lo riscrive (mai catturare
 * retroattivamente il turno 2 o una spesa dello stesso giorno) e la potatura
 * non lo elimina. Fuori dal bootstrap nessuna scrittura normale può creare o
 * sostituire quel turno 1 — nemmeno su un ramo figlio ripristinato.
 */

import db from '../database';

/** Numero di date storiche conservate per ciascuna polity. */
const MAX_POINTS = 60;
/** Limite di risalita tra rami: un ciclo di `parent_branch_id` si arresta qui. */
const MAX_OPENING_HOPS = 64;

export interface AccountHistoryPoint {
  date: string;
  turn: number;
  account: Record<string, unknown>;
}

export interface AppendOptions {
  /**
   * Data Mondo di partenza. Se la riga che si sta scrivendo è quella data, la
   * fotografia del turno 1 già presente non viene sostituita e la potatura non
   * la elimina. Assente = comportamento storico (dedup per data).
   */
  openingDate?: string | null;
  /**
   * Autorizzazione esplicita a **catturare** la fotografia del giorno di
   * partenza. La concede solo il bootstrap iniziale della partita
   * (`SessionBootstrapService.initialize`): un tick, una spesa dello stesso
   * giorno o un ramo ripristinato non possono crearla. Senza, la scrittura
   * normale non crea né sostituisce una riga turno 1 alla data Mondo.
   */
  captureOpening?: boolean;
}

interface AccountHistoryRow {
  game_date: string;
  turn: number;
  account: string;
}

function parsePoint(row: AccountHistoryRow): AccountHistoryPoint | null {
  try {
    return {
      date: row.game_date,
      turn: Number(row.turn),
      account: JSON.parse(row.account) as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

export const nationalAccountRepository = {
  /** Registra (o sostituisce) il punto del giorno per la polity indicata. */
  append: (
    gameId: string,
    branchId: string,
    polityId: string,
    turn: number,
    date: string,
    account: Record<string, unknown>,
    options: AppendOptions = {},
  ): void => {
    const openingDate = options.openingDate ?? null;
    // Il giorno di partenza è la fotografia scattata dal bootstrap, prima che
    // il gioco cominci. Solo il bootstrap può catturarla: un tick successivo,
    // una spesa dello stesso giorno o un ramo figlio ripristinato non devono
    // poter creare una riga turno 1 con i conti già spesi (sarebbe un finto
    // «inizio» che vince sull'apertura vera dell'antenato).
    if (openingDate !== null && date === openingDate) {
      const existing = db.prepare(`
        SELECT turn FROM national_account_history
        WHERE game_id = ? AND branch_id = ? AND game_date = ? AND polity_id = ?
      `).get(gameId, branchId, date, polityId) as { turn?: number } | undefined;
      const hasOpening = existing !== undefined && Number(existing.turn) === 1;
      if (options.captureOpening === true) {
        // Cattura una sola volta: una riga turno 1 già valida resta quella.
        if (hasOpening) return;
      } else if (turn === 1 || hasOpening) {
        // Scrittura normale: mai coniare un turno 1 alla data Mondo e mai
        // rimpiazzare l'apertura esistente con un punto dello stesso giorno.
        // Un salvataggio legacy senza apertura non ne riceve una retroattiva.
        return;
      }
    }
    db.prepare(`
      INSERT INTO national_account_history
        (game_id, branch_id, game_date, turn, polity_id, account, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, branch_id, game_date, polity_id)
      DO UPDATE SET turn = excluded.turn, account = excluded.account, recorded_at = excluded.recorded_at
    `).run(gameId, branchId, date, turn, polityId, JSON.stringify(account), new Date().toISOString());
    // Potatura: mantiene solo le date più recenti per questa polity. La
    // fotografia del giorno di partenza è esente: senza, un salvataggio lungo
    // perderebbe la sola baseline verificata che possiede.
    const protectedDate = openingDate;
    db.prepare(`
      DELETE FROM national_account_history
      WHERE game_id = ? AND branch_id = ? AND polity_id = ?
        AND game_date NOT IN (
          SELECT game_date FROM national_account_history
          WHERE game_id = ? AND branch_id = ? AND polity_id = ?
          ORDER BY game_date DESC LIMIT ?
        )
        ${protectedDate === null ? '' : 'AND game_date <> ?'}
    `).run(...(protectedDate === null
      ? [gameId, branchId, polityId, gameId, branchId, polityId, MAX_POINTS]
      : [gameId, branchId, polityId, gameId, branchId, polityId, MAX_POINTS, protectedDate]));
  },

  /** Punti in ordine cronologico (dal più vecchio al più recente). */
  list: (gameId: string, branchId: string, polityId: string, limit = MAX_POINTS): AccountHistoryPoint[] => {
    const rows = db.prepare(`
      SELECT game_date, turn, account FROM national_account_history
      WHERE game_id = ? AND branch_id = ? AND polity_id = ?
      ORDER BY game_date DESC
      LIMIT ?
    `).all(gameId, branchId, polityId, Math.max(2, Math.min(limit, MAX_POINTS))) as AccountHistoryRow[];
    return rows.reverse().flatMap((row) => {
      const point = parsePoint(row);
      return point ? [point] : [];
    });
  },

  /**
   * La fotografia del giorno di partenza: **solo** turno 1 alla data Mondo,
   * cercata sul ramo e poi sui suoi antenati (mai sui fratelli). Un ramo nato
   * da un checkpoint non ha una propria apertura: la eredita dal ramo da cui è
   * stato preso. Il set dei visitati e `MAX_OPENING_HOPS` arrestano un ciclo di
   * `parent_branch_id`; una riga del turno 2 alla stessa data non è un'apertura
   * e non viene promossa.
   *
   * La risalita resta locale di proposito: `gameRepository.previousBriefing`
   * percorre gli stessi rami ma con un'altra chiave (`turn < N`, non
   * `game_date = inizio AND turn = 1`). Condividere il traversal in questa
   * slice cambierebbe la semantica del briefing senza una richiesta: il
   * confine bounded qui è una scelta, non una duplicazione da estrarre.
   */
  findOpening: (
    gameId: string,
    branchId: string,
    polityId: string,
    startDate: string,
  ): AccountHistoryPoint | null => {
    if (!startDate) return null;
    const visited = new Set<string>();
    let current: string | null = branchId;
    while (current && !visited.has(current) && visited.size < MAX_OPENING_HOPS) {
      visited.add(current);
      const row = db.prepare(`
        SELECT game_date, turn, account FROM national_account_history
        WHERE game_id = ? AND branch_id = ? AND polity_id = ?
          AND game_date = ? AND turn = 1
        LIMIT 1
      `).get(gameId, current, polityId, startDate) as AccountHistoryRow | undefined;
      const opening = row ? parsePoint(row) : null;
      if (opening) return opening;
      const parent = db.prepare('SELECT parent_branch_id FROM game_branches WHERE id = ? AND game_id = ?')
        .get(current, gameId) as { parent_branch_id?: string | null } | undefined;
      current = parent?.parent_branch_id ?? null;
    }
    return null;
  },
};

export default nationalAccountRepository;
