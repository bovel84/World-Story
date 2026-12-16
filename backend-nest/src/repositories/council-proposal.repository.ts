/**
 * WS-COUNCIL-REGISTRY — Registro durevole delle proposte (repository).
 *
 * La tabella `council_proposals` è **additiva**: non riscrive righe esistenti,
 * non tocca atti, ricevute, coda o conti. Custodisce soltanto identità, stato e
 * storia della proposta.
 *
 * Invarianti:
 *  - **scope fencing**: partita, ramo (con null legacy privato), sedia e
 *    mandato fanno parte della chiave. Un id di un altro scope non esiste.
 *  - **dedup semantica**: `(game, branch, seat, mandate, intent_key)` è unica
 *    tra le righe **attive**. Lo stesso intento restituisce la riga esistente in
 *    qualunque stato, senza riscriverne il contenuto. Dopo un archivio, invece,
 *    lo stesso intento rinasce con un ID nuovo: il vecchio ID resta archiviato,
 *    invisibile e non aggiornabile. L'indice unico è parziale (`WHERE
 *    archived_at IS NULL`) proprio per permettere questa rinascita senza
 *    resuscitare la riga abbandonata.
 *  - **un ordine, una proposta**: `(game_id, action_id)` è unica tra le righe
 *    firmate. Una callback che restituisce un ID già collegato a un'altra
 *    proposta fa fallire la transazione: la riga di coda scritta dalla callback
 *    torna indietro con il registro.
 *  - **CAS**: ogni transizione richiede la versione letta dal client. Una
 *    versione stantia non modifica, non approva e non firma. Un retry identico
 *    di `decide` (stessa versione pre-transizione, stesso anchor, stessa
 *    decisione e stesso contenuto per `modify`) è idempotente: nessuna scrittura,
 *    nessun incremento di versione. Un payload diverso resta un conflitto con
 *    lo stato invariato.
 *  - **firma transazionale**: l'unica funzione che accoda è `sign`. La callback
 *    gira dentro la stessa transazione immediata che aggiorna il registro; se
 *    fallisce, l'ordine e la riga tornano indietro insieme. La callback riceve
 *    il testo approvato conservato, mai un testo del client.
 *  - **archivio**: `archiveScope` nasconde le righe attive e rifiuta ogni
 *    aggiornamento o firma successivi sull'ID archiviato. Un nuovo intento — o
 *    lo stesso intento come nuova proposta — può nascere nello stesso ramo.
 *
 * Nessun modello, nessun seme, nessun effetto materiale o economico.
 */
import { randomUUID } from 'node:crypto';
import db from '../database';
import {
  CouncilProposalConflictError,
  compareCouncilProposalAnchors,
  COUNCIL_PROPOSAL_ID_MAX,
  normalizeCouncilIntentKey,
  normalizeCouncilProposalActor,
  normalizeCouncilProposalAnchor,
  normalizeCouncilProposalBranchScope,
  normalizeCouncilProposalContent,
  normalizeCouncilProposalId,
  normalizeCouncilProposalScope,
  normalizeCouncilProposalVersion,
  sameCouncilProposalAnchor,
  type CouncilProposal,
  type CouncilProposalAnchor,
  type CouncilProposalContent,
  type CouncilProposalCreateInput,
  type CouncilProposalCreateResult,
  type CouncilProposalDecideInput,
  type CouncilProposalDecision,
  type CouncilProposalEnqueue,
  type CouncilProposalScope,
  type CouncilProposalSignInput,
  type CouncilProposalSignResult,
  type CouncilProposalStatus,
} from '../core/government/CouncilProposal';
import type { CabinetSeat } from '../core/government/Cabinet';
import { councilProposalReviewSchema, type CouncilProposalReview } from '../core/government/CouncilProposalReview';

/** Il ramo legacy usa una chiave privata nella PK: `null` resta un valore pubblico. */
function branchOf(branchId: string | null | undefined): string {
  return branchId ?? '';
}

