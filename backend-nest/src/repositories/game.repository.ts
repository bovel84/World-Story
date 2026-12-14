/**
 * World Story — Game Repository
 * ==========================
 */

import db from '../database';
import { sanitizeHistoricalBaseline, type PolityHistoricalBaseline } from '../core/government/HistoricalBaseline';
import { isUsableNationSituation, type NationSituationRecord } from '../core/government/NationSituation';
import type { PaxBriefingMemory } from '../core/government/PaxBriefing';
import { worldRepository } from './world.repository';
import { ministerMemoryRepository } from './minister-memory.repository';
import { jevMemoryRepository } from './jev-memory.repository';
import { semanticStateHash } from '../domain/semantic-hash';
import { sanitizeEventRegionIds } from '../domain/event-regions';
import { randomUUID } from 'node:crypto';
import {
  pressureDeadline, pressureDurationDays,
  type Pressure, type PressureEffect, type PressureKind, type PressureOption,
} from '../core/simulation/PeacetimePressures';
import type { CrisisDimension, CrisisLevel, EndingKind } from '../core/simulation/NationCrisis';

/** Data di gioco canonica (`YYYY-MM-DD`) oppure `null` se non confrontabile. */
function isoGameDate(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/**
 * MG02 µ5 — La dichiarazione d'opera letta dal database.
 *
 * Difensivo di proposito: una dichiarazione malformata non deve far fallire la
 * ricostruzione della coda. Si scarta e l'ordine torna in prosa — la stessa
 * cosa di un ordine che non l'ha mai dichiarata. Il campo è `unknown` perché
 * questo repository non conosce il tipo del gioco: lo valida chi lo usa.
 */
function safeParseWorkOrder(raw: string): unknown | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const value = parsed as Record<string, unknown>;
    if (typeof value.workId !== 'string' || typeof value.payerActorId !== 'string'
      || typeof value.materialActorId !== 'string' || typeof value.funded !== 'boolean') {
      return undefined;
    }
    return value;
  } catch {
    return undefined;
  }
}

/**
 * WS-CONSULENTE-PAX — il riassunto del briefing letto dal database.
 *
 * Difensivo di proposito: una riga corrotta (JSON invalido, forma sbagliata)
 * vale come riga assente — il turno riparte senza memoria invece di rompere
 * la lettura. Le situazioni si validano una per una: un elemento malformato si
 * scarta, gli altri restano (la memoria è continuità, non verità di gioco).
 */
function parseAdvisorBriefing(raw: string): PaxBriefingMemory | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.date !== 'string' || typeof value.turn !== 'number' || !Array.isArray(value.situations)) return null;
    const situations = value.situations.flatMap((entry): PaxBriefingMemory['situations'] => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const situation = entry as Record<string, unknown>;
      if (typeof situation.title !== 'string' || typeof situation.description !== 'string') return [];
      const optionTitles = Array.isArray(situation.optionTitles)
        ? situation.optionTitles.filter((title): title is string => typeof title === 'string')
        : [];
      return [{ title: situation.title, description: situation.description, optionTitles }];
    });
    return { date: value.date, turn: value.turn, situations };
  } catch {
    return null;
  }
}

/**
 * WS-CONSULENTE-PAX §5.4 — la riga del briefing precedente lungo la catena dei
 * rami: il ramo stesso, poi il genitore, poi il nonno, fino alla radice.
 *
 * Il primo ramo con un turno < `beforeTurn` vince, e da lì non si scende: un
 * ramo figlio prosegue le situazioni da cui è nato. Un ramo fratello (o
 * comunque non antenato) non è nella catena e resta invisibile, come il resto
 * dello stato di gioco: nessun ripiego sul gioco intero. Un ramo sconosciuto
 * (nessuna riga in `game_branches`) vale solo per sé; il set dei visitati
 * arresta un eventuale ciclo di `parent_branch_id`.
 *
 * Una riga che non si interpreta non ferma la risalita: si cerca il turno
 * valido più recente del ramo, e solo se non ce n'è si passa al genitore. Un
 * payload corrotto sul fork non deve nascondere il briefing da cui è nato.
 */
function previousBriefing(gameId: string, branchId: string, beforeTurn: number): PaxBriefingMemory | null {
  const visited = new Set<string>();
  let current: string | null = branchId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const rows = db.prepare(`SELECT payload FROM game_advisor_briefings
      WHERE game_id = ? AND branch_id = ? AND turn < ?
      ORDER BY turn DESC, updated_at DESC`).all(gameId, current, beforeTurn) as Array<{ payload: string }>;
    for (const row of rows) {
      const memory = parseAdvisorBriefing(row.payload);
      if (memory) return memory;
    }
    const parent = db.prepare('SELECT parent_branch_id FROM game_branches WHERE id = ? AND game_id = ?')
      .get(current, gameId) as { parent_branch_id?: string | null } | undefined;
    current = parent?.parent_branch_id ?? null;
  }
  return null;
}

function bumpQueueVersion(gameId: string): void {
  db.prepare('UPDATE games SET queue_version = queue_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(gameId);
}

export class ActionSignatureConflictError extends Error {
  constructor() { super('Stessa chiave di firma con payload diverso'); }
}

export interface PlayerRecord {
  id: string;
  name: string;
  regionId: string;
  color: string;
  polityId?: string;
}

export const gameRepository = {
  // ── F04 §9.4: rami di mondo ───────────────────────────────────────────────

  /**
   * Ramo principale di una partita: creato alla prima apertura, idempotente.
   * L’id del ramo è il fencing token delle operazioni che catturano ramo e
   * revisione prima di scrivere.
   */
  ensureMainBranch: (gameId: string): string => {
    const row = db.prepare('SELECT head_branch_id FROM games WHERE id = ?').get(gameId) as { head_branch_id?: string } | undefined;
    if (row?.head_branch_id) return row.head_branch_id;
    const branchId = randomUUID();
    db.prepare(`
      INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
      VALUES (?, ?, 'main', NULL, NULL, ?)
    `).run(branchId, gameId, new Date().toISOString());
    db.prepare('UPDATE games SET head_branch_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(branchId, gameId);
    return branchId;
  },

  /**
   * MAP P6 — binding del mondo di una partita **senza** idratare le regioni
   * (`worldRepository.findById` scrive oggetti geografici alla prima lettura):
   * una GET della mappa non deve produrre scritture.
   */
  getWorldBinding: (gameId: string): { worldId: string; templateId: string | null } | null => {
    const row = db.prepare(
      'SELECT g.world_id AS worldId, w.template_id AS templateId FROM games g JOIN worlds w ON w.id = g.world_id WHERE g.id = ?',
    ).get(gameId) as { worldId?: string; templateId?: string | null } | undefined;
    if (!row?.worldId) return null;
    return { worldId: row.worldId, templateId: row.templateId ?? null };
  },

  getEconomyMode: (gameId: string): 'legacy' | 'strict' => {
    const row = db.prepare('SELECT economy_mode FROM games WHERE id = ?').get(gameId) as { economy_mode?: string } | undefined;
    return row?.economy_mode === 'strict' ? 'strict' : 'legacy';
  },

  getHeadBranch: (gameId: string): string | null => {
    const row = db.prepare('SELECT head_branch_id FROM games WHERE id = ?').get(gameId) as { head_branch_id?: string } | undefined;
    return row?.head_branch_id ?? null;
  },

  /** Stato canonico della partita, senza idratare mondo o regioni. */
  getStatus: (gameId: string): string | null => {
    const row = db.prepare('SELECT status FROM games WHERE id = ?').get(gameId) as { status?: string } | undefined;
    return row?.status ?? null;
  },

  /**
   * Aliquota fiscale scelta dal giocatore (% del PIL). `null` = mai impostata:
   * il motore usa l'aliquota calcolata dal profilo del paese.
   */
  getTaxRatePct: (gameId: string): number | null => {
    const row = db.prepare('SELECT tax_rate_pct FROM games WHERE id = ?').get(gameId) as { tax_rate_pct?: number | null } | undefined;
    const value = row?.tax_rate_pct;
    return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  },

  setTaxRatePct: (gameId: string, taxRatePct: number): void => {
    db.prepare('UPDATE games SET tax_rate_pct = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(taxRatePct, gameId);
  },

  createBranch: (branch: { id: string; gameId: string; name: string; parentBranchId?: string | null; originCheckpointId?: string | null }) => {
    // WS-MINISTER-UX-05 — il ramo di partenza, prima che l'head venga spostato.
    const previousHead = gameRepository.getHeadBranch(branch.gameId);
    db.prepare(`
      INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(branch.id, branch.gameId, branch.name, branch.parentBranchId ?? null, branch.originCheckpointId ?? null, new Date().toISOString());
    db.prepare('UPDATE games SET head_branch_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(branch.id, branch.gameId);
    // WS-MINISTER-UX-05 — SIDECAR: la memoria del ministro si copia sul ramo
    // nuovo, con la nuova identità di ramo. Con memoria vuota è un no-op: la
    // creazione del ramo si comporta esattamente come prima.
    try {
      const from = previousHead ?? branch.parentBranchId ?? null;
      if (from && from !== branch.id) {
        ministerMemoryRepository.forkMemory({ gameId: branch.gameId, branchId: from }, branch.id);
      }
    } catch (error) {
      console.warn('[MinisterMemory] fork sul ramo nuovo non eseguito:', error);
    }
    // WS-JEV-W2 — SIDECAR indipendente: anche la memoria narrativa si copia sul
    // ramo, senza dipendere dall'esito del fork precedente.
    try {
      const from = previousHead ?? branch.parentBranchId ?? null;
      if (from && from !== branch.id) {
        jevMemoryRepository.forkMemory({ gameId: branch.gameId, branchId: from }, branch.id);
      }
    } catch (error) {
      console.warn('[JEV] fork sul ramo nuovo non eseguito:', error);
    }
    return branch;
  },

  getQueueVersion: (gameId: string): number => {
    const row = db.prepare('SELECT queue_version FROM games WHERE id = ?').get(gameId) as { queue_version?: number } | undefined;
    return Number(row?.queue_version || 0);
  },

  // F02: revisione canonica del mondo — contatore monotono per partita. Ogni
  // checkpoint lo incrementa di una volta; mai uguale, mai decrescente.
  nextWorldRevision: (gameId: string): number => {
    return db.transaction(() => {
      db.prepare('UPDATE games SET world_revision = world_revision + 1 WHERE id = ?').run(gameId);
      const row = db.prepare('SELECT world_revision FROM games WHERE id = ?').get(gameId) as { world_revision?: number } | undefined;
      return Number(row?.world_revision || 0);
    })();
  },

  // F04 passo 3: lettura pura della revisione corrente per il fencing delle
  // risposte chat/advisor (cattura all'inizio, verifica prima della scrittura).
  getWorldRevision: (gameId: string): number => {
    const row = db.prepare('SELECT world_revision FROM games WHERE id = ?').get(gameId) as { world_revision?: number } | undefined;
    return Number(row?.world_revision || 0);
  },

  getGameRegions: (gameId: string) => {
    const rows = db.prepare(`
      SELECT region_id, owner, color, population, gdp, military_power, objects, region_status, occupation
      FROM game_regions WHERE game_id = ?
    `).all(gameId) as any[];
    return rows.map(row => ({
      id: row.region_id,
      owner: row.owner,
      color: row.color,
      ...(row.region_status ? { status: row.region_status } : {}),
      occupation: row.occupation ? JSON.parse(row.occupation) : null,
      population: Number(row.population),
      gdp: Number(row.gdp),
      militaryPower: Number(row.military_power),
      objects: (() => { try { return JSON.parse(row.objects || '[]'); } catch { return []; } })(),
    }));
  },

  upsertGameRegions: (gameId: string, regions: Array<{
    id: string; owner: string; color: string; population: number; gdp: number; militaryPower: number; objects: any[];
    status?: string; occupation?: { sovereignId: string; sovereignColor: string } | null;
  }>) => {
    const upsert = db.prepare(`
      INSERT INTO game_regions (game_id, region_id, owner, color, population, gdp, military_power, objects, region_status, occupation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, region_id) DO UPDATE SET
        owner = excluded.owner, color = excluded.color, population = excluded.population,
        gdp = excluded.gdp, military_power = excluded.military_power, objects = excluded.objects,
        region_status = excluded.region_status, occupation = excluded.occupation
    `);
    db.transaction((items: typeof regions) => items.forEach(region => upsert.run(
      gameId, region.id, region.owner, region.color, region.population,
      region.gdp, region.militaryPower, JSON.stringify(region.objects || []),
      region.status ?? null, region.occupation ? JSON.stringify(region.occupation) : null,
    )))(regions);
  },

  /**
   * Stato del bootstrap del Dossier nazionale, persistito (C3).
   * `null` = partita creata prima della colonna (legacy): non è un fallimento,
   * quindi il chiamante conserva il comportamento precedente.
   */
  getBootstrapState: (gameId: string): { status: 'initializing' | 'ready' | 'failed' | null; error: string | null } | null => {
    const row = db.prepare('SELECT bootstrap_status, bootstrap_error FROM games WHERE id = ?')
      .get(gameId) as { bootstrap_status?: string | null; bootstrap_error?: string | null } | undefined;
    if (!row) return null;
    const status = row.bootstrap_status === 'initializing' || row.bootstrap_status === 'ready' || row.bootstrap_status === 'failed'
      ? row.bootstrap_status : null;
    return { status, error: row.bootstrap_error ?? null };
  },

  /** Persistenza atomica di stato+causa: un fallimento non può restare `ready`. */
  setBootstrapState: (gameId: string, status: 'initializing' | 'ready' | 'failed', error: string | null = null): void => {
    db.prepare('UPDATE games SET bootstrap_status = ?, bootstrap_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(status, status === 'failed' ? error : null, gameId);
  },

  create: (game: { id: string; worldId: string; currentTurn?: number; maxTurns?: number; status?: string; difficulty?: string; economyMode?: 'legacy' | 'strict'; economyModelVersion?: string | null }) => {
    const stmt = db.prepare(`
      INSERT INTO games (id, world_id, current_turn, max_turns, status, difficulty, economy_mode, economy_model_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      game.id,
      game.worldId,
      game.currentTurn || 1,
      game.maxTurns || 100,
      game.status || 'playing',
      game.difficulty || 'normal',
      game.economyMode || 'legacy',
      game.economyModelVersion ?? null
    );
    return game;
  },

  findById: (id: string) => {
    const stmt = db.prepare('SELECT * FROM games WHERE id = ?');
    const row = stmt.get(id) as any;
    if (!row) return null;

    const world = worldRepository.findById(row.world_id);
    const players = gameRepository.getPlayers(id);

    return {
      ...row,
      world,
      players,
    };
  },

  getPlayers: (gameId: string): PlayerRecord[] => {
    // `ORDER BY rowid`: l'ordine di iscrizione, non quello che il planner
    // sceglie per l'indice (la diagnosi del bootstrap legacy e la ricostruzione
    // della sessione leggono `players[0]` come giocatore).
    const stmt = db.prepare('SELECT * FROM players WHERE game_id = ? ORDER BY rowid');
    const rows = stmt.all(gameId) as any[];
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      regionId: row.region_id,
      color: row.color,
      polityId: row.polity_id || undefined,
    }));
  },

  addPlayer: (player: { id: string; gameId: string; name: string; regionId: string; color?: string; polityId?: string }) => {
    const stmt = db.prepare(`
      INSERT INTO players (id, game_id, name, region_id, color, polity_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(player.id, player.gameId, player.name, player.regionId, player.color || '#FF0000', player.polityId || null);
    return player;
  },

  addAction: (action: { id: string; gameId: string; playerId: string; turn: number; text: string }) => {
    const stmt = db.prepare(`
      INSERT INTO actions (id, game_id, player_id, turn, text)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(action.id, action.gameId, action.playerId, action.turn, action.text);
    return action;
  },

  createSimulationRun: (run: {
    id: string; gameId: string; mode: 'auto' | 'fixed'; startDate: string; targetDate?: string; idempotencyKey?: string;
  }) => {
    db.prepare(`
      INSERT INTO simulation_runs (id, game_id, mode, idempotency_key, status, start_date, target_date, created_at)
      VALUES (?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(run.id, run.gameId, run.mode, run.idempotencyKey || null, run.startDate, run.targetDate || null, new Date().toISOString());
    return run;
  },

  finishSimulationRun: (id: string, status: 'completed' | 'no_event' | 'failed' | 'intervened' | 'interrupted' | 'paused_budget' | 'game_over', data: {
    checkpointDate?: string; checkpointId?: string; turn?: number; error?: string;
  } = {}) => {
    db.prepare(`
      UPDATE simulation_runs
      SET status = ?, checkpoint_date = ?, checkpoint_id = ?, turn = ?, error = ?, completed_at = ?
      WHERE id = ?
    `).run(
      status, data.checkpointDate || null, data.checkpointId || null,
      data.turn ?? null, data.error || null, new Date().toISOString(), id,
    );
    // Un run terminato non ha più proposte in sospeso: il playback «un evento
    // alla volta» è chiuso e il resto del salto non è più autorizzabile.
    db.prepare('UPDATE simulation_runs SET pending_state = NULL WHERE id = ?').run(id);
  },

  /** §9.3: un salto fisso si ferma dopo il checkpoint di un evento, con le
   * proposte successive persistite per la conferma esplicita del giocatore. */
  pauseSimulationRun: (id: string, data: {
    checkpointDate: string; checkpointId: string; turn: number; pendingState: unknown;
  }) => {
    db.prepare(`
      UPDATE simulation_runs
      SET status = 'awaiting_next', checkpoint_date = ?, checkpoint_id = ?, turn = ?, pending_state = ?, completed_at = NULL
      WHERE id = ?
    `).run(data.checkpointDate, data.checkpointId, data.turn, JSON.stringify(data.pendingState), id);
  },

  /** Ricostruisce un playback in pausa dopo un riavvio del backend. */
  getPausedSimulationRun: (gameId: string) => {
    const row = db.prepare(`
      SELECT id, mode, start_date, target_date, checkpoint_date, checkpoint_id, turn, pending_state
      FROM simulation_runs
      WHERE game_id = ? AND status = 'awaiting_next'
      ORDER BY created_at DESC LIMIT 1
    `).get(gameId) as any || null;
    if (!row?.pending_state) return null;
    let pendingState: any = null;
    try { pendingState = JSON.parse(row.pending_state); } catch { pendingState = null; }
    if (!pendingState) return null;
    return {
      runId: row.id,
      mode: row.mode,
      startDate: row.start_date,
      targetDate: row.target_date,
      checkpointDate: row.checkpoint_date,
      checkpointId: row.checkpoint_id,
      turn: row.turn != null ? Number(row.turn) : undefined,
      pendingState,
    };
  },

  /** §12: load/rewind/restore invalidano i run sospesi del ramo scartato. */
  interruptPausedRuns: (gameId: string, keepRunId?: string) => {
    db.prepare(`
      UPDATE simulation_runs
      SET status = 'interrupted', completed_at = ?, pending_state = NULL
      WHERE game_id = ? AND status IN ('awaiting_next', 'paused_budget') AND id != ?
    `).run(new Date().toISOString(), gameId, keepRunId || '');
  },

  createSimulationCheckpoint: (checkpoint: {
    id: string; runId: string; gameId: string; revision: number; turn: number; date: string; data: unknown;
  }) => {
    db.prepare(`
      INSERT INTO simulation_checkpoints (id, run_id, game_id, revision, turn, game_date, data, content_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      checkpoint.id, checkpoint.runId, checkpoint.gameId, checkpoint.revision,
      checkpoint.turn, checkpoint.date, JSON.stringify(checkpoint.data),
      // F04 §9.4.1: hash semantico committato con il checkpoint.
      semanticStateHash(checkpoint.data), new Date().toISOString(),
    );
    return checkpoint;
  },

  getSimulationCheckpoint: (gameId: string, checkpointId: string) => {
    return db.prepare('SELECT * FROM simulation_checkpoints WHERE game_id = ? AND id = ?')
      .get(gameId, checkpointId) as any || null;
  },

  addSimulationEvents: (events: Array<{
    id: string; runId: string; checkpointId: string; gameId: string; date: string;
    headline: string; detail: string; source: string; sourceActionIds?: string[];
  }>) => {
    if (!events.length) return;
    const insert = db.prepare(`
      INSERT INTO simulation_events
        (id, run_id, checkpoint_id, game_id, game_date, headline, detail, source, source_action_ids)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.transaction((records: typeof events) => records.forEach(event => insert.run(
      event.id, event.runId, event.checkpointId, event.gameId, event.date,
      event.headline, event.detail, event.source, JSON.stringify(event.sourceActionIds || []),
    )))(events);
  },

  getSimulationEvents: (gameId: string, runId: string) => {
    const rows = db.prepare(`
      SELECT id, checkpoint_id, game_date, headline, detail, source, source_action_ids
      FROM simulation_events WHERE game_id = ? AND run_id = ? ORDER BY game_date, rowid
    `).all(gameId, runId) as any[];
    return rows.map(row => ({
      id: row.id,
      checkpointId: row.checkpoint_id,
      date: row.game_date,
      headline: row.headline,
      detail: row.detail,
      source: row.source,
      sourceActionIds: (() => { try { return JSON.parse(row.source_action_ids || '[]'); } catch { return []; } })(),
    }));
  },

  /**
   * B2 — prova geografica per evento nel percorso di **rilettura**.
   *
   * `simulation_events` non ha una colonna per le regioni mutate (e non se ne
   * aggiunge una): la prova per evento vive nel JSON di `turn_results`
   * (`timeline_events`), scritto nella stessa transazione canonica con lo
   * **stesso id** dell'evento. Qui si recupera solo per gli eventi di **questo
   * run**, senza dedurre la geografia dal testo e senza ereditarla da un ramo
   * vicino:
   *  - la riga deve essere della stessa partita (`turn_results.game_id`);
   *  - l'evento deve dichiarare lo stesso run (`simulationId`), così un altro
   *    run con date sovrapposte non attribuisce il proprio luogo a un evento
   *    omonimo;
   *  - la riga deve cadere nel periodo del run, ricavato dalle date canoniche
   *    del run (`start_date`/`target_date`/`checkpoint_date`) e dalle date degli
   *    eventi richiesti. Il `date` di `turn_results` è la fine del periodo nel
   *    turno ordinario e la data del passo nel playback: entrambi restano
   *    nell'intervallo, quindi il filtro non perde la prova. Se gli estremi
   *    mancano (run legacy o date invalide) si ricade sul solo `simulationId`,
   *    che è comunque corretto e prefiltrato.
   *
   * Il lavoro resta in SQLite (JSON1): non si materializzano le cronache grezze
   * di tutti i turni né si allocano elenchi per riga, si estrae solo l'evento
   * della riga utile. La mappa è a prototipo nullo: un id non può inquinare
   * `Object.prototype`. Un evento senza prova resta fuori dalla mappa.
   */
  getTimelineEventRegionIds: (
    gameId: string,
    runId: string,
    events: ReadonlyArray<{ id: string; date?: string | null }>,
  ): Record<string, string[]> => {
    const found: Record<string, string[]> = Object.create(null);
    if (!gameId || !runId || !events?.length) return found;

    const wanted = new Set<string>();
    const requestedDates: string[] = [];
    for (const event of events) {
      const id = typeof event?.id === 'string' ? event.id : '';
      if (id) wanted.add(id);
      const date = isoGameDate(event?.date);
      if (date) requestedDates.push(date);
    }
    if (wanted.size === 0) return found;

    // Estremi canonici del run: il `date` della riga può essere la data
    // dell'evento (playback) o la fine del periodo (turno ordinario), quindi il
    // limite superiore deve comprendere checkpoint/destinazione, non solo le
    // date degli eventi richiesti.
    const run = db.prepare(
      'SELECT start_date, target_date, checkpoint_date FROM simulation_runs WHERE game_id = ? AND id = ?',
    ).get(gameId, runId) as {
      start_date?: string | null; target_date?: string | null; checkpoint_date?: string | null;
    } | undefined;
    const lowerCandidates = [isoGameDate(run?.start_date), ...requestedDates].filter(Boolean) as string[];
    const upperCandidates = [
      isoGameDate(run?.target_date), isoGameDate(run?.checkpoint_date), ...requestedDates,
    ].filter(Boolean) as string[];
    const from = lowerCandidates.length ? lowerCandidates.reduce((a, b) => (a < b ? a : b)) : null;
    const to = upperCandidates.length ? upperCandidates.reduce((a, b) => (a > b ? a : b)) : null;

    const where = [
      'game_id = ?',
      // Validato nella CTE materializzata: `json_each` non deve mai aprire una
      // cronaca malformata (dato legacy/corrotto) e far fallire la rilettura.
      'json_valid(timeline_events)',
    ];
    const params: Array<string> = [gameId];
    if (from) { where.push('date >= ?'); params.push(from); }
    if (to) { where.push('date <= ?'); params.push(to); }
    params.push(runId);

    // `MATERIALIZED` fissa l'ordine: prima si selezionano le righe del periodo
    // (indice `game_id,date`), poi si apre solo il loro JSON. `row_ord` è
    // l'ordine canonico della cronaca, `event.key` quello dentro la riga.
    const rows = db.prepare(`
      WITH rows AS MATERIALIZED (
        SELECT turn, rowid AS row_ord, timeline_events
        FROM turn_results
        WHERE ${where.join(' AND ')}
      )
      SELECT json_extract(event.value, '$.id') AS event_id, event.value AS event_json
      FROM rows tr
      JOIN json_each(tr.timeline_events) AS event
      WHERE json_extract(event.value, '$.simulationId') = ?
      ORDER BY tr.turn ASC, tr.row_ord ASC, event.key ASC
    `).all(...params) as Array<{ event_id: unknown; event_json: string }>;

    for (const row of rows) {
      const id = row.event_id;
      if (typeof id !== 'string' || !wanted.has(id) || found[id]) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(row.event_json); } catch { continue; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const regionIds = sanitizeEventRegionIds((parsed as { regionIds?: unknown }).regionIds);
      if (regionIds) found[id] = regionIds;
    }
    return found;
  },

  addSimulationActionOutcomes: (outcomes: Array<{
    id: string; runId: string; gameId: string; actionId: string;
    status: 'accepted' | 'partial' | 'rejected' | 'unresolved'; summary: string; eventHeadlines: string[];
    /** MG02 µ5 — il cantiere nato da questo ordine, se ne è nato uno. */
    projectId?: string;
  }>) => {
    if (!outcomes.length) return;
    const insert = db.prepare(`
      INSERT INTO simulation_action_outcomes (id, run_id, game_id, action_id, status, summary, event_headlines, project_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.transaction((records: typeof outcomes) => records.forEach(outcome => insert.run(
      outcome.id, outcome.runId, outcome.gameId, outcome.actionId,
      outcome.status, outcome.summary, JSON.stringify(outcome.eventHeadlines),
      outcome.projectId ?? null,
    )))(outcomes);
  },

  getSimulationActionOutcomes: (gameId: string, runId: string) => {
    const rows = db.prepare(`
      SELECT id, action_id, status, summary, event_headlines, project_id
      FROM simulation_action_outcomes WHERE game_id = ? AND run_id = ? ORDER BY rowid
    `).all(gameId, runId) as any[];
    return rows.map(row => ({
      id: row.id,
      actionId: row.action_id,
      status: row.status,
      summary: row.summary,
      eventHeadlines: (() => { try { return JSON.parse(row.event_headlines || '[]'); } catch { return []; } })(),
      // MG02 µ5: il cantiere nato dall'ordine, durevole. `null` per gli ordini
      // che non ne hanno creato uno, e per le righe scritte prima di µ5.
      ...(row.project_id ? { projectId: row.project_id } : {}),
    }));
  },

  // F02 passo 4: CAS sull’ancora del mondo. Il commit scrive solo se il DB
  // è ancora nello stato atteso (turno/data letti dalla RAM prima del lavoro);
  // un writer esterno fa fallire il commit invece di farsi sovrascrivere.
  // NB: "current_date" va quotato — è anche una keyword SQLite.
  compareAndSwapTurnAndDate: (gameId: string, expectedTurn: number, expectedDate: string, turn: number, date: string): boolean => {
    const result = db.prepare(`
      UPDATE games SET current_turn = ?, "current_date" = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND current_turn = ? AND "current_date" = ?
    `).run(turn, date, gameId, expectedTurn, expectedDate);
    return Number(result.changes) === 1;
  },

  // F02 passo 3: outbox degli eventi — scritto nella STESSA transazione
  // canonica degli eventi, pubblicato solo dopo il commit, con ID stabili.
  enqueueOutbox: (rows: { id: string; gameId: string; runId: string; eventId: string; payload: unknown }[]) => {
    if (!rows.length) return;
    const insert = db.prepare(`
      INSERT INTO simulation_outbox (id, game_id, run_id, event_id, sequence, payload, delivery_state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `);
    const nextSeq = db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS s FROM simulation_outbox WHERE game_id = ?');
    for (const row of rows) {
      const sequence = Number((nextSeq.get(row.gameId) as { s: number }).s);
      insert.run(row.id, row.gameId, row.runId, row.eventId, sequence, JSON.stringify(row.payload), new Date().toISOString());
    }
  },

  pendingOutbox: (gameId: string, limit = 200) => {
    return db.prepare(`
      SELECT id, event_id, sequence, payload
      FROM simulation_outbox WHERE game_id = ? AND delivery_state = 'pending'
      ORDER BY sequence LIMIT ?
    `).all(gameId, limit) as Array<{ id: string; event_id: string; sequence: number; payload: string }>;
  },

  markOutboxPublished: (gameId: string, ids: string[]) => {
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    db.prepare(`
      UPDATE simulation_outbox SET delivery_state = 'published', published_at = ?
      WHERE game_id = ? AND id IN (${placeholders}) AND delivery_state = 'pending'
    `).run(new Date().toISOString(), gameId, ...ids);
  },

  // F04 passo 4: lo storico del ramo abbandonato resta solo nell’archivio
  // privato — le righe outbox pendenti al restore non vengono ripubblicate
  // (§9.4.1: un solo messaggio pubblico di branch replacement, mai republish
  // dello storico). Le righe restano consultabili come audit privato.
  archivePendingOutbox: (gameId: string): number => {
    const result = db.prepare(`
      UPDATE simulation_outbox SET delivery_state = 'published', published_at = ?
      WHERE game_id = ? AND delivery_state = 'pending'
    `).run(new Date().toISOString(), gameId);
    return Number(result.changes || 0);
  },

  // ── F05 µ1: job asincroni del salto ────────────────────────────────────

  createJob: (job: { id: string; gameId: string; type: string; payloadJson: string; payloadHash: string; idempotencyKey?: string }) => {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO simulation_jobs (id, game_id, type, status, payload_json, payload_hash, idempotency_key, created_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `).run(job.id, job.gameId, job.type, job.payloadJson, job.payloadHash, job.idempotencyKey || null, now, now);
    return job;
  },

  getJob: (id: string) => {
    return db.prepare('SELECT * FROM simulation_jobs WHERE id = ?').get(id) as any || null;
  },

  findJobByIdempotencyKey: (gameId: string, idempotencyKey: string) => {
    return db.prepare('SELECT * FROM simulation_jobs WHERE game_id = ? AND idempotency_key = ?').get(gameId, idempotencyKey) as any || null;
  },

  updateJobStatus: (id: string, status: 'queued' | 'running' | 'completed' | 'failed', data: {
    leaseOwner?: string; leaseExpiresAt?: string; runId?: string | null; error?: string | null; errorName?: string | null; resultJson?: string | null;
  } = {}) => {
    db.prepare(`
      UPDATE simulation_jobs
      SET status = ?, lease_owner = COALESCE(?, lease_owner), lease_expires_at = COALESCE(?, lease_expires_at),
          run_id = COALESCE(?, run_id), error = ?, error_name = COALESCE(?, error_name), result_json = COALESCE(?, result_json), updated_at = ?
      WHERE id = ?
    `).run(status, data.leaseOwner || null, data.leaseExpiresAt || null, data.runId || null, data.error || null, data.errorName || null, data.resultJson || null, new Date().toISOString(), id);
  },

  nextQueuedJob: () => {
    return db.prepare("SELECT * FROM simulation_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1").get() as any || null;
  },

  /** Claim atomico del lease: vince solo il worker che scrive da 'queued'. */
  claimJob: (id: string, owner: string, leaseExpiresAt: string): boolean => {
    const result = db.prepare(`
      UPDATE simulation_jobs SET status = 'running', lease_owner = ?, lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND status = 'queued'
    `).run(owner, leaseExpiresAt, new Date().toISOString(), id);
    return Number(result.changes) === 1;
  },

  expiredRunningJobs: (nowIso: string) => {
    return db.prepare(`
      SELECT * FROM simulation_jobs WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?
    `).all(nowIso) as any[];
  },

  /** F05 passo 4: lease scaduta → paused_recovery all'ultimo checkpoint.
   * Nessuna seconda chiamata pagata automaticamente per «recuperare». */
  markRunPausedRecovery: (runId: string, error?: string) => {
    db.prepare(`
      UPDATE simulation_runs
      SET status = 'paused_recovery', pending_state = NULL, error = ?, completed_at = NULL
      WHERE id = ? AND status = 'running'
    `).run(error || null, runId);
  },

  latestRunningRun: (gameId: string) => {
    return db.prepare(`
      SELECT id, status, start_date FROM simulation_runs
      WHERE game_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1
    `).get(gameId) as any || null;
  },

  getJobByRunId: (runId: string) => {
    return db.prepare('SELECT * FROM simulation_jobs WHERE run_id = ? ORDER BY created_at DESC LIMIT 1').get(runId) as any || null;
  },

  /** F05 µ2: heartbeat del lease, con fencing sul proprietario. */
  renewJobLease: (id: string, owner: string, leaseExpiresAt: string): boolean => {
    const result = db.prepare(`
      UPDATE simulation_jobs SET lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND status = 'running' AND lease_owner = ?
    `).run(leaseExpiresAt, new Date().toISOString(), id, owner);
    return Number(result.changes) === 1;
  },

  upsertOngoingProcess: (process: {
    id: string; gameId: string; sourceActionId: string; sourceRunId: string;
    title: string; summary: string; startedDate: string; expectedDate?: string;
    /** Avanzamento già calcolato dal motore (0-100). */
    progress?: number; progressNote?: string;
  }) => {
    db.prepare(`
      INSERT INTO ongoing_processes
        (id, game_id, source_action_id, source_run_id, title, summary, status, started_date, expected_date, progress, progress_note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ongoing', ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, source_action_id) DO UPDATE SET
        summary = excluded.summary, expected_date = excluded.expected_date,
        progress = COALESCE(excluded.progress, ongoing_processes.progress),
        progress_note = COALESCE(excluded.progress_note, ongoing_processes.progress_note),
        updated_at = excluded.updated_at
    `).run(
      process.id, process.gameId, process.sourceActionId, process.sourceRunId,
      process.title, process.summary, process.startedDate, process.expectedDate || null,
      Number.isFinite(Number(process.progress)) ? Math.max(0, Math.min(100, Math.round(Number(process.progress)))) : null,
      process.progressNote || null,
      new Date().toISOString(),
    );
  },

  getOngoingProcesses: (gameId: string) => {
    return db.prepare(`
      SELECT id, source_action_id, source_run_id, title, summary, status, started_date, expected_date, progress, progress_note, completed_date, updated_at
      FROM ongoing_processes WHERE game_id = ? AND status = 'ongoing' ORDER BY updated_at DESC
    `).all(gameId) as any[];
  },

  snapshotOngoingProcesses: (gameId: string) => {
    return db.prepare(`
      SELECT id, source_action_id, source_run_id, title, summary, status, started_date, expected_date, progress, progress_note, completed_date, updated_at
      FROM ongoing_processes WHERE game_id = ? ORDER BY rowid
    `).all(gameId) as any[];
  },

  /** Aggiorna avanzamento e nota di rischio di un progetto in corso. */
  updateOngoingProcessProgress: (gameId: string, processId: string, progress: number, note: string, expectedDate?: string | null) => {
    return db.prepare(`
      UPDATE ongoing_processes
      SET progress = ?, progress_note = ?, expected_date = COALESCE(?, expected_date), updated_at = ?
      WHERE game_id = ? AND id = ? AND status = 'ongoing'
    `).run(
      Math.max(0, Math.min(100, Math.round(progress))), note || null,
      expectedDate || null, new Date().toISOString(), gameId, processId,
    ).changes;
  },

  replaceOngoingProcesses: (gameId: string, processes: any[]) => {
    db.transaction(() => {
      db.prepare('DELETE FROM ongoing_processes WHERE game_id = ?').run(gameId);
      const insert = db.prepare(`
        INSERT INTO ongoing_processes
          (id, game_id, source_action_id, source_run_id, title, summary, status, started_date, expected_date, progress, progress_note, completed_date, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      processes.forEach(process => insert.run(
        process.id, gameId, process.source_action_id, process.source_run_id,
        process.title, process.summary, process.status, process.started_date,
        process.expected_date || null, process.progress ?? null, process.progress_note || null,
        process.completed_date || null, process.updated_at,
      ));
    })();
  },

  /**
   * Chiude il progetto canonico indicato dall'outcome. Idempotente: se il
   * progetto è già stato chiuso alla scadenza, non è un errore — aggiorna
   * soltanto il riepilogo. `completedDate` è la data di GIOCO della chiusura
   * (non il tempo reale): il Dossier non mostra date anacronistiche. Restituisce
   * 0 se il progetto non esiste o non è chiudibile (annullato/fallito).
   */
  completeOngoingProcessById: (gameId: string, projectId: string, summary: string, completedDate?: string | null) => {
    return db.prepare(`
      UPDATE ongoing_processes
      SET status = 'completed', summary = ?, progress = 100,
          completed_date = COALESCE(completed_date, ?), updated_at = ?
      WHERE game_id = ? AND id = ? AND status IN ('ongoing', 'completed')
    `).run(summary, completedDate || null, new Date().toISOString(), gameId, projectId).changes;
  },

  /** Progetti chiusi di recente (per il Dossier: «Completati»). */
  getCompletedProcesses: (gameId: string, limit = 20) => {
    return db.prepare(`
      SELECT id, source_action_id, source_run_id, title, summary, status, started_date, expected_date, progress, progress_note, completed_date, updated_at
      FROM ongoing_processes WHERE game_id = ? AND status = 'completed'
      ORDER BY COALESCE(completed_date, updated_at) DESC LIMIT ?
    `).all(gameId, Math.max(1, Math.min(100, limit))) as any[];
  },

  getSimulationRun: (gameId: string, runId: string) => {
    return db.prepare('SELECT * FROM simulation_runs WHERE game_id = ? AND id = ?').get(gameId, runId) as any || null;
  },

  getLatestSimulationRun: (gameId: string) => {
    return db.prepare('SELECT * FROM simulation_runs WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(gameId) as any || null;
  },

  getSimulationRunByIdempotencyKey: (gameId: string, idempotencyKey: string) => {
    return db.prepare('SELECT * FROM simulation_runs WHERE game_id = ? AND idempotency_key = ?')
      .get(gameId, idempotencyKey) as any || null;
  },

  /** P5: lookup, accodamento esistente e ricevuta nella stessa transazione.
   * BEGIN IMMEDIATE serializza anche connessioni concorrenti prima del lookup.
   * La callback è sincrona, senza LLM/network, e viene chiamata solo una volta.
   */
  acceptActionSignature: <T extends { id: string }>(gameId: string, requestKey: string, payload: unknown, accept: () => T): T & { replayed: boolean } => {
    const hash = semanticStateHash(payload);
    return db.transaction(() => {
      const existing = db.prepare('SELECT payload_hash, response_json FROM action_signature_receipts WHERE game_id = ? AND request_key = ?')
        .get(gameId, requestKey) as { payload_hash: string; response_json: string } | undefined;
      if (existing) {
        if (existing.payload_hash !== hash) throw new ActionSignatureConflictError();
        return { ...JSON.parse(existing.response_json) as T, replayed: true };
      }
      const response = accept();
      db.prepare('INSERT INTO action_signature_receipts (game_id, request_key, payload_hash, action_id, response_json) VALUES (?, ?, ?, ?, ?)')
        .run(gameId, requestKey, hash, response.id, JSON.stringify(response));
      return { ...response, replayed: false };
    }).immediate();
  },

  queuePendingAction: (action: { id: string; gameId: string; text: string; createdAt: string; status?: string; workOrder?: unknown }) => {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status, work_order_json)
        VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started', ?)
      `).run(
        action.id, action.gameId, action.text, action.createdAt,
        // MG02 µ5 — la dichiarazione d'opera sopravvive al riavvio. Senza,
        // un ordine che nominava una strada ridiventa prosa in silenzio.
        action.workOrder === undefined ? null : JSON.stringify(action.workOrder),
      );
      bumpQueueVersion(action.gameId);
    })();
    return action;
  },

  getPendingActions: (gameId: string) => {
    const rows = db.prepare(`
      SELECT id, text, created_at, status, delivery_status, execution_status, work_order_json
      FROM pending_actions
      WHERE game_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(gameId) as any[];
    return rows.map(row => ({
      id: row.id,
      text: row.text,
      createdAt: row.created_at,
      status: row.status,
      deliveryStatus: row.delivery_status,
      executionStatus: row.execution_status,
      // Una riga scritta da una versione precedente ha la colonna NULL: l'ordine
      // resta in prosa, che è esattamente il comportamento di prima.
      ...(row.work_order_json ? { workOrder: safeParseWorkOrder(row.work_order_json) } : {}),
    }));
  },

  updatePendingActionStatus: (gameId: string, actionIds: string[], status: 'pending' | 'processing') => {
    if (!actionIds.length) return;
    const placeholders = actionIds.map(() => '?').join(', ');
    const next = status === 'processing'
      ? { delivery: 'issued', execution: 'in_progress' }
      : { delivery: 'queued', execution: 'not_started' };
    db.transaction(() => {
      const result = db.prepare(`
        UPDATE pending_actions
        SET status = ?, delivery_status = ?, execution_status = ?
        WHERE game_id = ? AND id IN (${placeholders})
          AND (status <> ? OR delivery_status <> ? OR execution_status <> ?)
      `).run(
        status, next.delivery, next.execution, gameId, ...actionIds,
        status, next.delivery, next.execution,
      );
      if (result.changes) bumpQueueVersion(gameId);
    })();
  },

  removePendingAction: (gameId: string, actionId: string): boolean => {
    let removed = false;
    db.transaction(() => {
      removed = db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId).changes > 0;
      if (removed) bumpQueueVersion(gameId);
    })();
    return removed;
  },

  /** Aggiorna il testo di un ordine ancora in coda (non ancora preso in carico). */
  updatePendingActionText: (gameId: string, actionId: string, text: string): boolean => {
    let updated = false;
    db.transaction(() => {
      updated = db.prepare('UPDATE pending_actions SET text = ? WHERE game_id = ? AND id = ? AND status = ?')
        .run(text, gameId, actionId, 'pending').changes > 0;
      if (updated) bumpQueueVersion(gameId);
    })();
    return updated;
  },

  removePendingActions: (gameId: string, actionIds: string[]) => {
    if (!actionIds.length) return;
    const placeholders = actionIds.map(() => '?').join(', ');
    db.transaction(() => {
      const result = db.prepare(`DELETE FROM pending_actions WHERE game_id = ? AND id IN (${placeholders})`)
        .run(gameId, ...actionIds);
      if (result.changes) bumpQueueVersion(gameId);
    })();
  },

  replacePendingActions: (gameId: string, actions: Array<{
    id: string; text: string; createdAt: string; status: string;
    deliveryStatus?: string; executionStatus?: string;
  }>) => {
    db.transaction(() => {
      db.prepare('DELETE FROM pending_actions WHERE game_id = ?').run(gameId);
      const insert = db.prepare(`
        INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      actions.filter(action => action.status === 'pending' || action.status === 'processing').forEach(action => {
        const processing = action.status === 'processing';
        insert.run(
          action.id, gameId, action.text, action.createdAt, action.status,
          action.deliveryStatus || (processing ? 'issued' : 'queued'),
          action.executionStatus || (processing ? 'in_progress' : 'not_started'),
        );
      });
      bumpQueueVersion(gameId);
    })();
  },

  addTurnResult: (result: { id: string; gameId: string; turn: number; narration: string; countryResponse: string; events?: string[]; timelineEvents?: any[]; date?: string }) => {
    const stmt = db.prepare(`
      INSERT INTO turn_results (id, game_id, turn, narration, country_response, events, timeline_events, date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      result.id,
      result.gameId,
      result.turn,
      result.narration,
      result.countryResponse,
      JSON.stringify(result.events || []),
      JSON.stringify(result.timelineEvents || []),
      result.date || null
    );
    return result;
  },

  /** Cronaca dei turni dal DB (ricostruzione sessione / Timeline). */
  getResultsByGame: (gameId: string) => {
    const rows = db.prepare('SELECT * FROM turn_results WHERE game_id = ? ORDER BY turn ASC, rowid ASC').all(gameId) as any[];
    return rows.map(r => {
      let events: string[] = [];
      let timelineEvents: any[] = [];
      try { events = JSON.parse(r.events || '[]'); } catch { events = []; }
      try { timelineEvents = JSON.parse(r.timeline_events || '[]'); } catch { timelineEvents = []; }
      return {
        id: r.id,
        turn: r.turn,
        narration: r.narration || '',
        countryResponse: r.country_response || '',
        events,
        timelineEvents,
        date: r.date || undefined,
      };
    });
  },

  /**
   * Pagina la cronaca persistita oltre il turno indicato (§10.1 `?after=`).
   * Legge da `turn_results`, quindi gli eventi sopravvivono a refresh, riavvio
   * e consolidazione della memoria: il registro non è limitato agli ultimi N.
   */
  getTimelinePage: (gameId: string, afterTurn: number, limit: number): { rows: any[]; hasMore: boolean } => {
    const rows = db.prepare(
      'SELECT * FROM turn_results WHERE game_id = ? AND turn > ? ORDER BY turn ASC, rowid ASC LIMIT ?'
    ).all(gameId, afterTurn, limit + 1) as any[];
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).map(r => {
      let events: string[] = [];
      let timelineEvents: any[] = [];
      try { events = JSON.parse(r.events || '[]'); } catch { events = []; }
      try { timelineEvents = JSON.parse(r.timeline_events || '[]'); } catch { timelineEvents = []; }
      return {
        id: r.id,
        turn: r.turn,
        narration: r.narration || '',
        countryResponse: r.country_response || '',
        events,
        timelineEvents,
        date: r.date || undefined,
      };
    });
    return { rows: page, hasMore };
  },

  updateTurn: (gameId: string, turn: number) => {
    const stmt = db.prepare('UPDATE games SET current_turn = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(turn, gameId);
  },

  updateDate: (gameId: string, date: string) => {
    const stmt = db.prepare('UPDATE games SET current_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(date, gameId);
  },

  /**
   * Combined update for turn and date in a single statement
   */
  updateTurnAndDate: (gameId: string, turn: number, date: string) => {
    const stmt = db.prepare('UPDATE games SET current_turn = ?, current_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(turn, date, gameId);
  },

  getPolityHistoricalBaseline: (gameId: string, polityId: string, startDate: string): PolityHistoricalBaseline | null => {
    const row = db.prepare(`SELECT polity_id AS polityId, country_name AS countryName, start_date AS startDate,
      historical_background AS historicalBackground, generated_at AS generatedAt, version
      FROM game_polity_historical_baselines WHERE game_id = ? AND polity_id = ? AND start_date = ?`)
      .get(gameId, polityId, startDate) as PolityHistoricalBaseline | undefined;
    if (!row) return null;
    const background = sanitizeHistoricalBaseline(row.historicalBackground, startDate);
    return background ? { ...row, historicalBackground: background } : null;
  },

  /** First successful version-2 generation wins, including concurrent requests. */
  storePolityHistoricalBaseline: (gameId: string, baseline: PolityHistoricalBaseline): void => {
    db.prepare(`INSERT INTO game_polity_historical_baselines
      (game_id, polity_id, country_name, start_date, historical_background, generated_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, polity_id, start_date) DO UPDATE SET
        country_name = excluded.country_name, historical_background = excluded.historical_background,
        generated_at = excluded.generated_at, version = excluded.version
      WHERE game_polity_historical_baselines.version < 2`)
      .run(gameId, baseline.polityId, baseline.countryName, baseline.startDate, baseline.historicalBackground, baseline.generatedAt, baseline.version);
  },

  /**
   * H05 — Situazione della nazione alla data di partenza (presente + direzione).
   * Immutabile per game/polity/divergence come la baseline storica.
   */
  getNationSituation: (gameId: string, polityId: string, startDate: string): NationSituationRecord | null => {
    const row = db.prepare(`SELECT polity_id AS polityId, country_name AS countryName, start_date AS startDate,
      situation, generated_at AS generatedAt, version
      FROM game_polity_nation_situations WHERE game_id = ? AND polity_id = ? AND start_date = ?`)
      .get(gameId, polityId, startDate) as NationSituationRecord | undefined;
    return row && isUsableNationSituation(row.situation) ? row : null;
  },

  getNationSituations: (gameId: string, polityIds: readonly string[], startDate: string): NationSituationRecord[] => {
    if (!polityIds.length) return [];
    const placeholders = polityIds.map(() => '?').join(', ');
    const rows = db.prepare(`SELECT polity_id AS polityId, country_name AS countryName, start_date AS startDate,
      situation, generated_at AS generatedAt, version
      FROM game_polity_nation_situations WHERE game_id = ? AND start_date = ? AND polity_id IN (${placeholders})`)
      .all(gameId, startDate, ...polityIds) as NationSituationRecord[];
    return rows.filter(row => isUsableNationSituation(row.situation));
  },

  storeNationSituation: (gameId: string, record: NationSituationRecord): void => {
    db.prepare(`INSERT INTO game_polity_nation_situations
      (game_id, polity_id, country_name, start_date, situation, generated_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, polity_id, start_date) DO UPDATE SET
        country_name = excluded.country_name, situation = excluded.situation,
        generated_at = excluded.generated_at, version = excluded.version
      WHERE game_polity_nation_situations.version < excluded.version`)
      .run(gameId, record.polityId, record.countryName, record.startDate, record.situation, record.generatedAt, record.version);
  },

  /**
   * WS-CONSULENTE-PAX §5.4 — memoria del briefing per gioco, ramo e turno.
   * Upsert su (game, branch, turn): l'ultimo salvataggio dello stesso turno
   * vince, così «altre proposte» e secondo tentativo non lasciano doppioni.
   */
  storeAdvisorBriefing: (gameId: string, branchId: string, memory: PaxBriefingMemory): void => {
    db.prepare(`INSERT INTO game_advisor_briefings
      (game_id, branch_id, turn, date, payload, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, branch_id, turn) DO UPDATE SET
        date = excluded.date, payload = excluded.payload, updated_at = excluded.updated_at`)
      .run(gameId, branchId, memory.turn, memory.date, JSON.stringify(memory), new Date().toISOString());
  },

  getAdvisorBriefing: (gameId: string, branchId: string, turn: number): PaxBriefingMemory | null => {
    const row = db.prepare(`SELECT payload FROM game_advisor_briefings
      WHERE game_id = ? AND branch_id = ? AND turn = ?`).get(gameId, branchId, turn) as { payload: string } | undefined;
    return row ? parseAdvisorBriefing(row.payload) : null;
  },

  /** Il briefing del turno più recente **prima** di `beforeTurn`, risalendo la catena dei rami. */
  getPreviousAdvisorBriefing: (gameId: string, branchId: string, beforeTurn: number): PaxBriefingMemory | null => {
    return previousBriefing(gameId, branchId, beforeTurn);
  },

  /** Этап 2: сохранить консолидированную историю (саммари старых раундов). */
  updateConsolidation: (gameId: string, history: string, upToTurn: number) => {
    const stmt = db.prepare('UPDATE games SET consolidated_history = ?, consolidated_up_to = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(history, upToTurn, gameId);
  },

  /** Sostituisce la cronaca persistita quando si carica un ramo salvato. */
  replaceHistory: (
    gameId: string,
    actions: { id: string; playerId: string; turn: number; text: string; createdAt?: string }[],
    results: { id: string; turn: number; narration: string; countryResponse: string; events?: string[]; timelineEvents?: any[]; date?: string }[],
  ) => {
    db.transaction(() => {
      db.prepare('DELETE FROM actions WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM turn_results WHERE game_id = ?').run(gameId);
      const actionStmt = db.prepare(`
        INSERT INTO actions (id, game_id, player_id, turn, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const action of actions) {
        actionStmt.run(action.id, gameId, action.playerId, action.turn, action.text, action.createdAt || new Date().toISOString());
      }
      const resultStmt = db.prepare(`
        INSERT INTO turn_results
          (id, game_id, turn, narration, country_response, events, timeline_events, date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const result of results) {
        resultStmt.run(
          result.id,
          gameId,
          result.turn,
          result.narration,
          result.countryResponse,
          JSON.stringify(result.events || []),
          JSON.stringify(result.timelineEvents || []),
          result.date || null,
        );
      }
    })();
  },

  /**
   * Rewind canonico: invalidate the run and discard its committed future
   * events/checkpoints. turn_results alone is insufficient: simulation_events
   * and replayable outbox entries otherwise leave ghost dispatches behind.
   * Keep the run audit row, but prevent stale idempotency keys from recycling
   * the discarded result. The restored snapshot is already in place.
   */
  discardSimulationFuture: (gameId: string, restoredTurn: number, restoredDate: string): number => {
    return db.transaction(() => {
      const rows = db.prepare(`
        SELECT id FROM simulation_runs
        WHERE game_id = ? AND
          (turn >= ? OR (turn IS NULL AND start_date >= ?))
      `).all(gameId, restoredTurn, restoredDate) as Array<{ id: string }>;
      if (!rows.length) return 0;
      const dropEvents = db.prepare('DELETE FROM simulation_events WHERE game_id = ? AND run_id = ?');
      const dropCheckpoints = db.prepare('DELETE FROM simulation_checkpoints WHERE game_id = ? AND run_id = ?');
      const dropOutcomes = db.prepare('DELETE FROM simulation_action_outcomes WHERE game_id = ? AND run_id = ?');
      const silenceOutbox = db.prepare(`
        UPDATE simulation_outbox SET delivery_state = 'published',
          published_at = COALESCE(published_at, ?)
        WHERE game_id = ? AND run_id = ?
      `);
      const markRun = db.prepare(`
        UPDATE simulation_runs SET status = 'interrupted', pending_state = NULL,
          checkpoint_id = NULL, idempotency_key = NULL, idempotency_hash = NULL,
          completed_at = COALESCE(completed_at, ?)
        WHERE game_id = ? AND id = ?
      `);
      const at = new Date().toISOString();
      for (const { id } of rows) {
        silenceOutbox.run(at, gameId, id);
        dropEvents.run(gameId, id);
        dropOutcomes.run(gameId, id);
        dropCheckpoints.run(gameId, id);
        markRun.run(at, gameId, id);
      }
      return rows.length;
    })();
  },

  /** Этап 2 (rewind): удалить действия и результаты ходов новее указанного. */
  deleteAfterTurn: (gameId: string, turn: number) => {
    db.prepare('DELETE FROM actions WHERE game_id = ? AND turn > ?').run(gameId, turn);
    db.prepare('DELETE FROM turn_results WHERE game_id = ? AND turn > ?').run(gameId, turn);
    // WS-MINISTER-UX-05 — SIDECAR: la memoria pota i ricordi oltre il punto di
    // ripristino (il turno a cui si torna è `turn + 1`, coerente con la memoria
    // politica delle fazioni; la data del mondo viene dalla partita). Con
    // memoria vuota è un no-op: il rewind si comporta esattamente come prima.
    try {
      const branchId = gameRepository.getHeadBranch(gameId);
      const row = db.prepare('SELECT current_date FROM games WHERE id = ?').get(gameId) as { current_date?: string } | undefined;
      ministerMemoryRepository.pruneAfter(
        { gameId, branchId },
        { turn: turn + 1, gameDate: row?.current_date },
      );
    } catch (error) {
      console.warn('[MinisterMemory] potatura al rewind non eseguita:', error);
    }
    // WS-JEV-W2 — SIDECAR indipendente: la memoria narrativa segue la stessa
    // potatura, anche se quella precedente non è riuscita.
    try {
      const branchId = gameRepository.getHeadBranch(gameId);
      const row = db.prepare('SELECT current_date FROM games WHERE id = ?').get(gameId) as { current_date?: string } | undefined;
      jevMemoryRepository.pruneAfterTurn(
        { gameId, branchId },
        { turn: turn + 1, gameDate: row?.current_date },
      );
      // WS-JEV-W7 — SIDECAR: se il rewind ha cancellato un episodio, le grezze
      // che aveva archiviato tornano leggibili invece di restare orfane.
      jevMemoryRepository.unarchiveOrphans(gameId, branchId);
    } catch (error) {
      console.warn('[JEV] potatura al rewind non eseguita:', error);
    }
  },

  // ── Pressioni di pace: le sfide del turno ─────────────────────────────────

  /** Pressioni registrate per la partita, dalla più recente. */
  listPressures: (gameId: string, status?: string): PressureRecord[] => {
    const rows = (status
      ? db.prepare('SELECT * FROM game_pressures WHERE game_id = ? AND status = ? ORDER BY created_turn DESC, severity DESC, id').all(gameId, status)
      : db.prepare('SELECT * FROM game_pressures WHERE game_id = ? ORDER BY created_turn DESC, severity DESC, id').all(gameId)) as any[];
    return rows.map(mapPressureRow);
  },

  /**
   * Registra le pressioni generate per un turno (idempotente sull'id).
   * GAMEPLAY-LONG: con la finestra di calendario (`duration_days`) e la
   * scadenza esplicita (`deadline_date`), così l'inerzia non arriva più al
   * turno successivo ma alla scadenza.
   */
  insertPressures: (gameId: string, polityId: string, pressures: Pressure[], date: string, turn: number, origins?: Record<string, { type: string; sourcePressureId?: string; sourceActId?: string }>): void => {
    if (pressures.length === 0) return;
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO game_pressures
        (id, game_id, polity_id, kind, template, title, detail, severity, source, options, inaction, status,
         created_date, created_turn, duration_days, deadline_date, escalated,
         origin_type, origin_source_pressure_id, origin_source_act_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 0, ?, ?, ?)
    `);
    db.transaction((items: Pressure[]) => {
      for (const pressure of items) {
        const durationDays = Math.max(1, Math.floor(Number(pressure.durationDays) || 0))
          || pressureDurationDays(pressure.severity);
        const deadline = pressureDeadline(date, durationDays);
        const origin = origins?.[pressure.id];
        stmt.run(
          pressure.id, gameId, polityId, pressure.kind, pressure.template, pressure.title,
          pressure.detail, pressure.severity, pressure.source,
          JSON.stringify(pressure.options), JSON.stringify(pressure.inaction), date, turn,
          durationDays, deadline,
          origin?.type ?? null, origin?.sourcePressureId ?? null, origin?.sourceActId ?? null,
        );
      }
    })(pressures);
  },

  /**
   * Chiude una pressione con la scelta del giocatore. Ritorna `false` se non
   * era attiva (già risolta o scaduta): la risoluzione è idempotente.
   */
  resolvePressure: (gameId: string, pressureId: string, optionId: string, resolution: string, date: string, signatureKey?: string): boolean => {
    const result = db.prepare(`
      UPDATE game_pressures
         SET status = 'resolved', resolved_option = ?, resolution = ?, resolved_date = ?, resolved_signature_key = ?
       WHERE game_id = ? AND id = ? AND status = 'active'
    `).run(optionId, resolution, date, signatureKey ?? null, gameId, pressureId);
    return result.changes === 1;
  },

  /**
   * Marca come `expired` UNA pressione scaduta: l'inerzia arriva quando il
   * tempo trascorso supera la finestra, non a ogni nuovo turno.
   */
  expirePressure: (gameId: string, pressureId: string, date: string, resolution = 'Scaduta: la finestra di decisione è terminata e l\'inerzia ha presentato il conto.'): boolean => {
    const result = db.prepare(`
      UPDATE game_pressures SET status = 'expired', resolved_date = ?, resolution = ?
       WHERE game_id = ? AND id = ? AND status = 'active'
    `).run(date, resolution, gameId, pressureId);
    return result.changes === 1;
  },

  /** Registra che una sfida grave è già peggiorata una volta (escalation). */
  markPressureEscalated: (gameId: string, pressureId: string, date: string): boolean => {
    const result = db.prepare(`
      UPDATE game_pressures SET escalated = 1, escalated_date = ?
       WHERE game_id = ? AND id = ? AND status = 'active' AND escalated = 0
    `).run(date, gameId, pressureId);
    return result.changes === 1;
  },

  /** Ripulisce le pressioni di una partita (usato dal rewind). */
  deletePressuresAfterTurn: (gameId: string, turn: number) => {
    db.prepare('DELETE FROM game_pressures WHERE game_id = ? AND created_turn > ?').run(gameId, turn);
  },

  // ── Crisi e fine partita ──────────────────────────────────────────────────

  /** Cambia lo stato della partita (`playing` ↔ `finished`). */
  setStatus: (gameId: string, status: string) => {
    db.prepare('UPDATE games SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, gameId);
  },

  /**
   * Ramo a cui appartiene la crisi: quello canonico della partita
   * (`games.head_branch_id`), con `main` come ripiego.
   *
   * CRISIS-RESIDUAL P0.2: la crisi è per ramo, non per partita. Non esiste un
   * secondo modello di branching: si usa lo stesso identificatore degli altri
   * sistemi (agenda NPC, commitments, memoria delle fazioni).
   */
  crisisBranchId: (gameId: string, branchId?: string | null): string => {
    if (branchId) return branchId;
    const row = db.prepare('SELECT head_branch_id FROM games WHERE id = ?').get(gameId) as { head_branch_id?: string } | undefined;
    return row?.head_branch_id || 'main';
  },

  /**
   * Stato di crisi registrato dal ramo indicato (giorni critici, avvertimenti
   * ed epilogo), o `null` se quel ramo non ha mai valutato la crisi.
   *
   * Retrocompatibilità: un salvataggio precedente alla separazione per ramo
   * teneva la crisi sulla partita; quella riga vive sotto `main` e viene usata
   * come ripiego finché il ramo corrente non scrive il proprio stato.
   */
  getCrisisState: (gameId: string, branchId?: string | null): CrisisStateRecord | null => {
    const branch = gameRepository.crisisBranchId(gameId, branchId);
    let row = db.prepare('SELECT * FROM game_crisis_state WHERE game_id = ? AND branch_id = ?').get(gameId, branch) as any;
    if (!row && branch !== 'main') {
      row = db.prepare("SELECT * FROM game_crisis_state WHERE game_id = ? AND branch_id = 'main'").get(gameId) as any;
    }
    if (!row) return null;
    return {
      gameId: row.game_id,
      branchId: row.branch_id || 'main',
      // GAMEPLAY-LONG: le colonne `*_streak` conservano i GIORNI di criticità
      // accumulati (nei salvataggi precedenti erano turni: 0-3 giorni, quindi
      // innocui per la nuova soglia a 90 giorni).
      criticalDays: {
        revolt: Number(row.revolt_streak || 0),
        insolvency: Number(row.insolvency_streak || 0),
        invasion: Number(row.invasion_streak || 0),
      },
      episodes: {
        revolt: Number(row.revolt_episodes || 0),
        insolvency: Number(row.insolvency_episodes || 0),
        invasion: Number(row.invasion_episodes || 0),
      },
      overall: row.overall as CrisisLevel,
      ending: row.ending_kind
        ? {
            kind: row.ending_kind as EndingKind,
            dimension: (row.ending_dimension || 'revolt') as CrisisDimension,
            title: row.ending_title || '',
            summary: row.ending_summary || '',
            date: row.ending_date || '',
            turn: Number(row.ending_turn || 0),
          }
        : null,
      updatedTurn: Number(row.updated_turn || 0),
      updatedDate: row.updated_date || null,
    };
  },

  /**
   * Salva giorni critici, avvertimenti e (se presente) epilogo nel ramo
   * corrente della partita. Idempotente per (partita, ramo).
   *
   * Con `replaceEnding` l'epilogo viene **sostituito** invece di essere
   * conservato: serve al restore di un checkpoint, dove l'assenza di epilogo
   * nello snapshot è un fatto (partita giocabile), non un dato mancante.
   */
  saveCrisisState: (record: CrisisStateRecord, options: { replaceEnding?: boolean } = {}) => {
    const branch = gameRepository.crisisBranchId(record.gameId, record.branchId);
    const ending = record.ending;
    db.prepare(`
      INSERT INTO game_crisis_state
        (game_id, branch_id, revolt_streak, insolvency_streak, invasion_streak,
         revolt_episodes, insolvency_episodes, invasion_episodes, overall,
         ending_kind, ending_dimension, ending_title, ending_summary, ending_date, ending_turn,
         updated_turn, updated_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id, branch_id) DO UPDATE SET
        revolt_streak = excluded.revolt_streak,
        insolvency_streak = excluded.insolvency_streak,
        invasion_streak = excluded.invasion_streak,
        revolt_episodes = excluded.revolt_episodes,
        insolvency_episodes = excluded.insolvency_episodes,
        invasion_episodes = excluded.invasion_episodes,
        overall = excluded.overall,
        ending_kind = ${options.replaceEnding ? 'excluded.ending_kind' : 'COALESCE(game_crisis_state.ending_kind, excluded.ending_kind)'},
        ending_dimension = ${options.replaceEnding ? 'excluded.ending_dimension' : 'COALESCE(game_crisis_state.ending_dimension, excluded.ending_dimension)'},
        ending_title = ${options.replaceEnding ? 'excluded.ending_title' : 'COALESCE(game_crisis_state.ending_title, excluded.ending_title)'},
        ending_summary = ${options.replaceEnding ? 'excluded.ending_summary' : 'COALESCE(game_crisis_state.ending_summary, excluded.ending_summary)'},
        ending_date = ${options.replaceEnding ? 'excluded.ending_date' : 'COALESCE(game_crisis_state.ending_date, excluded.ending_date)'},
        ending_turn = ${options.replaceEnding ? 'excluded.ending_turn' : 'COALESCE(game_crisis_state.ending_turn, excluded.ending_turn)'},
        updated_turn = excluded.updated_turn,
        updated_date = excluded.updated_date
    `).run(
      record.gameId, branch,
      record.criticalDays.revolt, record.criticalDays.insolvency, record.criticalDays.invasion,
      record.episodes.revolt, record.episodes.insolvency, record.episodes.invasion,
      record.overall,
      ending?.kind ?? null, ending?.dimension ?? null, ending?.title ?? null, ending?.summary ?? null, ending?.date ?? null, ending?.turn ?? null,
      record.updatedTurn, record.updatedDate,
    );
  },

  /**
   * Azzera giorni critici, avvertimenti ed epilogo del ramo: resta come rete di
   * sicurezza per gli snapshot **legacy** (che non contengono lo stato di
   * crisi). Un rewind moderno ripristina invece lo stato esatto precedente.
   */
  resetCrisisState: (gameId: string, branchId?: string | null) => {
    const branch = gameRepository.crisisBranchId(gameId, branchId);
    db.prepare(`
      UPDATE game_crisis_state SET
        revolt_streak = 0, insolvency_streak = 0, invasion_streak = 0,
        revolt_episodes = 0, insolvency_episodes = 0, invasion_episodes = 0,
        overall = 'calm',
        ending_kind = NULL, ending_dimension = NULL, ending_title = NULL,
        ending_summary = NULL, ending_date = NULL, ending_turn = NULL,
        updated_turn = 0, updated_date = NULL
      WHERE game_id = ? AND branch_id = ?
    `).run(gameId, branch);
  },
};

export interface CrisisStateRecord {
  gameId: string;
  /** Ramo proprietario dello stato (default: ramo corrente della partita). */
  branchId?: string;
  /** Giorni di criticità piena accumulati per dimensione. */
  criticalDays: Record<CrisisDimension, number>;
  /** Avanzamenti in cui la dimensione è stata osservata critica. */
  episodes: Record<CrisisDimension, number>;
  overall: CrisisLevel;
  ending: { kind: EndingKind; dimension: CrisisDimension; title: string; summary: string; date: string; turn: number } | null;
  updatedTurn: number;
  updatedDate: string | null;
}

/** Stato di crisi come viaggia dentro uno snapshot: senza identificatori. */
export type CrisisSnapshot = Omit<CrisisStateRecord, 'gameId' | 'branchId'>;

export interface PressureRecord {
  id: string;
  gameId: string;
  polityId: string;
  kind: PressureKind;
  template: string;
  title: string;
  detail: string;
  severity: number;
  source: string;
  options: PressureOption[];
  inaction: PressureEffect;
  status: 'active' | 'resolved' | 'expired' | string;
  createdDate: string;
  createdTurn: number;
  /** GAMEPLAY-LONG: finestra di decisione in giorni di calendario. */
  durationDays: number;
  /** Data oltre la quale l'inerzia presenta il conto. */
  deadlineDate: string | null;
  /** Una sfida grave è già peggiorata una volta (escalation applicata). */
  escalated: boolean;
  resolvedDate?: string | null;
  resolvedOption?: string | null;
  resolution?: string | null;
  /** P4 — Provenienza ESPLICITA scritta dal motore (null = legacy/ignota). */
  originType?: string | null;
  originSourcePressureId?: string | null;
  originSourceActId?: string | null;
  /** P1 — La chiave di firma che ha risolto la Pressure (idempotenza dei retry). */
  resolvedSignatureKey?: string | null;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  try {
    const parsed = JSON.parse(value);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function mapPressureRow(row: any): PressureRecord {
  return {
    id: row.id,
    gameId: row.game_id,
    polityId: row.polity_id,
    kind: row.kind,
    template: row.template,
    title: row.title,
    detail: row.detail,
    severity: Number(row.severity ?? 1),
    source: row.source ?? '',
    options: parseJson<PressureOption[]>(row.options, []),
    inaction: parseJson<PressureEffect>(row.inaction, { note: '' }),
    status: row.status,
    createdDate: row.created_date,
    createdTurn: Number(row.created_turn ?? 0),
    // Finestra in giorni: i salvataggi precedenti non hanno la colonna, quindi
    // si ricade sulla durata della gravità e sulla scadenza calcolata.
    durationDays: Number(row.duration_days) > 0
      ? Number(row.duration_days)
      : pressureDurationDays(Number(row.severity ?? 1)),
    deadlineDate: row.deadline_date
      || (typeof row.created_date === 'string' && row.created_date
        ? pressureDeadline(row.created_date, Number(row.duration_days) > 0 ? Number(row.duration_days) : pressureDurationDays(Number(row.severity ?? 1)))
        : null),
    escalated: Number(row.escalated ?? 0) === 1,
    resolvedDate: row.resolved_date ?? null,
    resolvedOption: row.resolved_option ?? null,
    resolution: row.resolution ?? null,
    originType: row.origin_type ?? null,
    originSourcePressureId: row.origin_source_pressure_id ?? null,
    originSourceActId: row.origin_source_act_id ?? null,
    resolvedSignatureKey: row.resolved_signature_key ?? null,
  };
}