interface ProposalRow {
  id: string;
  game_id: string;
  branch_id: string;
  seat: string;
  mandate: string;
  intent_key: string;
  content_json: string;
  review_json: string | null;
  status: string;
  version: number;
  anchor_turn: number;
  anchor_date: string;
  anchor_world_revision: number;
  created_by: string;
  created_date: string;
  changed_by: string;
  changed_date: string;
  action_id: string | null;
  last_decision: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

function rowAnchor(row: ProposalRow): CouncilProposalAnchor {
  return {
    turn: Number(row.anchor_turn),
    date: row.anchor_date,
    worldRevision: Number(row.anchor_world_revision),
  };
}

function parseStoredContent(raw: string): CouncilProposalContent {
  try {
    return normalizeCouncilProposalContent(JSON.parse(raw));
  } catch {
    throw new CouncilProposalConflictError('corrupt_record');
  }
}

function rowToProposal(row: ProposalRow): CouncilProposal {
  return {
    id: row.id,
    scope: {
      gameId: row.game_id,
      branchId: row.branch_id === '' ? null : row.branch_id,
      seat: row.seat as CabinetSeat,
      mandate: row.mandate,
    },
    intentKey: row.intent_key,
    content: parseStoredContent(row.content_json),
    status: row.status as CouncilProposalStatus,
    version: Number(row.version),
    anchor: rowAnchor(row),
    createdBy: row.created_by,
    createdDate: row.created_date,
    changedBy: row.changed_by,
    changedDate: row.changed_date,
    actionId: row.action_id ?? null,
    ...(row.review_json ? { review: councilProposalReviewSchema.parse(JSON.parse(row.review_json)) } : {}),
  };
}

/** Proiezione difensiva: una riga corrotta non deve rompere la lettura del Consiglio. */
function tryRowToProposal(row: ProposalRow | undefined): CouncilProposal | null {
  if (!row) return null;
  try {
    return rowToProposal(row);
  } catch {
    return null;
  }
}

function selectScoped(scope: CouncilProposalScope, id: string): ProposalRow | undefined {
  return db.prepare(`
    SELECT * FROM council_proposals
     WHERE id = ? AND game_id = ? AND branch_id = ? AND seat = ? AND mandate = ?
  `).get(id, scope.gameId, branchOf(scope.branchId), scope.seat, scope.mandate) as ProposalRow | undefined;
}

function requireScoped(scope: CouncilProposalScope, id: string): ProposalRow {
  const row = selectScoped(scope, id);
  if (!row) throw new CouncilProposalConflictError('not_found');
  return row;
}

function selectById(id: string): ProposalRow | undefined {
  return db.prepare('SELECT * FROM council_proposals WHERE id = ?').get(id) as ProposalRow | undefined;
}

function requireActive(row: ProposalRow): void {
  if (row.archived_at) throw new CouncilProposalConflictError('archived');
}

function insertStatement() {
  return db.prepare(`
    INSERT INTO council_proposals
      (id, game_id, branch_id, seat, mandate, intent_key, content_json, review_json, status, version,
       anchor_turn, anchor_date, anchor_world_revision,
       created_by, created_date, changed_by, changed_date, action_id, last_decision,
       archived_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', 1, ?, ?, ?, ?, ?, ?, ?, NULL, 'create', NULL, ?, ?)
    ON CONFLICT DO NOTHING
  `);
}

function sameContent(left: CouncilProposalContent, right: CouncilProposalContent): boolean {
  return left.title === right.title
    && left.problem === right.problem
    && left.action === right.action
    && left.cost === right.cost
    && left.expectedEffect === right.expectedEffect
    && left.risk === right.risk;
}

/**
 * Un retry di `decide` è la stessa transizione già avvenuta: versione
 * pre-transizione, stesso anchor, stessa decisione e — per `modify` — stesso
 * contenuto canonico. In quel caso il repository restituisce la riga corrente
 * senza scrivere. Qualunque altra combinazione resta un conflitto.
 */
function isDecideRetry(
  row: ProposalRow,
  version: number,
  anchor: CouncilProposalAnchor,
  decision: CouncilProposalDecision,
  nextContent: CouncilProposalContent | null,
): boolean {
  if (Number(row.version) !== version + 1) return false;
  if (!sameCouncilProposalAnchor(anchor, rowAnchor(row))) return false;
  if (row.last_decision !== decision) return false;
  const status = row.status as CouncilProposalStatus;
  if (decision === 'approve') return status === 'approved';
  if (decision === 'reject') return status === 'rejected';
  if (status !== 'proposed' && status !== 'approved') return false;
  return nextContent !== null && sameContent(nextContent, parseStoredContent(row.content_json));
}

/** L'unico errore SQLite che il repository traduce: l'indice una-proposta-per-ordine. */
function isActionIdCollision(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed: council_proposals.game_id, council_proposals.action_id');
}

export const councilProposalRepository = {
  /** La proposta attiva dello scope, oppure `null` (compresa una riga archiviata). */
  findById: (scope: CouncilProposalScope, id: string): CouncilProposal | null => {
    const normalizedScope = normalizeCouncilProposalScope(scope);
    const proposalId = normalizeCouncilProposalId(id);
    const row = db.prepare(`
      SELECT * FROM council_proposals
       WHERE id = ? AND game_id = ? AND branch_id = ? AND seat = ? AND mandate = ?
         AND archived_at IS NULL
    `).get(
      proposalId,
      normalizedScope.gameId,
      branchOf(normalizedScope.branchId),
      normalizedScope.seat,
      normalizedScope.mandate,
    ) as ProposalRow | undefined;
    return tryRowToProposal(row);
  },

  /**
   * Lettura interna che include anche le righe archiviate: serve all'adapter
   * per distinguere `archived` da `not_found` e per comporre una modifica
   * canonica. Non è una lettura pubblica del registro e non riabilita nulla.
   */
  findAnyById: (scope: CouncilProposalScope, id: string): CouncilProposal | null => {
    const normalizedScope = normalizeCouncilProposalScope(scope);
    const proposalId = normalizeCouncilProposalId(id);
    const row = selectScoped(normalizedScope, proposalId);
    return row ? rowToProposal(row) : null;
  },

  /**
   * Task 1b — La ricevuta di un ordine firmato, letta per identità già unica.
   *
   * `(game_id, action_id)` è unica fra le righe del registro: l'ID dell'ordine
   * basta a risalire alla firma. La lettura **include le righe archiviate**: il
   * ripristino nello stesso ramo archivia il registro mentre l'ordine resta in
   * coda, e un atto davvero ripristinato non deve tornare a costare perché la
   * sua revisione non è più visibile. La lettura non riattiva nulla e non
   * muta alcuna riga: chi vuole lo stato attivo usa `findById`/`activeByScope`.
   */
  findSignedByActionId: (gameId: string, actionId: string): CouncilProposal | null => {
    const game = typeof gameId === 'string' ? gameId.trim() : '';
    const action = typeof actionId === 'string' ? actionId.trim() : '';
    if (!game || !action) return null;
    const row = db.prepare(`
      SELECT * FROM council_proposals
       WHERE game_id = ? AND action_id = ? AND status = 'signed'
       LIMIT 1
    `).get(game, action) as ProposalRow | undefined;
    return tryRowToProposal(row);
  },

  /**
   * Le proposte attive dello scope, dalla più recente. `limit` è un tetto
   * tecnico (1..100), non una quota da riempire.
   */
  activeByScope: (scope: CouncilProposalScope, limit = 20): CouncilProposal[] => {
    const normalizedScope = normalizeCouncilProposalScope(scope);
    const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 20;
    const rows = db.prepare(`
      SELECT * FROM council_proposals
       WHERE game_id = ? AND branch_id = ? AND seat = ? AND mandate = ?
         AND archived_at IS NULL
       ORDER BY anchor_turn DESC, anchor_date DESC, created_at DESC, rowid DESC
       LIMIT ?
    `).all(
      normalizedScope.gameId,
      branchOf(normalizedScope.branchId),
      normalizedScope.seat,
      normalizedScope.mandate,
      bounded,
    ) as ProposalRow[];
    return rows.flatMap(row => {
      const proposal = tryRowToProposal(row);
      return proposal ? [proposal] : [];
    });
  },

  /** Il limite del registro terminale non nasconde le proposte aperte. */
  listOpenByBranch: (gameId: string, branchId: string | null): CouncilProposal[] => {
    const scope = normalizeCouncilProposalBranchScope(gameId, branchId);
    return (db.prepare(`
      SELECT * FROM council_proposals WHERE game_id = ? AND branch_id = ?
        AND archived_at IS NULL AND status IN ('proposed', 'approved')
        AND CASE WHEN json_valid(review_json)
          THEN json_extract(review_json, '$.disposition') IS NOT 'withdrawn' ELSE 1 END
      ORDER BY anchor_turn DESC, created_date DESC, seat, intent_key
    `).all(scope.gameId, branchOf(scope.branchId)) as ProposalRow[])
      .flatMap(row => tryRowToProposal(row) ?? []);
  },

  listByBranch: (gameId: string, branchId: string | null): CouncilProposal[] => {
    const scope = normalizeCouncilProposalBranchScope(gameId, branchId);
    return (db.prepare(`
      SELECT * FROM council_proposals WHERE game_id = ? AND branch_id = ? AND archived_at IS NULL
      ORDER BY seat, mandate, intent_key
    `).all(scope.gameId, branchOf(scope.branchId)) as ProposalRow[])
      .flatMap(row => tryRowToProposal(row) ?? []);
  },

  applyReview: (input: {
    scope: CouncilProposalScope; id: string; version: number; anchor: CouncilProposalAnchor;
    review: CouncilProposalReview; content?: CouncilProposalContent;
  }): CouncilProposal => {
    const scope = normalizeCouncilProposalScope(input.scope);
    const id = normalizeCouncilProposalId(input.id);
    const version = normalizeCouncilProposalVersion(input.version);
    const anchor = normalizeCouncilProposalAnchor(input.anchor);
    const review = councilProposalReviewSchema.parse(input.review);
    const newReview = JSON.stringify(review);
    return db.transaction(() => {
      const row = requireScoped(scope, id);
      requireActive(row);
      const proposal = rowToProposal(row);
      if (proposal.version !== version) throw new CouncilProposalConflictError('stale_version');
      if (compareCouncilProposalAnchors(anchor, proposal.anchor) < 0) throw new CouncilProposalConflictError('stale_anchor');
      if (proposal.status === 'signed' || proposal.status === 'rejected' || proposal.review?.disposition === 'withdrawn') {
        throw new CouncilProposalConflictError('invalid_transition');
      }
      const content = input.content ? normalizeCouncilProposalContent(input.content) : proposal.content;
      if (row.review_json === newReview && sameContent(content, proposal.content)) return proposal;
      const status = review.disposition === 'needs_review' ? 'proposed' : row.status;
      db.prepare(`
        UPDATE council_proposals SET review_json = ?, content_json = ?, status = ?, version = version + 1,
          anchor_turn = ?, anchor_date = ?, anchor_world_revision = ?, changed_by = ?, changed_date = ?,
          last_decision = 'review', updated_at = ? WHERE id = ?
      `).run(newReview, JSON.stringify(content), status, anchor.turn, anchor.date, anchor.worldRevision,
        scope.seat, anchor.date, new Date().toISOString(), id);
      return rowToProposal(requireScoped(scope, id));
    }).immediate();
  },

  /**
   * Crea la proposta o restituisce quella con la stessa chiave d'intento.
   * Il contenuto di una riga esistente **non** viene mai riscritto: un retry
   * non è una modifica.
   */
  create: (input: CouncilProposalCreateInput): CouncilProposalCreateResult => {
    const scope = normalizeCouncilProposalScope(input.scope);
    const anchor = normalizeCouncilProposalAnchor(input.anchor);
    const content = normalizeCouncilProposalContent(input.content);
    const intentKey = normalizeCouncilIntentKey(input.intentKey);
    const actor = normalizeCouncilProposalActor(input.actor, scope.seat);
    const review = input.review ? JSON.stringify(councilProposalReviewSchema.parse(input.review)) : null;
    const id = randomUUID();
    const now = new Date().toISOString();
    const branch = branchOf(scope.branchId);

    return db.transaction((): CouncilProposalCreateResult => {
      const inserted = insertStatement().run(
        id, scope.gameId, branch, scope.seat, scope.mandate, intentKey,
        JSON.stringify(content), review,
        anchor.turn, anchor.date, anchor.worldRevision,
        actor, anchor.date, actor, anchor.date,
        now, now,
      );
      if (Number(inserted.changes) === 1) {
        const row = selectById(id);
        if (!row) throw new CouncilProposalConflictError('corrupt_record');
        return { proposal: rowToProposal(row), created: true };
      }

      const existing = db.prepare(`
        SELECT * FROM council_proposals
         WHERE game_id = ? AND branch_id = ? AND seat = ? AND mandate = ? AND intent_key = ?
           AND archived_at IS NULL
      `).get(scope.gameId, branch, scope.seat, scope.mandate, intentKey) as ProposalRow | undefined;
      // `ON CONFLICT DO NOTHING` senza target copre anche una collisione di id,
      // che non avrebbe una riga d'intento da restituire.
      if (!existing) throw new CouncilProposalConflictError('corrupt_record');
      // L'indice unico è parziale (solo righe attive): dopo il ripristino lo
      // stesso intento rinasce come riga nuova, senza toccare quella archiviata.
      return { proposal: rowToProposal(existing), created: false };
    }).immediate();
  },

  /**
   * Una transizione di bozza: `modify` cambia il testo conservando lo stato,
   * `approve` porta `proposed` → `approved`, `reject` chiude la proposta.
   * Nessuna di queste transizioni accoda nulla.
   */
  decide: (input: CouncilProposalDecideInput): CouncilProposal => {
    const scope = normalizeCouncilProposalScope(input.scope);
    const id = normalizeCouncilProposalId(input.id);
    const version = normalizeCouncilProposalVersion(input.version);
    const anchor = normalizeCouncilProposalAnchor(input.anchor);
    const decision = input.decision;
    if (decision !== 'modify' && decision !== 'approve' && decision !== 'reject') {
      throw new CouncilProposalConflictError('invalid_decision');
    }
    const hasContent = input.content !== undefined && input.content !== null;
    if (decision !== 'modify' && hasContent) {
      throw new CouncilProposalConflictError('content_not_allowed');
    }
    const nextContent = decision === 'modify' ? normalizeCouncilProposalContent(input.content) : null;
    const actor = normalizeCouncilProposalActor(
      input.actor,
      decision === 'modify' ? scope.seat : 'presidente',
    );
    const now = new Date().toISOString();

    return db.transaction((): CouncilProposal => {
      const row = requireScoped(scope, id);
      requireActive(row);
      if (isDecideRetry(row, version, anchor, decision, nextContent)) {
        return rowToProposal(row);
      }
      if (Number(row.version) !== version) throw new CouncilProposalConflictError('stale_version');
      if (compareCouncilProposalAnchors(anchor, rowAnchor(row)) < 0) {
        throw new CouncilProposalConflictError('stale_anchor');
      }

      const review = rowToProposal(row).review;
      if (review?.disposition === 'withdrawn') throw new CouncilProposalConflictError('invalid_transition');
      if (decision === 'approve' && review?.disposition === 'unverified') {
        throw new CouncilProposalConflictError('review_required');
      }
      const status = row.status as CouncilProposalStatus;
      let reviewJson = row.review_json;
      let nextStatus: CouncilProposalStatus;
      let contentJson = row.content_json;
      if (decision === 'modify') {
        if (status !== 'proposed' && status !== 'approved') {
          throw new CouncilProposalConflictError('invalid_transition');
        }
        nextStatus = review ? 'proposed' : status;
        contentJson = JSON.stringify(nextContent);
        if (review && !sameContent(rowToProposal(row).content, nextContent!)) {
          reviewJson = JSON.stringify({ ...review, disposition: 'unverified', quote: null,
            reason: 'Misura modificata: serve una nuova verifica del motore.' });
        }
      } else if (decision === 'approve') {
        if (status !== 'proposed') throw new CouncilProposalConflictError('invalid_transition');
        nextStatus = 'approved';
        if (review?.disposition === 'needs_review') reviewJson = JSON.stringify({ ...review, disposition: 'current' });
      } else {
        if (status !== 'proposed' && status !== 'approved') {
          throw new CouncilProposalConflictError('invalid_transition');
        }
        nextStatus = 'rejected';
      }

      const updated = db.prepare(`
        UPDATE council_proposals
           SET content_json = ?, status = ?, review_json = ?, version = version + 1,
               anchor_turn = ?, anchor_date = ?, anchor_world_revision = ?,
               changed_by = ?, changed_date = ?, last_decision = ?, updated_at = ?
         WHERE id = ? AND version = ? AND status = ? AND archived_at IS NULL
      `).run(
        contentJson, nextStatus, reviewJson,
        anchor.turn, anchor.date, anchor.worldRevision,
        actor, anchor.date, decision, now,
        id, version, status,
      );
      if (Number(updated.changes) !== 1) throw new CouncilProposalConflictError('stale_version');
      return rowToProposal(requireScoped(scope, id));
    }).immediate();
  },

  /**
   * L'unico comando che accoda. Il testo è quello approvato conservato nel
   * registro; la callback sincrona gira dentro la transazione. Un retry con la
   * stessa versione pre-firma e lo stesso anchor è un replay: restituisce lo
   * stesso `actionId` senza richiamare la callback. Qualsiasi altro payload su
   * una proposta già firmata è un conflitto.
   */
  sign: (input: CouncilProposalSignInput, enqueue: CouncilProposalEnqueue): CouncilProposalSignResult => {
    const scope = normalizeCouncilProposalScope(input.scope);
    const id = normalizeCouncilProposalId(input.id);
    const version = normalizeCouncilProposalVersion(input.version);
    const anchor = normalizeCouncilProposalAnchor(input.anchor);
    const actor = normalizeCouncilProposalActor(input.actor, 'presidente');
    if (typeof enqueue !== 'function') throw new CouncilProposalConflictError('enqueue_failed');
    const now = new Date().toISOString();

    return db.transaction((): CouncilProposalSignResult => {
      const row = requireScoped(scope, id);
      requireActive(row);
      const proposal = rowToProposal(row);

      if (proposal.status === 'signed') {
        if (
          proposal.actionId
          && version === proposal.version - 1
          && sameCouncilProposalAnchor(anchor, proposal.anchor)
        ) {
          return { proposal, actionId: proposal.actionId, replayed: true };
        }
        throw new CouncilProposalConflictError('already_signed');
      }
      if (proposal.version !== version) throw new CouncilProposalConflictError('stale_version');
      // Anchor prima della transizione, come in `decide`: una richiesta arretrata
      // è `stale_anchor` anche se lo stato non sarebbe firmabile.
      if (compareCouncilProposalAnchors(anchor, proposal.anchor) < 0) {
        throw new CouncilProposalConflictError('stale_anchor');
      }
      if (proposal.status !== 'approved') {
        throw new CouncilProposalConflictError('invalid_transition');
      }

      if (proposal.review && (proposal.review.disposition !== 'current' || !proposal.review.quote)) {
        throw new CouncilProposalConflictError('review_required');
      }
      const queued = enqueue(proposal.content.action);
      const actionId = queued && typeof queued.id === 'string' ? queued.id.trim() : '';
      if (!actionId || actionId.length > COUNCIL_PROPOSAL_ID_MAX) {
        throw new CouncilProposalConflictError('enqueue_failed');
      }
      // Un ordine appartiene a una sola proposta: la callback non può restituire
      // l'ID già collegato a un'altra firma. Il controllo è dentro la
      // transazione; l'indice unico è la barriera di integrità.
      const linked = db.prepare(
        'SELECT id FROM council_proposals WHERE game_id = ? AND action_id = ? LIMIT 1',
      ).get(scope.gameId, actionId) as { id: string } | undefined;
      if (linked) throw new CouncilProposalConflictError('duplicate_action');

      const updated = (() => {
        try {
          return db.prepare(`
            UPDATE council_proposals
               SET status = 'signed', action_id = ?, version = version + 1,
                   anchor_turn = ?, anchor_date = ?, anchor_world_revision = ?,
                   changed_by = ?, changed_date = ?, last_decision = 'sign', updated_at = ?
             WHERE id = ? AND version = ? AND status = 'approved' AND archived_at IS NULL
          `).run(
            actionId,
            anchor.turn, anchor.date, anchor.worldRevision,
            actor, anchor.date, now,
            id, version,
          );
        } catch (error) {
          if (isActionIdCollision(error)) throw new CouncilProposalConflictError('duplicate_action');
          throw error;
        }
      })();
      if (Number(updated.changes) !== 1) throw new CouncilProposalConflictError('stale_version');

      const signed = rowToProposal(requireScoped(scope, id));
      return { proposal: signed, actionId, replayed: false };
    }).immediate();
  },

  /**
   * Archivia in blocco il registro attivo di un ramo (ripristino nello stesso
   * ramo). Le righe restano nel database, ma spariscono da
   * `findById`/`activeByScope` e non accettano più transizioni. Un ID
   * archiviato non torna mai attivo; lo stesso intento può invece nascere come
   * nuova proposta con un ID nuovo.
   */
  archiveScope: (gameId: string, branchId: string | null): number => {
    const scope = normalizeCouncilProposalBranchScope(gameId, branchId);
    const now = new Date().toISOString();
    const result = db.prepare(`
      UPDATE council_proposals
         SET archived_at = ?, updated_at = ?
       WHERE game_id = ? AND branch_id = ? AND archived_at IS NULL
    `).run(now, now, scope.gameId, branchOf(scope.branchId));
    return Number(result.changes) || 0;
  },
};
